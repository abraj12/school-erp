/** Batch 9: work done on a phone with no signal reaches the school once, is checked again on arrival, and one refusal never blocks the rest. */
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

const uuid = () => crypto.randomUUID();
type Op = { clientUuid: string; type: string; payload: unknown; occurredAt?: string };
const op = (type: string, payload: unknown, clientUuid = uuid(), occurredAt = new Date().toISOString()): Op => ({ clientUuid, type, payload, occurredAt });
const sync = (c: Client, ...operations: Op[]) => c.post('/sync/operations').send({ operations });
const results = async (c: Client, ...operations: Op[]) => ok(await sync(c, ...operations)).results as { clientUuid: string; status: string; code?: string; message?: string }[];

async function employeeWithRole(email: string, firstName: string, role: string) {
  const user = await t.createUser(email, [role]);
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  const id = ok(await s.admin.post('/employees').send({ userId: user.id, firstName, departmentId, designation: role, category: 'SUPPORT', employment: 'PERMANENT', joinedOn: day(-300) })).id as string;
  return { id, client: await signIn(t, email) };
}

const sectionRecords = async () => {
  const rows = await t.db.enrollment.findMany({ where: { sectionId: s.a }, orderBy: { id: 'asc' } });
  return rows.map((e, i) => ({ enrollmentId: e.id, status: i === 0 ? ('PRESENT' as const) : ('ABSENT' as const) }));
};
const attendanceOp = async (over: object = {}, id = uuid()) => op('ATTENDANCE_REGISTER', { sectionId: s.a, date: today, records: await sectionRecords(), ...over }, id);

describe('student attendance taken offline', () => {
  test('a teacher’s register arrives, is submitted and is saved once', async () => {
    const [r] = await results(s.meera, await attendanceOp());
    expect(r).toMatchObject({ status: 'APPLIED' });
    const register = await t.db.attendanceRegister.findFirstOrThrow({ where: { sectionId: s.a }, include: { records: true } });
    expect(register.status).toBe('SUBMITTED');
    expect(register.records).toHaveLength(2);
  });

  test('sending the same operation again changes nothing and says so', async () => {
    const first = await attendanceOp();
    expect((await results(s.meera, first))[0]!.status).toBe('APPLIED');
    expect((await results(s.meera, first))[0]!.status).toBe('DUPLICATE');
    expect(await t.db.attendanceRegister.count({ where: { sectionId: s.a } })).toBe(1);
    expect(await t.db.syncOperation.count()).toBe(1);
    expect(await t.db.attendanceRecord.count()).toBe(2);
    expect(await t.db.outboxEvent.count({ where: { type: 'attendance.changed' } })).toBe(1);
  });

  test('a second phone for a register already submitted is refused and the first one stands', async () => {
    await results(s.meera, await attendanceOp());
    const before = await t.db.attendanceRecord.findMany({ orderBy: { id: 'asc' } });
    const flipped = (await sectionRecords()).map((x) => ({ ...x, status: 'PRESENT' as const }));
    const [r] = await results(s.meera, await attendanceOp({ records: flipped }));
    expect(r).toMatchObject({ status: 'REJECTED', code: 'ALREADY_SUBMITTED' });
    expect(r!.message).toMatch(/correction/i);
    expect(await t.db.attendanceRecord.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
  });

  test('a refused operation is remembered, so sending it again gives the same answer and still writes nothing', async () => {
    await results(s.meera, await attendanceOp());
    const again = await attendanceOp();
    const a = (await results(s.meera, again))[0]!;
    const b = (await results(s.meera, again))[0]!;
    expect(a.status).toBe('REJECTED');
    expect(b).toMatchObject({ status: 'REJECTED', code: a.code });
  });

  test('permissions are checked when the work arrives, not when it was done', async () => {
    const [r] = await results(s.arun, await attendanceOp());
    expect(r!.status).toBe('REJECTED');
    expect(await t.db.attendanceRegister.count()).toBe(0);
  });

  test('someone with no attendance permission at all is refused', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const [r] = await results(parent, await attendanceOp());
    expect(r).toMatchObject({ status: 'REJECTED', code: 'NOT_ALLOWED' });
  });

  test('a register for a future day is refused with the school’s own reason', async () => {
    const [r] = await results(s.meera, await attendanceOp({ date: day(3) }));
    expect(r).toMatchObject({ status: 'REJECTED', code: 'FUTURE_DATE' });
  });

  test('the time on the phone is kept for display, and the time the school received it is kept apart', async () => {
    const earlier = new Date(Date.now() - 3 * 3_600_000).toISOString();
    await results(s.meera, op('ATTENDANCE_REGISTER', { sectionId: s.a, date: today, records: await sectionRecords() }, uuid(), earlier));
    const row = await t.db.syncOperation.findFirstOrThrow();
    expect(row.occurredAt.toISOString()).toBe(earlier);
    expect(row.receivedAt.getTime()).toBeGreaterThan(row.occurredAt.getTime());
  });
});

