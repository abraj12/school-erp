import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let teacher: Client;
let yearId: string;
let middle: string;
let primary: string;
let section: string;

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
const today = day(0);

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  yearId = ok(await admin.post('/academic-years').send({ name: 'current', startsOn: day(-120), endsOn: day(200) })).id;
  ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [], leaveTreatment: 'EXCLUDED' }));
  middle = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  primary = ok(await admin.post('/classes').send({ name: 'II', level: 2, stage: 'PRIMARY' })).id;
  section = ok(await admin.post('/sections').send({ academicYearId: yearId, classId: middle, name: 'A', capacity: 40 })).id;
});

const holiday = (from: string, to = from, extra: object = {}) =>
  admin.post('/holidays').send({ academicYearId: yearId, kind: 'HOLIDAY', title: 'Founders day', from, to, ...extra });
const workingDays = async (from: string, to: string, classId = middle) =>
  ok(await teacher.get(`/working-days?from=${from}&to=${to}&classId=${classId}`)).dates as string[];

describe('session configuration', () => {
  test('a new year starts with Sunday off', async () => {
    const id = ok(await admin.post('/academic-years').send({ name: 'next', startsOn: day(300), endsOn: day(600) })).id;
    expect((await teacher.get(`/academic-years/${id}/session-config`)).body).toEqual({ weeklyOff: [0], leaveTreatment: 'EXCLUDED' });
  });

  test('the weekly off and leave treatment can be changed, with an audit entry', async () => {
    const res = await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [0, 6], leaveTreatment: 'ABSENT' });
    expect(res.status).toBe(200);
    expect((await admin.get(`/academic-years/${yearId}/session-config`)).body).toEqual({ weeklyOff: [0, 6], leaveTreatment: 'ABSENT' });
    expect(await t.db.auditEvent.count({ where: { action: 'session_config.updated' } })).toBe(2);
  });

  test.each([[[7]], [[-1]], [[0, 0]], [[0, 1, 2, 3, 4, 5, 6]]])('weekly off %j is refused', async (weeklyOff) => {
    expect((await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff, leaveTreatment: 'ABSENT' })).status).toBe(400);
  });

  test('a closed year keeps its configuration', async () => {
    for (const to of ['ACTIVE', 'CLOSING', 'CLOSED']) ok(await admin.post(`/academic-years/${yearId}/transitions`).send({ to }));
    const res = await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [0], leaveTreatment: 'ABSENT' });
    expect(res.body.error.code).toBe('YEAR_CLOSED');
  });

  test('a teacher cannot change it', async () => {
    expect((await teacher.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [0], leaveTreatment: 'ABSENT' })).status).toBe(403);
  });
});

describe('terms', () => {
  const term = (name: string, startsOn: string, endsOn: string) =>
    admin.post(`/academic-years/${yearId}/terms`).send({ name, startsOn, endsOn });

  test('terms are listed in date order', async () => {
    ok(await term('Term 2', day(10), day(100)));
    ok(await term('Term 1', day(-100), day(9)));
    expect((await teacher.get(`/academic-years/${yearId}/terms`)).body.items.map((x: { name: string }) => x.name)).toEqual(['Term 1', 'Term 2']);
  });

  test('terms in one year cannot overlap, even by a day', async () => {
    ok(await term('Term 1', day(-100), day(10)));
    const res = await term('Term 2', day(10), day(100));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TERM_OVERLAP');
  });

  test('two overlapping terms saved at the same moment leave one', async () => {
    const codes = (await Promise.all([term('A', day(-50), day(50)), term('B', day(0), day(100))])).map((r) => r.status).sort();
    expect(codes).toEqual([201, 409]);
  });

  test('a term must sit inside its academic year', async () => {
    expect((await term('Early', day(-200), day(-100))).body.error.code).toBe('OUTSIDE_ACADEMIC_YEAR');
  });

  test('a term can be deleted', async () => {
    const id = ok(await term('Term 1', day(-100), day(10))).id;
    expect((await admin.delete(`/terms/${id}`)).status).toBe(204);
  });
});

