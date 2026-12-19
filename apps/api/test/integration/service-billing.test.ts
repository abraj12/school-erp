import { randomUUID } from 'node:crypto';
import { Invoices } from '../../src/modules/finance/invoices.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

/** Transport and hostel fees: charged through the ordinary invoice run, only to the children who use the service. */

let t: Ctx;
let admin: Client;
let acct: Client;
let principal: Client;
let manager: Client;
let teacher: Client;
let yearId: string;
let classId: string;
let section: string;
let kiran: string;
let divya: string;
let tuition: string;
let bus: string;
let lodging: string;
let near: string;
let far: string;
let pickup: string;
let drop: string;

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const R = (n: number) => n * 100;
const ALL_MONTHS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3];
const d = (s: string) => new Date(s);

async function approveAll() {
  for (const r of (await principal.get('/me/approvals')).body.items) {
    ok(await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'APPROVE' }));
  }
}
async function structure(items: { feeHeadId: string; amount: number; prorate?: boolean }[]) {
  const { id } = ok(await acct.post('/fee-structures').send({
    academicYearId: yearId, name: `S-${randomUUID()}`, classId,
    items: items.map((i) => ({ months: ALL_MONTHS, dueDay: 10, ...i })),
  }));
  ok(await acct.post(`/fee-structures/${id}/submit`));
  await approveAll();
}
async function setFare(stopId: string, feeHeadId: string | null) {
  ok(await acct.put(`/transport-fares/${stopId}`).send({ feeHeadId }));
  await approveAll();
}
const head = async (code: string, kind: string): Promise<string> => ok(await acct.post('/fee-heads').send({ code, name: code, kind })).id;
const preview = (period: string) => acct.post('/invoice-runs').send({ academicYearId: yearId, period });
const bill = async (period: string) => {
  const id = ok(await preview(period)).id as string;
  ok(await acct.post(`/invoice-runs/${id}/approve`));
  await t.app.get(Invoices).execute(id);
  return ok(await acct.get(`/invoice-runs/${id}`));
};
async function charged(studentId: string, period = '2027-06'): Promise<Record<string, number>> {
  const lines = await t.db.invoiceLine.findMany({
    where: { voided: false, kind: 'CHARGE', invoice: { studentId, periodKey: period } },
    include: { feeHead: true },
  });
  return Object.fromEntries(lines.map((l) => [l.feeHead.code, Number(l.amount)]));
}
async function seat(studentId: string, stopId: string, from: string, until: string | null = null, template = pickup): Promise<string> {
  return (await t.db.transportAllocation.create({ data: { studentId, stopId, tripTemplateId: template, validFrom: d(from), validUntil: until ? d(until) : null } })).id;
}
async function stay(studentId: string, status: 'APPROVED' | 'ACTIVE' | 'CHECKED_OUT', from: string | null, until: string | null = null) {
  const hostel = await t.db.hostel.upsert({ where: { name: 'North' }, create: { name: 'North' }, update: {} });
  await t.db.hostelAdmission.create({ data: { studentId, hostelId: hostel.id, academicYearId: yearId, status, checkedInOn: from ? d(from) : null, checkedOutOn: until ? d(until) : null } });
}

let nearStop: string;
let farStop: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('acct@school.test', ['ACCOUNTANT']);
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  await t.createUser('transport@school.test', ['TRANSPORT_MANAGER']);
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  acct = await signIn(t, 'acct@school.test');
  principal = await signIn(t, 'principal@school.test');
  manager = await signIn(t, 'transport@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  yearId = ok(await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).id;
  classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  section = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-01' })).id;
  divya = ok(await admin.post('/students').send({ firstName: 'Divya', admittedOn: '2027-04-01' })).id;
  ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [kiran, divya], joinedOn: '2027-04-01' }));
  tuition = await head('TUITION', 'TUITION');
  bus = await head('BUS', 'TRANSPORT');
  lodging = await head('LODGING', 'HOSTEL');

  const department = await t.db.department.create({ data: { name: 'Transport', kind: 'SUPPORT' } });
  const person = await t.db.person.create({ data: { firstName: 'Suresh' } });
  const driver = await t.db.employee.create({ data: { personId: person.id, employeeCode: 'E-DRV', departmentId: department.id, designation: 'Driver', category: 'SUPPORT', employment: 'PERMANENT', joinedOn: d('2020-01-01') } });
  const vehicle = await t.db.vehicle.create({ data: { registrationNo: 'MH12AB1234', capacity: 2, insuranceUntil: d('2099-01-01'), fitnessUntil: d('2099-01-01') } });
  const route = await t.db.transportRoute.create({ data: { code: 'R1', name: 'Baner' } });
  nearStop = (await t.db.routeStop.create({ data: { routeId: route.id, sequence: 1, name: 'Aundh' } })).id;
  farStop = (await t.db.routeStop.create({ data: { routeId: route.id, sequence: 2, name: 'Baner Road' } })).id;
  const run = { routeId: route.id, vehicleId: vehicle.id, driverId: driver.id };
  pickup = (await t.db.tripTemplate.create({ data: { ...run, direction: 'PICKUP', startsAt: '07:30' } })).id;
  drop = (await t.db.tripTemplate.create({ data: { ...run, direction: 'DROP', startsAt: '15:30' } })).id;
});

