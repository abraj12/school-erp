/** Batch 7: the day's trips appear by themselves, and the transport manager hears when one is late or goes quiet. */
import { TripAutomation } from '../../src/modules/residential/trip-automation.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let manager: Client;
let driver: { id: string; client: Client };
let route: string;
let vehicle: string;
let auto: TripAutomation;

beforeAll(async () => {
  t = await startApp();
  auto = t.app.get(TripAutomation);
}, 120_000);
afterAll(() => t?.close());

/** The school's clock, as HH:MM, a number of minutes from now. */
const hhmm = (minutes: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date(t.clock.now().getTime() + minutes * 60_000));
const titles = async (c: Client) => ((await c.get('/me/notifications')).body.items as { title: string }[]).map((n) => n.title);

beforeEach(async () => {
  s = await buildSchool(t);
  await t.createUser('transport@school.test', ['TRANSPORT_MANAGER']);
  manager = await signIn(t, 'transport@school.test');
  const user = await t.createUser('driver@school.test', ['DRIVER']);
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  const id = ok(await s.admin.post('/employees').send({ userId: user.id, firstName: 'Suresh', departmentId, designation: 'Driver', category: 'SUPPORT', employment: 'PERMANENT', joinedOn: day(-300) })).id as string;
  driver = { id, client: await signIn(t, 'driver@school.test') };
  vehicle = ok(await manager.post('/transport/vehicles').send({ registrationNo: 'MH12AB1234', capacity: 20, insuranceUntil: day(100), fitnessUntil: day(100) })).id;
  route = ok(await manager.post('/transport/routes').send({ code: 'R1', name: 'Baner', stops: ['Baner Road'] })).id;
});

const run = (startsAt: string, direction = 'PICKUP', vehicleId = vehicle) => manager.post('/transport/trip-templates').send({ routeId: route, direction, vehicleId, driverId: driver.id, startsAt });

describe('trips scheduled each day', () => {
  test('every run gets its trip for the day, once', async () => {
    ok(await run('07:30'));
    ok(await run('15:30', 'DROP'));
    expect(await auto.schedule()).toBe(2);
    expect(await auto.schedule()).toBe(0);
    expect((await manager.get('/transport/trips')).body.items).toHaveLength(2);
  });

  test('nothing is scheduled on a holiday', async () => {
    ok(await run('07:30'));
    const year = await t.db.academicYear.findFirstOrThrow();
    await t.db.calendarEvent.create({ data: { academicYearId: year.id, title: 'Founders day', kind: 'HOLIDAY', startsAt: new Date(`${day(0)}T00:00:00+05:30`), endsAt: new Date(`${day(0)}T23:59:59+05:30`), status: 'PUBLISHED' } });
    expect(await auto.schedule()).toBe(0);
  });

  test('a bus that is not fit to run is left out, and the transport manager is told', async () => {
    const other = ok(await manager.post('/transport/vehicles').send({ registrationNo: 'MH12ZZ0001', capacity: 20, insuranceUntil: day(100), fitnessUntil: day(100) })).id;
    ok(await run('07:30'));
    ok(await run('07:45', 'PICKUP', other));
    await t.db.vehicle.update({ where: { id: other }, data: { insuranceUntil: new Date(day(-1)) } });
    expect(await auto.schedule()).toBe(1);
    expect(await titles(manager)).toContain('MH12ZZ0001 cannot run today');
  });
});

describe('late starts and lost signals', () => {
  test('a trip not started ten minutes after its time is flagged to the manager and the driver, once', async () => {
    ok(await run(hhmm(-20)));
    await auto.schedule();
    expect(await auto.watch()).toBe(1);
    expect(await auto.watch()).toBe(0);
    expect(await titles(manager)).toContain('Baner pickup has not started');
    expect(await titles(driver.client)).toContain('Baner pickup has not started');
  });

  test('a trip that is not yet due, or has started, is not flagged', async () => {
    ok(await run(hhmm(-5)));
    await auto.schedule();
    expect(await auto.watch()).toBe(0);
    const trip = await t.db.trip.findFirstOrThrow();
    await t.db.tripTemplate.updateMany({ data: { startsAt: hhmm(-30) } });
    ok(await driver.client.post(`/me/trips/${trip.id}/start`));
    expect(await auto.watch()).toBe(0);
  });

  test('a running trip whose position has not been heard for five minutes is flagged, once per silence', async () => {
    ok(await run(hhmm(-1)));
    await auto.schedule();
    const trip = await t.db.trip.findFirstOrThrow();
    ok(await driver.client.post(`/me/trips/${trip.id}/start`));
    ok(await driver.client.post(`/me/trips/${trip.id}/location`).send({ lat: 18.56, lng: 73.78 }));
    expect(await auto.watch()).toBe(0);
    t.clock.advanceMinutes(6);
    expect(await auto.watch()).toBe(1);
    expect(await auto.watch()).toBe(0);
    expect(await titles(manager)).toContain('Baner pickup has gone quiet');
  });

  test('a running trip that never shares its position is flagged too', async () => {
    ok(await run(hhmm(-1)));
    await auto.schedule();
    const trip = await t.db.trip.findFirstOrThrow();
    ok(await driver.client.post(`/me/trips/${trip.id}/start`));
    t.clock.advanceMinutes(6);
    expect(await auto.watch()).toBe(1);
  });

  test('a finished trip is never flagged', async () => {
    ok(await run(hhmm(-1)));
    await auto.schedule();
    const trip = await t.db.trip.findFirstOrThrow();
    ok(await driver.client.post(`/me/trips/${trip.id}/start`));
    ok(await driver.client.post(`/me/trips/${trip.id}/end`).send({ busChecked: true }));
    t.clock.advanceMinutes(20);
    expect(await auto.watch()).toBe(0);
  });
});

describe('the fleet map', () => {
  const start = async () => {
    ok(await run(hhmm(-1)));
    await auto.schedule();
    const trip = await t.db.trip.findFirstOrThrow();
    ok(await driver.client.post(`/me/trips/${trip.id}/start`));
    return trip.id;
  };

  test('shows the buses that are running, with where they were last heard', async () => {
    await start();
    expect((await manager.get('/transport/fleet')).body.items).toEqual([expect.objectContaining({ route: 'Baner', direction: 'PICKUP', vehicle: 'MH12AB1234', driver: 'Suresh', lat: null, lng: null, lastHeardAt: null, quiet: false })]);
    const trip = await t.db.trip.findFirstOrThrow();
    ok(await driver.client.post(`/me/trips/${trip.id}/location`).send({ lat: 18.56, lng: 73.78 }));
    expect((await manager.get('/transport/fleet')).body.items[0]).toMatchObject({ lat: 18.56, lng: 73.78, quiet: false });
    t.clock.advanceMinutes(6);
    expect((await manager.get('/transport/fleet')).body.items[0].quiet).toBe(true);
  });

  test('leaves out trips that have not started or have finished', async () => {
    ok(await run(hhmm(60)));
    await auto.schedule();
    expect((await manager.get('/transport/fleet')).body.items).toEqual([]);
  });

  test('is for the transport manager only', async () => {
    expect((await s.meera.get('/transport/fleet')).status).toBe(403);
    expect((await driver.client.get('/transport/fleet')).status).toBe(403);
  });
});