describe('a batch', () => {
  test('one refused operation does not hold up the others', async () => {
    const bad = await attendanceOp({ sectionId: s.b });
    const good = await attendanceOp();
    const r = await results(s.meera, bad, good);
    expect(r.map((x) => x.status)).toEqual(['REJECTED', 'APPLIED']);
    expect(r.map((x) => x.clientUuid)).toEqual([bad.clientUuid, good.clientUuid]);
  });

  test('an operation the school does not know, or with the wrong shape, is refused on its own', async () => {
    const r = await results(s.meera, op('MAKE_COFFEE', {}), op('ATTENDANCE_REGISTER', { sectionId: 'nope' }), await attendanceOp());
    expect(r.map((x) => x.status)).toEqual(['REJECTED', 'REJECTED', 'APPLIED']);
    expect(r[0]!.code).toBe('UNKNOWN_TYPE');
    expect(r[1]!.code).toBe('INVALID_PAYLOAD');
  });

  test('more than 100 operations at once is turned away whole', async () => {
    const many = Array.from({ length: 101 }, () => op('MEAL_SERVED', {}));
    expect((await sync(s.meera, ...many)).status).toBe(400);
  });

  test('nothing can be sent without signing in', async () => {
    const anonymous = await t.http().post('/api/v1/sync/operations').send({ operations: [] });
    expect(anonymous.status).toBe(401);
  });
});

describe('meals served at the counter', () => {
  let mess: Client;
  let venue: string;
  beforeEach(async () => {
    await t.createUser('mess@school.test', ['MESS_MANAGER']);
    mess = await signIn(t, 'mess@school.test');
    venue = ok(await mess.post('/meal-venues').send({ name: 'Main mess' })).id;
    ok(await mess.post('/meal-subscriptions').send({ venueId: venue, studentId: s.kiran, validFrom: day(-5) }));
  });
  const serve = (studentId = s.kiran) => op('MEAL_SERVED', { venueId: venue, studentId, meal: 'LUNCH' });

  test('a scan counts once even when the same child is scanned twice on different phones', async () => {
    const r = await results(mess, serve(), serve());
    expect(r.map((x) => x.status)).toEqual(['APPLIED', 'APPLIED']);
    expect(await t.db.mealAttendance.count()).toBe(1);
  });

  test('a child who is not signed up for meals here is refused', async () => {
    const [r] = await results(mess, serve(s.divya));
    expect(r).toMatchObject({ status: 'REJECTED', code: 'NOT_SUBSCRIBED' });
  });

  test('a teacher cannot record meals', async () => {
    expect((await results(s.meera, serve()))[0]).toMatchObject({ status: 'REJECTED', code: 'NOT_ALLOWED' });
  });
});