describe('the bus fee', () => {
  beforeEach(() => structure([{ feeHeadId: tuition, amount: R(10_000) }, { feeHeadId: bus, amount: R(3_000), prorate: true }]));

  test('is charged to a child with a seat and to nobody else', async () => {
    await seat(kiran, nearStop, '2027-04-01');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ TUITION: R(10_000), BUS: R(3_000) });
    expect(await charged(divya)).toEqual({ TUITION: R(10_000) });
  });

  test('is not charged for a month before the seat begins', async () => {
    await seat(kiran, nearStop, '2027-07-01');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ TUITION: R(10_000) });
  });

  test('is not charged for a month after the seat ended', async () => {
    await seat(kiran, nearStop, '2027-04-01', '2027-05-31');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ TUITION: R(10_000) });
  });

  test('a seat from the 16th is charged for half of a 30-day month', async () => {
    await seat(kiran, nearStop, '2027-06-16');
    await bill('2027-06');
    expect((await charged(kiran)).BUS).toBe(R(1_500));
  });

  test('a seat given up on the 10th is charged for ten days', async () => {
    await seat(kiran, nearStop, '2027-04-01', '2027-06-10');
    await bill('2027-06');
    expect((await charged(kiran)).BUS).toBe(R(1_000));
  });

  test('riding both ways is charged once', async () => {
    await seat(kiran, nearStop, '2027-04-01');
    await seat(kiran, nearStop, '2027-04-01', null, drop);
    await bill('2027-06');
    expect((await charged(kiran)).BUS).toBe(R(3_000));
  });

  test('giving up the morning seat but keeping the afternoon one is still a full month', async () => {
    await seat(kiran, nearStop, '2027-04-01', '2027-06-10');
    await seat(kiran, nearStop, '2027-04-01', null, drop);
    await bill('2027-06');
    expect((await charged(kiran)).BUS).toBe(R(3_000));
  });

  test('days before the child joined the class do not count', async () => {
    await t.db.enrollment.updateMany({ where: { studentId: kiran }, data: { joinedOn: d('2027-06-21') } });
    await seat(kiran, nearStop, '2027-04-01');
    await bill('2027-06');
    expect((await charged(kiran)).BUS).toBe(R(1_000));
  });

  test('a seat given after the month was billed is picked up by running the month again', async () => {
    await bill('2027-06');
    await seat(kiran, nearStop, '2027-06-01');
    expect(await bill('2027-06')).toMatchObject({ invoices: 1, total: R(3_000) });
    expect((await charged(kiran)).BUS).toBe(R(3_000));
  });

  test('running the month again bills nobody twice', async () => {
    await seat(kiran, nearStop, '2027-04-01');
    await bill('2027-06');
    expect(await bill('2027-06')).toMatchObject({ invoices: 0 });
  });
});

describe('a bus fee that is not pro-rated', () => {
  test('is charged in full for any part of a month', async () => {
    await structure([{ feeHeadId: bus, amount: R(3_000) }]);
    await seat(kiran, nearStop, '2027-06-28');
    await bill('2027-06');
    expect((await charged(kiran)).BUS).toBe(R(3_000));
  });
});