describe('working days', () => {
  test('every day is a working day until something says otherwise', async () => {
    expect(await workingDays(day(-4), today)).toEqual([day(-4), day(-3), day(-2), day(-1), today]);
  });

  test('weekly offs are left out', async () => {
    const off = new Date(day(-2)).getUTCDay();
    ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [off], leaveTreatment: 'EXCLUDED' }));
    expect(await workingDays(day(-4), today)).toEqual([day(-4), day(-3), day(-1), today]);
  });

  test('a holiday removes every date it covers, inclusive', async () => {
    ok(await holiday(day(-3), day(-2)));
    expect(await workingDays(day(-4), today)).toEqual([day(-4), day(-1), today]);
  });

  test('a holiday for one stage leaves other classes working', async () => {
    ok(await holiday(day(-2), day(-2), { stages: ['PRIMARY'] }));
    expect(await workingDays(day(-2), day(-2), middle)).toEqual([day(-2)]);
    expect(await workingDays(day(-2), day(-2), primary)).toEqual([]);
  });

  test('a compensatory working day overrides the weekly off', async () => {
    const off = new Date(day(-2)).getUTCDay();
    ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [off], leaveTreatment: 'EXCLUDED' }));
    ok(await admin.post('/holidays').send({ academicYearId: yearId, kind: 'WORKING_DAY', title: 'Make-up day', from: day(-2), to: day(-2) }));
    expect(await workingDays(day(-2), day(-2))).toEqual([day(-2)]);
  });

  test('a holiday beats a compensatory working day on the same date', async () => {
    ok(await admin.post('/holidays').send({ academicYearId: yearId, kind: 'WORKING_DAY', title: 'Make-up day', from: day(-2), to: day(-2) }));
    ok(await holiday(day(-2)));
    expect(await workingDays(day(-2), day(-2))).toEqual([]);
  });

  test('dates outside the academic year are not working days', async () => {
    expect(await workingDays(day(-123), day(-119))).toEqual([day(-120), day(-119)]);
  });

  test('a range longer than a year and a bit is refused', async () => {
    expect((await teacher.get(`/working-days?from=${day(0)}&to=${day(500)}&classId=${middle}`)).status).toBe(400);
  });
});

describe('holidays', () => {
  test('are listed for the year in date order, and a cancelled one disappears', async () => {
    const a = ok(await holiday(day(20)));
    ok(await holiday(day(5), day(6), { title: 'Sports break' }));
    expect((await teacher.get(`/holidays?academicYearId=${yearId}`)).body.items.map((h: { title: string }) => h.title)).toEqual(['Sports break', 'Founders day']);
    expect((await admin.delete(`/holidays/${a.id}`)).status).toBe(204);
    expect((await teacher.get(`/holidays?academicYearId=${yearId}`)).body.items).toHaveLength(1);
  });

  test('the end date cannot be before the start date', async () => {
    expect((await holiday(day(5), day(4))).status).toBe(400);
  });

  test('a holiday must sit inside its academic year', async () => {
    expect((await holiday(day(300))).body.error.code).toBe('OUTSIDE_ACADEMIC_YEAR');
  });

  test('a teacher cannot declare or cancel holidays', async () => {
    const h = ok(await holiday(day(20)));
    expect((await teacher.post('/holidays').send({ academicYearId: yearId, kind: 'HOLIDAY', title: 'No', from: day(3), to: day(3) })).status).toBe(403);
    expect((await teacher.delete(`/holidays/${h.id}`)).status).toBe(403);
  });
});

describe('holidays and attendance', () => {
  const register = (date: string, submitted: boolean) =>
    t.db.attendanceRegister.create({
      data: { sectionId: section, date: new Date(date), ...(submitted ? { status: 'SUBMITTED', submittedAt: new Date() } : {}) },
    });

  test('declaring a holiday over submitted attendance asks for confirmation first', async () => {
    const r = await register(day(-2), true);
    const res = await holiday(day(-2));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ATTENDANCE_EXISTS');
    expect(await t.db.calendarEvent.count()).toBe(0);
    expect((await t.db.attendanceRegister.findUniqueOrThrow({ where: { id: r.id } })).voidedAt).toBeNull();
  });

  test('once confirmed, the registers are voided with an audit entry each', async () => {
    const r = await register(day(-2), true);
    expect((await holiday(day(-2), day(-2), { confirmVoid: true })).status).toBe(201);
    expect((await t.db.attendanceRegister.findUniqueOrThrow({ where: { id: r.id } })).voidedAt).not.toBeNull();
    expect(await t.db.auditEvent.count({ where: { action: 'attendance.voided', entityId: r.id } })).toBe(1);
  });

  test('a holiday for another stage leaves this section alone', async () => {
    const r = await register(day(-2), true);
    expect((await holiday(day(-2), day(-2), { stages: ['PRIMARY'] })).status).toBe(201);
    expect((await t.db.attendanceRegister.findUniqueOrThrow({ where: { id: r.id } })).voidedAt).toBeNull();
  });

  test('a register cannot be opened on a declared holiday', async () => {
    ok(await holiday(today));
    await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
    const vp = await signIn(t, 'vp@school.test');
    const res = await vp.post('/attendance/registers').send({ sectionId: section, date: today });
    expect(res.body.error.code).toBe('NOT_A_WORKING_DAY');
  });

  test('if the holiday is cancelled, the voided register opens again and must be resubmitted', async () => {
    const r = await register(today, true);
    const h = ok(await holiday(today, today, { confirmVoid: true }));
    ok(await admin.delete(`/holidays/${h.id}`).then((x) => ({ status: x.status, body: {} })));
    await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
    const vp = await signIn(t, 'vp@school.test');
    const res = await vp.post('/attendance/registers').send({ sectionId: section, date: today });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: r.id, status: 'OPEN' });
  });
});