describe('the gate', () => {
  let desk: Client;
  let guard: Client;
  let pass: string;
  beforeEach(async () => {
    await t.createUser('desk@school.test', ['RECEPTIONIST']);
    await t.createUser('guard@school.test', ['SECURITY_STAFF']);
    [desk, guard] = [await signIn(t, 'desk@school.test'), await signIn(t, 'guard@school.test')];
    await s.parentOf(s.kiran, 'latha@example.test');
    const guardianId = (await t.db.studentGuardian.findFirstOrThrow({ where: { studentId: s.kiran } })).guardianId;
    const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    pass = ok(await desk.post('/gate-passes').send({ kind: 'STUDENT_EARLY_EXIT', studentId: s.kiran, escortId: guardianId, reason: 'Dentist', validFrom: hours(-1), validUntil: hours(3) })).id;
    ok(await s.vp.post(`/gate-passes/${pass}/decision`).send({ approve: true }));
  });

  test('a pass scanned out with no signal is recorded when the phone reconnects', async () => {
    expect((await results(guard, op('GATE_PASS', { passId: pass, direction: 'out' })))[0]!.status).toBe('APPLIED');
    expect((await t.db.gatePass.findUniqueOrThrow({ where: { id: pass } })).status).toBe('USED_OUT');
  });

  test('a pass already used when the scan arrives is refused, and the school keeps a record of the attempt', async () => {
    await results(guard, op('GATE_PASS', { passId: pass, direction: 'out' }));
    const [r] = await results(guard, op('GATE_PASS', { passId: pass, direction: 'out' }));
    expect(r).toMatchObject({ status: 'REJECTED', code: 'INVALID_TRANSITION' });
    const events = await t.db.auditEvent.findMany({ where: { action: 'gate_pass.offline_scan_refused', entityId: pass } });
    expect(events).toHaveLength(1);
  });

  test('a pass cancelled while the guard was offline is refused', async () => {
    await t.db.gatePass.update({ where: { id: pass }, data: { status: 'CANCELLED' } });
    expect((await results(guard, op('GATE_PASS', { passId: pass, direction: 'out' })))[0]!.status).toBe('REJECTED');
  });

  test('only gate staff can send gate scans', async () => {
    expect((await results(s.meera, op('GATE_PASS', { passId: pass, direction: 'out' })))[0]).toMatchObject({ status: 'REJECTED', code: 'NOT_ALLOWED' });
  });
});

describe('the school bus', () => {
  let driver: { id: string; client: Client };
  let trip: string;
  beforeEach(async () => {
    await t.createUser('transport@school.test', ['TRANSPORT_MANAGER']);
    const manager = await signIn(t, 'transport@school.test');
    driver = await employeeWithRole('driver@school.test', 'Suresh', 'DRIVER');
    const vehicle = ok(await manager.post('/transport/vehicles').send({ registrationNo: 'MH12AB1234', capacity: 2, insuranceUntil: day(100), fitnessUntil: day(100) })).id;
    const route = ok(await manager.post('/transport/routes').send({ code: 'R1', name: 'Baner', stops: ['Baner Road'] })).id;
    const stop = (await manager.get('/transport/routes')).body.items[0].stops[0].id;
    const template = ok(await manager.post('/transport/trip-templates').send({ routeId: route, direction: 'DROP', vehicleId: vehicle, driverId: driver.id, startsAt: '15:30' })).id;
    ok(await manager.post('/transport/allocations').send({ studentId: s.kiran, stopId: stop, tripTemplateId: template, validFrom: day(-5) }));
    trip = ok(await manager.post('/transport/trips').send({ tripTemplateId: template, date: today })).id;
  });

  test('children marked on the bus with no signal are recorded once, in order', async () => {
    ok(await driver.client.post(`/me/trips/${trip}/start`));
    const r = await results(driver.client, op('TRIP_BOARDING', { tripId: trip, studentId: s.kiran, kind: 'BOARDED' }), op('TRIP_BOARDING', { tripId: trip, studentId: s.kiran, kind: 'ALIGHTED' }));
    expect(r.map((x) => x.status)).toEqual(['APPLIED', 'APPLIED']);
    expect((await t.db.boardingEvent.findFirstOrThrow()).kind).toBe('ALIGHTED');
  });

  test('another driver’s trip is refused', async () => {
    ok(await driver.client.post(`/me/trips/${trip}/start`));
    const other = await employeeWithRole('driver2@school.test', 'Raju', 'DRIVER');
    expect((await results(other.client, op('TRIP_BOARDING', { tripId: trip, studentId: s.kiran, kind: 'BOARDED' })))[0]!.status).toBe('REJECTED');
  });
});

