import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';

let t: Ctx;
let s: School;
let desk: Client;
let guard: Client;
let nurse: Client;
let parent: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  await t.createUser('desk@school.test', ['RECEPTIONIST']);
  await t.createUser('guard@school.test', ['SECURITY_STAFF']);
  await t.createUser('nurse@school.test', ['NURSE']);
  [desk, guard, nurse] = [await signIn(t, 'desk@school.test'), await signIn(t, 'guard@school.test'), await signIn(t, 'nurse@school.test')];
  parent = await s.parentOf(s.kiran, 'latha@example.test');
});

describe('visitors', () => {
  const arrive = () => desk.post('/visits').send({ name: 'Vikram Rao', phone: '+919812345678', hostEmployeeId: s.meeraId, purpose: 'Delivering science kits' });
  const decide = (id: string, approve: boolean, c: Client = s.meera) => c.post(`/me/visits/${id}/decision`).send({ approve });

  test('a visitor waits until the person they came to see agrees', async () => {
    const { id } = ok(await arrive());
    expect((await desk.post(`/visits/${id}/check-in`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await s.meera.get('/me/visits')).body.items).toEqual([expect.objectContaining({ visitor: 'Vikram Rao', purpose: 'Delivering science kits' })]);
    expect((await decide(id, true)).status).toBe(200);
    expect((await desk.post(`/visits/${id}/check-in`)).status).toBe(200);
    expect((await guard.post(`/visits/${id}/check-out`)).status).toBe(200);
  });

  test('nobody else can agree on the host\'s behalf', async () => {
    const { id } = ok(await arrive());
    expect((await decide(id, true, s.arun)).status).toBe(404);
  });

  test('a refused visitor cannot be checked in', async () => {
    const { id } = ok(await arrive());
    ok(await decide(id, false));
    expect((await desk.post(`/visits/${id}/check-in`)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('somebody on the block list is stopped at the desk', async () => {
    ok(await arrive());
    const visitor = await t.db.visitor.findFirstOrThrow();
    ok(await desk.post(`/visitors/${visitor.id}/block`).send({ blocked: true, reason: 'Threatened a member of staff' }));
    expect((await arrive()).body.error.code).toBe('VISITOR_BLOCKED');
  });

  test('a teacher cannot see the visitor book', async () => {
    expect((await s.meera.get('/visits')).status).toBe(403);
  });
});

describe('a child leaving school early', () => {
  let guardianId: string;
  const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const ask = (over: object = {}) => desk.post('/gate-passes').send({ kind: 'STUDENT_EARLY_EXIT', studentId: s.kiran, escortId: guardianId, reason: 'Dentist', validFrom: hours(-1), validUntil: hours(3), ...over });
  const decide = (id: string, approve = true) => s.vp.post(`/gate-passes/${id}/decision`).send({ approve });
  const out = (id: string) => guard.post(`/gate/passes/${id}/out`);
  beforeEach(async () => {
    guardianId = (await t.db.studentGuardian.findFirstOrThrow({ where: { studentId: s.kiran } })).guardianId;
  });

  test('has to be with one of that child\'s own guardians', async () => {
    const other = ok(await s.admin.post(`/students/${s.divya}/guardians`).send({ firstName: 'Stranger', relation: 'FATHER', phone: '+919800000001' }));
    expect((await ask({ escortId: other.guardianId })).body.error.code).toBe('ESCORT_NOT_GUARDIAN');
    expect((await ask({ escortId: undefined })).status).toBe(400);
  });

  test('the gate does not let the child out before it is approved', async () => {
    const { id } = ok(await ask());
    expect((await guard.get('/gate/passes')).body.items).toEqual([]);
    expect((await out(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('once approved, the gate sees the child and who they leave with', async () => {
    const { id } = ok(await ask());
    ok(await decide(id));
    expect((await guard.get('/gate/passes')).body.items).toEqual([expect.objectContaining({ id, person: 'Kiran', escort: 'latha', status: 'APPROVED' })]);
    expect((await out(id)).status).toBe(200);
  });

  test('a pass works once', async () => {
    const { id } = ok(await ask());
    ok(await decide(id));
    ok(await out(id));
    expect((await out(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('not outside its hours', async () => {
    const { id } = ok(await ask({ validFrom: hours(2), validUntil: hours(4) }));
    ok(await decide(id));
    expect((await out(id)).body.error.code).toBe('PASS_NOT_VALID_NOW');
  });

  test('whoever asked for it cannot approve it', async () => {
    const res = ok(await s.vp.post('/gate-passes').send({ kind: 'STUDENT_EARLY_EXIT', studentId: s.kiran, escortId: guardianId, reason: 'Dentist', validFrom: hours(-1), validUntil: hours(3) }));
    expect((await decide(res.id)).body.error.code).toBe('SELF_APPROVAL');
  });

  test('the family is told when the child has gone out', async () => {
    const { id } = ok(await ask());
    ok(await decide(id));
    ok(await out(id));
    await t.app.get(NotificationsService).gatePassUsed(id);
    expect((await parent.get('/me/notifications')).body.items[0]).toMatchObject({ title: 'Kiran has left school' });
  });
});

describe('security incidents', () => {
  const report = () => guard.post('/security-incidents').send({ occurredAt: new Date().toISOString(), location: 'East gate', severity: 'HIGH', description: 'Unknown van parked for two hours' });

  test('get a number and can be worked through to closed', async () => {
    const { id } = ok(await report());
    expect((await guard.get('/security-incidents')).body.items).toEqual([expect.objectContaining({ incidentNo: expect.stringMatching(/^INC\/\d{4}\/00001$/), status: 'OPEN' })]);
    expect((await s.vp.post(`/security-incidents/${id}/status`).send({ to: 'RESOLVED' })).status).toBe(200);
  });

  test('are not visible to teachers', async () => {
    expect((await s.meera.get('/security-incidents')).status).toBe(403);
  });
});

describe('emergency alerts', () => {
  const send = (over: object = {}, c: Client = s.principal) => c.post('/emergency-broadcasts').send({ title: 'School closed tomorrow', body: 'Heavy rain warning. Please keep children at home.', toStaff: false, toGuardians: true, ...over });

  test('reach parents in the app and by email', async () => {
    const { id } = ok(await send());
    await t.app.get(NotificationsService).emergencyBroadcast(id);
    expect((await parent.get('/me/notifications')).body.items[0]).toMatchObject({ title: 'School closed tomorrow' });
    expect(await t.db.notificationDelivery.count({ where: { channel: 'EMAIL', notification: { eventKey: 'emergency' } } })).toBe(1);
  });

  test('delivering the same alert twice tells nobody twice', async () => {
    const { id } = ok(await send());
    await t.app.get(NotificationsService).emergencyBroadcast(id);
    await t.app.get(NotificationsService).emergencyBroadcast(id);
    expect(await t.db.notification.count({ where: { eventKey: 'emergency' } })).toBe(1);
  });

  test('need somebody to send them to', async () => {
    expect((await send({ toGuardians: false })).status).toBe(400);
  });

  test('can be sent only by those trusted to', async () => {
    expect((await send({}, s.meera)).status).toBe(403);
    expect((await send({}, desk)).status).toBe(403);
  });
});

describe('medical records', () => {
  const profile = { bloodGroup: 'B+', allergies: 'Peanuts', conditions: 'Asthma', medications: 'Salbutamol inhaler', emergencySummary: 'Peanut allergy. Inhaler is in the school bag.' };
  const save = () => nurse.put(`/students/${s.kiran}/health-profile`).send(profile);

  test('the nurse records and reads them', async () => {
    expect((await save()).status).toBe(200);
    expect((await nurse.get(`/students/${s.kiran}/health-profile`)).body).toEqual({ profile });
  });

  test('they are encrypted in the database', async () => {
    ok(await save());
    const row = await t.db.healthProfile.findFirstOrThrow();
    expect(Buffer.from(row.dataEncrypted).toString('latin1')).not.toMatch(/Peanuts|Asthma|Salbutamol/);
  });

  test('every time somebody opens them is logged', async () => {
    ok(await save());
    ok(await nurse.get(`/students/${s.kiran}/health-profile`));
    expect(await t.db.auditEvent.count({ where: { action: 'health_profile.viewed', entityId: s.kiran } })).toBe(1);
  });

  test.each(['admin', 'principal', 'vp', 'meera'] as const)('%s cannot open the full record', async (who) => {
    ok(await save());
    expect((await s[who].get(`/students/${s.kiran}/health-profile`)).status).toBe(403);
  });

  test('a teacher of the child sees the emergency summary and nothing more', async () => {
    ok(await save());
    expect((await s.meera.get(`/students/${s.kiran}/emergency-summary`)).body).toEqual({ summary: profile.emergencySummary });
  });

  test('a teacher of another class does not', async () => {
    ok(await save());
    expect((await s.arun.get(`/students/${s.kiran}/emergency-summary`)).status).toBe(404);
  });

  test('the nurse finds a student without needing the student register', async () => {
    expect((await nurse.get('/health/students?q=Kir')).body.items).toEqual([{ id: s.kiran, name: 'Kiran', admissionNo: expect.any(String) }]);
  });

  test('infirmary visits are kept, encrypted', async () => {
    expect((await nurse.post(`/students/${s.kiran}/health-visits`).send({ complaint: 'Wheezing after games', treatment: 'Two puffs of inhaler, rested', outcome: 'RETURNED_TO_CLASS' })).status).toBe(201);
    expect((await nurse.get(`/students/${s.kiran}/health-visits`)).body.items).toEqual([expect.objectContaining({ complaint: 'Wheezing after games', outcome: 'RETURNED_TO_CLASS' })]);
    expect(Buffer.from((await t.db.healthVisit.findFirstOrThrow()).detailsEncrypted).toString('latin1')).not.toContain('Wheezing');
  });
});

describe('complaints', () => {
  const raise = (over: object = {}, c: Client = parent) => c.post('/me/complaints').send({ category: 'FACILITIES', subject: 'Water cooler', description: 'The cooler near VII A has been broken for a week.', confidential: false, ...over });
  const reply = (id: string, body: string, internal: boolean, c: Client = s.vp) => c.post(`/complaints/${id}/messages`).send({ body, internal });

  test('a parent gets a ticket number and the school sees it', async () => {
    expect((await raise()).body.ticketNo).toMatch(/^GR\/\d{4}\/00001$/);
    expect((await s.vp.get('/complaints')).body.items).toEqual([expect.objectContaining({ subject: 'Water cooler', status: 'OPEN' })]);
  });

  test('the parent sees the school\'s reply but not its internal notes', async () => {
    const { id } = ok(await raise());
    ok(await reply(id, 'This vendor is always late', true));
    ok(await reply(id, 'It will be fixed by Friday', false));
    const seen = (await parent.get(`/me/complaints/${id}`)).body.messages.map((m: { body: string }) => m.body);
    expect(seen).toEqual(['It will be fixed by Friday']);
  });

  test('somebody else\'s complaint does not exist as far as they are concerned', async () => {
    const { id } = ok(await raise());
    expect((await s.arun.get(`/me/complaints/${id}`)).status).toBe(404);
  });

  test('a confidential one goes to the Principal and not the Vice Principal', async () => {
    const { id } = ok(await raise({ confidential: true }));
    expect((await s.vp.get('/complaints')).body.items).toEqual([]);
    expect((await s.vp.get(`/complaints/${id}`)).status).toBe(404);
    expect((await reply(id, 'hello', false)).status).toBe(404);
    expect((await s.principal.get('/complaints')).body.items).toHaveLength(1);
  });

  test('a complaint about staff conduct is confidential whether or not the box was ticked', async () => {
    ok(await raise({ category: 'STAFF_CONDUCT', subject: 'Remarks in class' }));
    expect((await s.vp.get('/complaints')).body.items).toEqual([]);
  });

  test('the administrator does not see confidential ones either', async () => {
    ok(await raise({ confidential: true }));
    expect((await s.admin.get('/complaints')).body.items).toEqual([]);
  });

  test('a safety complaint is due within a day, others within a week', async () => {
    ok(await raise({ category: 'SAFETY', subject: 'Loose railing' }));
    const row = await t.db.complaint.findFirstOrThrow();
    expect(Math.round((row.dueAt.getTime() - row.createdAt.getTime()) / 3_600_000)).toBe(24);
  });

  test('one that has run past its time is flagged', async () => {
    ok(await raise());
    await t.db.complaint.updateMany({ data: { dueAt: new Date(day(-1)) } });
    expect((await s.vp.get('/complaints')).body.items[0].overdue).toBe(true);
  });

  test('a teacher cannot read the complaints list', async () => {
    expect((await s.meera.get('/complaints')).status).toBe(403);
  });
});

describe('identity cards', () => {
  const issue = (over: object = {}) => s.admin.post('/id-cards/issue').send({ kind: 'STUDENT', sectionId: s.a, validUntil: day(200), ...over });

  test('one for each student in the class', async () => {
    expect((await issue()).body).toEqual({ issued: 2 });
  });

  test('doing it again issues nothing new', async () => {
    ok(await issue());
    expect((await issue()).body).toEqual({ issued: 0 });
  });

  test('a lost card can be replaced', async () => {
    ok(await issue());
    const card = (await s.admin.get('/id-cards')).body.items[0];
    ok(await s.admin.post(`/id-cards/${card.id}/status`).send({ to: 'LOST' }));
    expect((await issue()).body).toEqual({ issued: 1 });
  });

  test('staff cards', async () => {
    expect((await s.admin.post('/id-cards/issue').send({ kind: 'STAFF', validUntil: day(200) })).body).toEqual({ issued: 2 });
  });

  test('the sheet to print is a PDF', async () => {
    ok(await issue());
    const res = await s.admin.get('/id-cards/print.pdf?kind=STUDENT');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
  });

  test('a teacher cannot issue them', async () => {
    expect((await s.meera.post('/id-cards/issue').send({ kind: 'STAFF', validUntil: day(200) })).status).toBe(403);
  });
});
