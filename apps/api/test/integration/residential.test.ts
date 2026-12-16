import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';

let t: Ctx;
let s: School;
let parent: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'latha@example.test');
});

async function employeeWithRole(email: string, firstName: string, role: string) {
  const user = await t.createUser(email, [role]);
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  const id = ok(await s.admin.post('/employees').send({ userId: user.id, firstName, departmentId, designation: role, category: 'SUPPORT', employment: 'PERMANENT', joinedOn: day(-300) })).id as string;
  return { id, client: await signIn(t, email) };
}

describe('transport', () => {
  let manager: Client;
  let driver: { id: string; client: Client };
  let vehicle: string;
  let stop: string;
  let template: string;
  const allocate = (studentId: string, over: object = {}) => manager.post('/transport/allocations').send({ studentId, stopId: stop, tripTemplateId: template, validFrom: day(-5), ...over });
  beforeEach(async () => {
    await t.createUser('transport@school.test', ['TRANSPORT_MANAGER']);
    manager = await signIn(t, 'transport@school.test');
    driver = await employeeWithRole('driver@school.test', 'Suresh', 'DRIVER');
    vehicle = ok(await manager.post('/transport/vehicles').send({ registrationNo: 'MH12AB1234', capacity: 2, insuranceUntil: day(100), fitnessUntil: day(100) })).id;
    const route = ok(await manager.post('/transport/routes').send({ code: 'R1', name: 'Baner', stops: ['Baner Road', 'Aundh'] })).id;
    stop = (await manager.get('/transport/routes')).body.items[0].stops[0].id;
    template = ok(await manager.post('/transport/trip-templates').send({ routeId: route, direction: 'DROP', vehicleId: vehicle, driverId: driver.id, startsAt: '15:30' })).id;
  });

  describe('setting up', () => {
    test('a bus whose insurance has lapsed cannot be put on a run', async () => {
      await t.db.vehicle.update({ where: { id: vehicle }, data: { insuranceUntil: new Date(day(-1)) } });
      const route = (await t.db.transportRoute.findFirstOrThrow()).id;
      expect((await manager.post('/transport/trip-templates').send({ routeId: route, direction: 'PICKUP', vehicleId: vehicle, driverId: driver.id, startsAt: '07:30' })).body.error.code).toBe('VEHICLE_NOT_FIT');
    });

    test('a child is given a seat', async () => {
      expect((await allocate(s.kiran)).status).toBe(201);
    });

    test('nobody has two seats at once', async () => {
      ok(await allocate(s.kiran));
      expect((await allocate(s.kiran)).body.error.code).toBe('ALREADY_ALLOCATED');
    });

    test('a full bus takes no more', async () => {
      ok(await allocate(s.kiran));
      ok(await allocate(s.divya));
      expect((await allocate(s.zoya)).body.error.code).toBe('BUS_FULL');
    });

    test('nor by allocating the last seat twice at the same moment', async () => {
      ok(await allocate(s.kiran));
      const results = await Promise.all([allocate(s.divya), allocate(s.zoya)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    });

    test('a teacher cannot allocate seats', async () => {
      expect((await s.meera.post('/transport/allocations').send({ studentId: s.kiran, stopId: stop, tripTemplateId: template, validFrom: today })).status).toBe(403);
    });
  });

  describe('running the trip', () => {
    let trip: string;
    const mark = (studentId: string, kind: string, c = driver.client) => c.post(`/me/trips/${trip}/boarding`).send({ studentId, kind });
    const start = () => driver.client.post(`/me/trips/${trip}/start`);
    const end = (busChecked = true) => driver.client.post(`/me/trips/${trip}/end`).send({ busChecked });
    beforeEach(async () => {
      ok(await allocate(s.kiran));
      ok(await allocate(s.divya));
      trip = ok(await manager.post('/transport/trips').send({ tripTemplateId: template, date: today })).id;
    });

    test('the driver sees it, with the children on it', async () => {
      expect((await driver.client.get('/me/trips')).body.items).toEqual([expect.objectContaining({ id: trip, route: 'Baner', students: [expect.objectContaining({ name: 'Divya' }), expect.objectContaining({ name: 'Kiran' })] })]);
    });

    test('a driver who has left no longer sees the children on the bus', async () => {
      await t.db.employee.update({ where: { id: driver.id }, data: { status: 'EXITED', exitedOn: new Date(today) } });
      expect((await driver.client.get('/me/trips')).body.items).toEqual([]);
    });

    test('somebody else\'s trip does not exist for another member of staff', async () => {
      expect((await s.meera.post(`/me/trips/${trip}/start`)).status).toBe(404);
    });

    test('nobody is marked before the trip has started', async () => {
      expect((await mark(s.kiran, 'ALIGHTED')).body.error.code).toBe('TRIP_NOT_LIVE');
    });

    test('a child who is not on this bus cannot be marked on it', async () => {
      ok(await start());
      expect((await mark(s.zoya, 'ALIGHTED')).status).toBe(404);
    });

    test('the trip cannot end while a child is unaccounted for, and says who', async () => {
      ok(await start());
      ok(await mark(s.kiran, 'ALIGHTED'));
      const res = await end();
      expect(res.body.error.code).toBe('CHILDREN_UNACCOUNTED');
      expect(res.body.error.message).toContain('Divya');
    });

    test('nor until the driver confirms the bus is empty', async () => {
      ok(await start());
      ok(await mark(s.kiran, 'ALIGHTED'));
      ok(await mark(s.divya, 'NO_SHOW'));
      expect((await end(false)).body.error.code).toBe('BUS_NOT_CHECKED');
      expect((await end()).status).toBe(200);
    });

    test('the family hears when their child gets off', async () => {
      ok(await start());
      ok(await mark(s.kiran, 'ALIGHTED'));
      const event = await t.db.boardingEvent.findFirstOrThrow();
      await t.app.get(NotificationsService).boardingRecorded(event.id);
      expect((await parent.get('/me/notifications')).body.items[0]).toMatchObject({ title: 'Kiran got off the school bus' });
    });

    describe('where the bus is', () => {
      const locate = () => driver.client.post(`/me/trips/${trip}/location`).send({ lat: 18.559, lng: 73.786 });
      const see = (id = s.kiran) => parent.get(`/me/children/${id}/bus`);

      test('a parent sees it while the trip is running', async () => {
        ok(await start());
        ok(await locate());
        expect((await see()).body).toEqual({ bus: { registrationNo: 'MH12AB1234', lat: 18.559, lng: 73.786, at: expect.any(String) } });
      });

      test('not before it starts', async () => {
        expect((await see()).body).toEqual({ bus: null });
      });

      test('and not after it ends', async () => {
        ok(await start());
        ok(await locate());
        ok(await mark(s.kiran, 'ALIGHTED'));
        ok(await mark(s.divya, 'ALIGHTED'));
        ok(await end());
        expect((await see()).body).toEqual({ bus: null });
      });

      test('never for somebody else\'s child', async () => {
        expect((await see(s.divya)).status).toBe(404);
      });
    });
  });
});

describe('hostel', () => {
  let warden: { id: string; client: Client };
  let other: { id: string; client: Client };
  let hostel: string;
  let bed: string;
  let bed2: string;
  let admission: string;
  const apply = (studentId = s.kiran) => warden.client.post('/hostel-admissions').send({ hostelId: hostel, studentId, academicYearId: s.yearId });
  const allocate = (id = admission, bedId = bed, c = warden.client) => c.post(`/hostel-admissions/${id}/bed`).send({ bedId, from: today });
  const consent = () => parent.post(`/me/hostel-admissions/${admission}/consent`);
  const checkIn = () => warden.client.post(`/hostel-admissions/${admission}/check-in`);
  beforeEach(async () => {
    warden = await employeeWithRole('warden@school.test', 'Anand', 'HOSTEL_WARDEN');
    other = await employeeWithRole('warden2@school.test', 'Farah', 'HOSTEL_WARDEN');
    hostel = ok(await s.vp.post('/hostels').send({ name: 'Tagore House' })).id;
    ok(await s.vp.post(`/hostels/${hostel}/wardens`).send({ employeeId: warden.id }));
    bed = ok(await warden.client.post(`/hostels/${hostel}/beds`).send({ room: 'B-204', code: '1' })).id;
    bed2 = ok(await warden.client.post(`/hostels/${hostel}/beds`).send({ room: 'B-204', code: '2' })).id;
    admission = ok(await apply()).id;
  });
  async function resident() {
    ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
    ok(await consent());
    ok(await allocate());
    ok(await checkIn());
  }

  describe('getting a place', () => {
    test('only the Principal approves it', async () => {
      expect((await warden.client.post(`/hostel-admissions/${admission}/decision`).send({ approve: true })).status).toBe(403);
      expect((await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true })).status).toBe(200);
    });

    test('nor can the school administrator', async () => {
      expect((await s.admin.post(`/hostel-admissions/${admission}/decision`).send({ approve: true })).status).toBe(403);
    });

    test('one application per child per year', async () => {
      expect((await apply()).body.error.code).toBe('ALREADY_APPLIED');
    });

    test('no bed before approval', async () => {
      expect((await allocate()).body.error.code).toBe('INVALID_TRANSITION');
    });

    test('no check-in without the parent\'s consent', async () => {
      ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
      ok(await allocate());
      expect((await checkIn()).body.error.code).toBe('CONSENT_REQUIRED');
    });

    test('no check-in without a bed', async () => {
      ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
      ok(await consent());
      expect((await checkIn()).body.error.code).toBe('BED_REQUIRED');
    });

    test('with all three, the child moves in', async () => {
      await resident();
      expect((await warden.client.get(`/hostels/${hostel}/residents`)).body.items).toEqual([expect.objectContaining({ student: 'Kiran', status: 'ACTIVE', bed: 'B-204 / 1' })]);
    });

    test('only the child\'s own parent can consent', async () => {
      ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
      const stranger = await s.parentOf(s.divya, 'rekha@example.test');
      expect((await stranger.post(`/me/hostel-admissions/${admission}/consent`)).status).toBe(404);
    });
  });

  describe('beds', () => {
    let second: string;
    beforeEach(async () => {
      second = ok(await apply(s.divya)).id;
      await t.db.hostelAdmission.updateMany({ data: { status: 'APPROVED' } });
    });

    test('a bed holds one child', async () => {
      ok(await allocate());
      expect((await allocate(second, bed)).body.error.code).toBe('BED_TAKEN');
      expect((await allocate(second, bed2)).status).toBe(200);
    });

    test('two wardens\' clicks on the same bed at once: one wins', async () => {
      const results = await Promise.all([allocate(admission, bed), allocate(second, bed)]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });

    test('a child has one bed at a time', async () => {
      ok(await allocate());
      expect((await allocate(admission, bed2)).body.error.code).toBe('ALREADY_HAS_BED');
    });
  });

  describe('a warden of another house', () => {
    test('cannot see these residents', async () => {
      expect((await other.client.get(`/hostels/${hostel}/residents`)).status).toBe(404);
    });
    test('cannot add beds here', async () => {
      expect((await other.client.post(`/hostels/${hostel}/beds`).send({ room: 'X', code: '9' })).status).toBe(404);
    });
    test('cannot move these children', async () => {
      await t.db.hostelAdmission.updateMany({ data: { status: 'APPROVED' } });
      expect((await allocate(admission, bed, other.client)).status).toBe(404);
    });
  });

  describe('roll call', () => {
    const open = () => warden.client.post(`/hostels/${hostel}/roll-calls`).send({ date: today, slot: 'NIGHT' });
    const submit = (id: string, status: string) => warden.client.post(`/roll-calls/${id}/submit`).send({ records: [{ admissionId: admission, status }] });
    beforeEach(resident);

    test('lists everyone who lives there', async () => {
      expect(ok(await open()).residents).toEqual([expect.objectContaining({ admissionId: admission, student: 'Kiran' })]);
    });

    test('everyone on it needs an answer before it can be submitted', async () => {
      const { id } = ok(await open());
      expect((await warden.client.post(`/roll-calls/${id}/submit`).send({ records: [] })).body.error.code).toBe('ROLL_CALL_INCOMPLETE');
    });

    test('a missing child alerts the Principal at once', async () => {
      const { id } = ok(await open());
      ok(await submit(id, 'MISSING'));
      await t.app.get(NotificationsService).residentsMissing(id);
      const n = (await s.principal.get('/me/notifications')).body.items;
      expect(n[0]).toMatchObject({ title: 'Child not found at hostel roll call' });
    });

    test('everyone present alerts nobody', async () => {
      const { id } = ok(await open());
      ok(await submit(id, 'PRESENT'));
      expect(await t.db.outboxEvent.count({ where: { type: 'hostel.residents_missing' } })).toBe(0);
    });

    test('a submitted roll call cannot be submitted again', async () => {
      const { id } = ok(await open());
      ok(await submit(id, 'PRESENT'));
      expect((await submit(id, 'MISSING')).body.error.code).toBe('INVALID_TRANSITION');
    });
  });

  describe('moving out', () => {
    test('frees the bed for the next child', async () => {
      await resident();
      expect((await warden.client.post(`/hostel-admissions/${admission}/check-out`)).status).toBe(200);
      const second = ok(await apply(s.divya)).id;
      await t.db.hostelAdmission.update({ where: { id: second }, data: { status: 'APPROVED' } });
      expect((await allocate(second, bed)).status).toBe(200);
    });
  });

  describe('who may visit', () => {
    test('the parent keeps the list, and the warden sees it', async () => {
      await resident();
      expect((await parent.post(`/me/hostel-admissions/${admission}/visitors`).send({ name: 'Mohan', relation: 'Grandfather', phone: '+919811111111' })).status).toBe(201);
      expect((await warden.client.get(`/hostel-admissions/${admission}/visitors`)).body.items).toEqual([expect.objectContaining({ name: 'Mohan', relation: 'Grandfather' })]);
    });
  });
});

describe('mess and canteen', () => {
  let mess: Client;
  let venue: string;
  beforeEach(async () => {
    await t.createUser('mess@school.test', ['MESS_MANAGER']);
    mess = await signIn(t, 'mess@school.test');
    venue = ok(await mess.post('/meal-venues').send({ name: 'Main mess' })).id;
  });

  describe('meals', () => {
    const subscribe = (studentId: string) => mess.post('/meal-subscriptions').send({ venueId: venue, studentId, validFrom: day(-5) });
    const serve = () => mess.post('/meal-attendance').send({ venueId: venue, studentId: s.kiran, meal: 'LUNCH' });
    beforeEach(async () => {
      ok(await subscribe(s.kiran));
      ok(await subscribe(s.divya));
    });

    test('the headcount is who is signed up today', async () => {
      expect((await mess.get(`/meal-venues/${venue}/today`)).body).toMatchObject({ headcount: 2, served: { LUNCH: 0 } });
    });

    test('scanning a child twice serves them once', async () => {
      ok(await serve());
      ok(await serve());
      expect((await mess.get(`/meal-venues/${venue}/today`)).body.served.LUNCH).toBe(1);
    });

    test('a child who is not signed up is not served from the plan', async () => {
      expect((await mess.post('/meal-attendance').send({ venueId: venue, studentId: s.zoya, meal: 'LUNCH' })).body.error.code).toBe('NOT_SUBSCRIBED');
    });

    test('a parent sees the published menu for their child', async () => {
      ok(await mess.put('/menus').send({ venueId: venue, date: today, meal: 'LUNCH', items: 'Dal, rice, cucumber salad' }));
      expect((await parent.get(`/me/children/${s.kiran}/menu`)).body.items).toEqual([{ date: today, meal: 'LUNCH', venue: 'Main mess', items: 'Dal, rice, cucumber salad' }]);
    });
  });

  describe('the till', () => {
    let samosa: string;
    const sell = (quantity: number, method = 'CASH', key = 'k1') => mess.post('/canteen/sales').set('Idempotency-Key', key).send({ venueId: venue, method, lines: [{ itemId: samosa, quantity }] });
    const balances = async () => {
      const out: Record<string, number> = {};
      for (const l of await t.db.journalLine.findMany({ include: { ledgerAccount: true } })) out[l.ledgerAccount.code] = (out[l.ledgerAccount.code] ?? 0) + Number(l.debit) - Number(l.credit);
      return out;
    };
    beforeEach(async () => {
      samosa = ok(await mess.post('/canteen/items').send({ venueId: venue, name: 'Samosa', price: 1_500 })).id;
    });

    test('a cash sale is priced by the server and goes into the books', async () => {
      expect((await sell(3)).body.total).toBe(4_500);
      expect(await balances()).toEqual({ CASH: 4_500, CANTEEN_INCOME: -4_500 });
    });

    test('UPI goes to the bank', async () => {
      ok(await sell(2, 'UPI'));
      expect((await balances()).BANK).toBe(3_000);
    });

    test('pressing the button twice is one sale', async () => {
      ok(await sell(1, 'CASH', 'same'));
      ok(await sell(1, 'CASH', 'same'));
      expect(await t.db.canteenSale.count()).toBe(1);
    });

    test('a parent cannot reach the till', async () => {
      expect((await parent.post('/canteen/sales').set('Idempotency-Key', 'p').send({ venueId: venue, method: 'CASH', lines: [{ itemId: samosa, quantity: 1 }] })).status).toBe(403);
    });
  });
});