describe('hostel roll call', () => {
  let warden: { id: string; client: Client };
  let hostel: string;
  let admission: string;
  beforeEach(async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    warden = await employeeWithRole('warden@school.test', 'Anand', 'HOSTEL_WARDEN');
    hostel = ok(await s.vp.post('/hostels').send({ name: 'Tagore House' })).id;
    ok(await s.vp.post(`/hostels/${hostel}/wardens`).send({ employeeId: warden.id }));
    const bed = ok(await warden.client.post(`/hostels/${hostel}/beds`).send({ room: 'B-204', code: '1' })).id;
    admission = ok(await warden.client.post('/hostel-admissions').send({ hostelId: hostel, studentId: s.kiran, academicYearId: s.yearId })).id;
    ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
    ok(await parent.post(`/me/hostel-admissions/${admission}/consent`));
    ok(await warden.client.post(`/hostel-admissions/${admission}/bed`).send({ bedId: bed, from: today }));
    ok(await warden.client.post(`/hostel-admissions/${admission}/check-in`));
  });
  const call = (status = 'PRESENT') => op('HOSTEL_ROLL_CALL', { hostelId: hostel, date: today, slot: 'NIGHT', records: [{ admissionId: admission, status }] });

  test('a roll call taken offline is saved, and a missing child still raises the alarm', async () => {
    expect((await results(warden.client, call('MISSING')))[0]!.status).toBe('APPLIED');
    expect((await t.db.rollCall.findFirstOrThrow()).status).toBe('SUBMITTED');
    expect(await t.db.outboxEvent.count({ where: { type: 'hostel.residents_missing' } })).toBe(1);
  });

  test('a second phone for the same roll call is refused', async () => {
    await results(warden.client, call());
    expect((await results(warden.client, call()))[0]).toMatchObject({ status: 'REJECTED', code: 'ALREADY_SUBMITTED' });
  });

  test('a roll call that leaves out a resident is refused', async () => {
    const [r] = await results(warden.client, op('HOSTEL_ROLL_CALL', { hostelId: hostel, date: today, slot: 'NIGHT', records: [] }));
    expect(r!.status).toBe('REJECTED');
  });
});

describe('what the app downloads to work offline', () => {
  test('a teacher gets her own sections with their students, and nothing about fees, health or guardians', async () => {
    const b = ok(await s.meera.get('/mobile/bootstrap'));
    expect(b.sections.map((x: { section: string }) => x.section)).toEqual(['A']);
    expect(b.sections[0].students.map((x: { name: string }) => x.name).sort()).toEqual(['Divya', 'Kiran']);
    expect(b.sections[0].students[0]).toHaveProperty('enrollmentId');
    expect(JSON.stringify(b)).not.toMatch(/phone|email|guardian|fee|invoice|health|allerg/i);
    expect(b.hostels).toEqual([]);
    expect(b.venues).toEqual([]);
  });

  test('a parent gets no rosters at all', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const b = ok(await parent.get('/mobile/bootstrap'));
    expect(b).toMatchObject({ sections: [], hostels: [], trips: [], venues: [], gatePasses: [] });
    expect(b.roles).toContain('PARENT');
  });

  test('a driver gets only today’s own trips, a guard only passes usable now, a warden only own hostel', async () => {
    const driver = await employeeWithRole('driver@school.test', 'Suresh', 'DRIVER');
    expect(ok(await driver.client.get('/mobile/bootstrap')).trips).toEqual([]);
    await t.createUser('guard@school.test', ['SECURITY_STAFF']);
    const guard = await signIn(t, 'guard@school.test');
    expect(ok(await guard.get('/mobile/bootstrap')).gatePasses).toEqual([]);
    const warden = await employeeWithRole('warden@school.test', 'Anand', 'HOSTEL_WARDEN');
    expect(ok(await warden.client.get('/mobile/bootstrap')).hostels).toEqual([]);
  });

  test('it says who the person is and the time at the school, so the phone can show how old its copy is', async () => {
    const b = ok(await s.meera.get('/mobile/bootstrap'));
    expect(b.person.name).toMatch(/Meera/);
    expect(Date.parse(b.serverTime)).not.toBeNaN();
  });

  test('it cannot be fetched without signing in', async () => {
    expect((await t.http().get('/api/v1/mobile/bootstrap')).status).toBe(401);
  });
});