describe('different fares for different stops', () => {
  beforeEach(async () => {
    near = await head('BUS_NEAR', 'TRANSPORT');
    far = await head('BUS_FAR', 'TRANSPORT');
    await setFare(nearStop, near);
    await setFare(farStop, far);
  });
  const both = (prorate: boolean) => structure([
    { feeHeadId: near, amount: R(1_500), prorate },
    { feeHeadId: far, amount: R(2_400), prorate },
    { feeHeadId: bus, amount: R(3_000), prorate },
  ]);

  test('each child pays the fare of their own stop', async () => {
    await both(false);
    await seat(kiran, nearStop, '2027-04-01');
    await seat(divya, farStop, '2027-04-01');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ BUS_NEAR: R(1_500) });
    expect(await charged(divya)).toEqual({ BUS_FAR: R(2_400) });
  });

  test('a stop with no fare of its own pays the general bus fee', async () => {
    await setFare(farStop, null);
    await both(false);
    await seat(divya, farStop, '2027-04-01');
    await bill('2027-06');
    expect(await charged(divya)).toEqual({ BUS: R(3_000) });
  });

  test('where the two ways use different stops, the morning stop sets the fare', async () => {
    await both(false);
    await seat(kiran, farStop, '2027-04-01', null, drop);
    await seat(kiran, nearStop, '2027-04-01');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ BUS_NEAR: R(1_500) });
  });

  test('moving house mid-month splits a pro-rated fare by days', async () => {
    await both(true);
    await seat(kiran, nearStop, '2027-04-01', '2027-06-15');
    await seat(kiran, farStop, '2027-06-16');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ BUS_NEAR: R(750), BUS_FAR: R(1_200) });
  });

  test('moving house mid-month does not charge two full fares', async () => {
    await both(false);
    await seat(kiran, nearStop, '2027-04-01', '2027-06-15');
    await seat(kiran, farStop, '2027-06-16');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ BUS_NEAR: R(1_500) });
  });
});

describe('the hostel fee', () => {
  beforeEach(() => structure([{ feeHeadId: lodging, amount: R(9_000), prorate: true }]));

  test('is charged to a child living in the hostel and to nobody else', async () => {
    await stay(kiran, 'ACTIVE', '2027-04-01');
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({ LODGING: R(9_000) });
    expect(await charged(divya)).toEqual({});
  });

  test('is not charged for an approved place the child has not moved into', async () => {
    await stay(kiran, 'APPROVED', null);
    await bill('2027-06');
    expect(await charged(kiran)).toEqual({});
  });

  test('moving in on the 16th is charged for half a month', async () => {
    await stay(kiran, 'ACTIVE', '2027-06-16');
    await bill('2027-06');
    expect((await charged(kiran)).LODGING).toBe(R(4_500));
  });

  test('moving out on the 10th is charged for ten days', async () => {
    await stay(kiran, 'CHECKED_OUT', '2027-04-01', '2027-06-10');
    await bill('2027-06');
    expect((await charged(kiran)).LODGING).toBe(R(3_000));
  });

  test('stops the month after the child moved out', async () => {
    await stay(kiran, 'CHECKED_OUT', '2027-04-01', '2027-06-10');
    await bill('2027-07');
    expect(await charged(kiran, '2027-07')).toEqual({});
  });
});

describe('the preview warns about children who would not be charged', () => {
  test('a child with a seat and no bus fee set up', async () => {
    await structure([{ feeHeadId: tuition, amount: R(10_000) }]);
    await seat(kiran, nearStop, '2027-04-01');
    expect((await preview('2027-06')).body.unbilled).toEqual([{ service: 'TRANSPORT', student: 'Kiran' }]);
  });

  test('a child in the hostel and no hostel fee set up', async () => {
    await stay(divya, 'ACTIVE', '2027-04-01');
    expect((await preview('2027-06')).body.unbilled).toEqual([{ service: 'HOSTEL', student: 'Divya' }]);
  });

  test('nobody, once the fee is set up', async () => {
    await structure([{ feeHeadId: bus, amount: R(3_000) }]);
    await seat(kiran, nearStop, '2027-04-01');
    expect((await preview('2027-06')).body.unbilled).toEqual([]);
  });

  test('nobody, once the month has been billed', async () => {
    await structure([{ feeHeadId: bus, amount: R(3_000) }]);
    await seat(kiran, nearStop, '2027-04-01');
    await bill('2027-06');
    expect((await preview('2027-06')).body.unbilled).toEqual([]);
  });
});

describe('setting a stop\'s fare', () => {
  test('nothing changes until the Principal approves it', async () => {
    ok(await acct.put(`/transport-fares/${farStop}`).send({ feeHeadId: bus }));
    expect((await t.db.routeStop.findUniqueOrThrow({ where: { id: farStop } })).feeHeadId).toBeNull();
    expect((await t.db.feeHead.findUniqueOrThrow({ where: { id: bus } })).stopFare).toBe(false);
    expect((await principal.get('/me/approvals')).body.items).toEqual([expect.objectContaining({ process: 'STOP_FARE', summary: 'Bus fare at Baner Road: BUS instead of the general bus fee' })]);
  });

  test('a change the Principal refuses is not made', async () => {
    ok(await acct.put(`/transport-fares/${farStop}`).send({ feeHeadId: bus }));
    const [r] = (await principal.get('/me/approvals')).body.items;
    ok(await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'REJECT', comment: 'Not agreed' }));
    expect((await t.db.routeStop.findUniqueOrThrow({ where: { id: farStop } })).feeHeadId).toBeNull();
  });

  test('a fee already charged to every rider cannot be turned into one stop\'s fare', async () => {
    await structure([{ feeHeadId: bus, amount: R(3_000) }]);
    expect((await acct.put(`/transport-fares/${farStop}`).send({ feeHeadId: bus })).body.error.code).toBe('FEE_CHARGED_TO_ALL_RIDERS');
  });

  test('nor if it was added to a fee structure while the change waited for approval', async () => {
    ok(await acct.put(`/transport-fares/${farStop}`).send({ feeHeadId: bus }));
    const [r] = (await principal.get('/me/approvals')).body.items;
    const { id } = ok(await acct.post('/fee-structures').send({ academicYearId: yearId, name: 'Meanwhile', classId, items: [{ feeHeadId: bus, amount: R(3_000), months: [6], dueDay: 10 }] }));
    ok(await acct.post(`/fee-structures/${id}/submit`));
    const res = await principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'APPROVE' });
    expect(res.body.error.code).toBe('FEE_CHARGED_TO_ALL_RIDERS');
  });

  test('the accountant sees every stop and the fare it uses', async () => {
    await setFare(farStop, bus);
    expect((await acct.get('/transport-fares')).body.items).toEqual([
      { stopId: nearStop, route: 'Baner', stop: 'Aundh', feeHeadId: null },
      { stopId: farStop, route: 'Baner', stop: 'Baner Road', feeHeadId: bus },
    ]);
  });

  test('only a transport fee head can be a fare', async () => {
    expect((await acct.put(`/transport-fares/${farStop}`).send({ feeHeadId: tuition })).body.error.code).toBe('NOT_A_TRANSPORT_FEE');
  });

  test('the change is in the audit log', async () => {
    await setFare(farStop, bus);
    expect(await t.db.auditEvent.count({ where: { action: 'route_stop.fare_set', entityId: farStop } })).toBe(1);
  });

  test.each([['the transport manager', () => manager], ['a teacher', () => teacher]])('%s cannot set it', async (_n, who) => {
    expect((await who().put(`/transport-fares/${farStop}`).send({ feeHeadId: bus })).status).toBe(403);
  });
});

describe('taking a child off the bus', () => {
  let id: string;
  const end = (lastDay: string, who: () => Client = () => manager) => who().post(`/transport/allocations/${id}/end`).send({ lastDay });
  beforeEach(async () => {
    id = await seat(kiran, nearStop, '2027-04-01');
  });

  test('the run lists who has a seat', async () => {
    expect((await manager.get(`/transport/trip-templates/${pickup}/riders`)).body.items).toEqual([
      { id, student: 'Kiran', stop: 'Aundh', validFrom: '2027-04-01', validUntil: null },
    ]);
  });

  test('records the last day', async () => {
    expect((await end('2027-06-10')).status).toBe(200);
    expect((await t.db.transportAllocation.findUniqueOrThrow({ where: { id } })).validUntil).toEqual(d('2027-06-10'));
  });

  test('the last day cannot be before the seat began', async () => {
    expect((await end('2027-03-31')).body.error.code).toBe('BEFORE_SEAT_BEGAN');
  });

  test('a seat that has an end date cannot be extended this way', async () => {
    ok(await end('2027-06-10'));
    expect((await end('2027-09-10')).body.error.code).toBe('SEAT_ALREADY_ENDED');
  });

  test('a wrong end date can be brought earlier', async () => {
    ok(await end('2027-06-10'));
    expect((await end('2027-06-05')).status).toBe(200);
  });

  test('is in the audit log, with the end date it had before', async () => {
    ok(await end('2027-06-10'));
    ok(await end('2027-06-05'));
    const rows = await t.db.auditEvent.findMany({ where: { action: 'transport_allocation.ended', entityId: id }, orderBy: { seq: 'asc' } });
    expect(rows.map((r) => r.before)).toEqual([{ lastDay: null }, { lastDay: '2027-06-10' }]);
  });

  test('a child cannot be taken off the bus backdated, which would wipe out fees already owed', async () => {
    await t.db.transportAllocation.update({ where: { id }, data: { validFrom: d('2020-04-01') } });
    expect((await end('2020-06-10')).body.error.code).toBe('LAST_DAY_IN_THE_PAST');
    expect((await t.db.transportAllocation.findUniqueOrThrow({ where: { id } })).validUntil).toBeNull();
  });

  test('a teacher cannot do it or see the list', async () => {
    expect((await end('2027-06-10', () => teacher)).status).toBe(403);
    expect((await teacher.get(`/transport/trip-templates/${pickup}/riders`)).status).toBe(403);
  });
});
