import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';

let t: Ctx;
let admin: Client;
let vp: Client;
let teacher: Client;
let teacherUserId: string;
let employeeId: string;
let notifications: NotificationsService;
let yearId: string;
let classId: string;
let section: string;
let other: string;
let kiran: string;
let zoya: string;
let father: string;

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
const today = day(0);

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

beforeAll(async () => {
  t = await startApp();
  notifications = t.app.get(NotificationsService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
  teacherUserId = (await t.createUser('teacher@school.test', ['TEACHER'])).id;
  admin = await signIn(t, 'admin@school.test');
  vp = await signIn(t, 'vp@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  const departmentId = ok(await admin.post('/departments').send({ name: 'Maths', kind: 'ACADEMIC' })).id;
  employeeId = ok(await admin.post('/employees').send({
    userId: teacherUserId, firstName: 'Meera', lastName: 'Iyer', departmentId,
    designation: 'TGT', category: 'TEACHING', employment: 'PERMANENT', joinedOn: day(-400),
  })).id;
  const subjectId = ok(await vp.post('/subjects').send({ code: 'MATH', name: 'Mathematics', kind: 'THEORY' })).id;
  yearId = ok(await admin.post('/academic-years').send({ name: 'current', startsOn: day(-120), endsOn: day(200) })).id;
  ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [], leaveTreatment: 'EXCLUDED' }));
  classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  section = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  other = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'B', capacity: 40 })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: day(-100) })).id;
  zoya = ok(await admin.post('/students').send({ firstName: 'Zoya', admittedOn: day(-100) })).id;
  ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [kiran], joinedOn: day(-4) }));
  ok(await admin.post('/sections/allocations').send({ sectionId: other, studentIds: [zoya], joinedOn: day(-4) }));
  father = ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Suresh', phone: '+919876500000', email: 'suresh@example.test', relation: 'FATHER', isPrimary: true })).guardianId;
  ok(await admin.post(`/students/${zoya}/guardians`).send({ firstName: 'Imran', email: 'imran@example.test', relation: 'FATHER', isPrimary: true }));
  ok(await vp.post('/teaching-assignments').send({ employeeId, sectionId: section, subjectId, validFrom: day(-60) }));
  t.mail.sent.length = 0;
});

describe('buildings and rooms', () => {
  const setUp = async () => {
    const b = ok(await admin.post('/buildings').send({ code: 'MAIN', name: 'Main block', kind: 'ACADEMIC' }));
    return ok(await admin.post('/rooms').send({ buildingId: b.id, code: 'H1', name: 'Assembly hall', floor: 0, kind: 'HALL', capacity: 300 })).id as string;
  };
  const book = (roomId: string, from: string, to: string) =>
    teacher.post('/facility-bookings').send({ roomId, purpose: 'Maths olympiad', startsAt: `${day(5)}T${from}:00+05:30`, endsAt: `${day(5)}T${to}:00+05:30` });
  const decide = (c: Client, id: string, decision: string) => c.post(`/facility-bookings/${id}/decision`).send({ decision });

  test('rooms are listed with their building', async () => {
    await setUp();
    expect((await teacher.get('/rooms')).body.items).toEqual([expect.objectContaining({ code: 'H1', building: 'Main block', capacity: 300 })]);
  });

  test('a room code is unique within its building', async () => {
    await setUp();
    const b = await t.db.building.findFirstOrThrow();
    expect((await admin.post('/rooms').send({ buildingId: b.id, code: 'H1', name: 'Again', floor: 0, kind: 'HALL', capacity: 10 })).status).toBe(409);
  });

  test('a teacher requests a booking and the Vice Principal approves it', async () => {
    const roomId = await setUp();
    const res = await book(roomId, '10:00', '12:00');
    expect(res.status).toBe(201);
    expect((await decide(vp, res.body.id, 'APPROVED')).status).toBe(200);
  });

  test('a teacher cannot approve their own request', async () => {
    const roomId = await setUp();
    expect((await decide(teacher, ok(await book(roomId, '10:00', '12:00')).id, 'APPROVED')).status).toBe(403);
  });

  test('two overlapping bookings cannot both be approved, even at the same moment', async () => {
    const roomId = await setUp();
    const a = ok(await book(roomId, '10:00', '12:00')).id;
    const b = ok(await book(roomId, '11:00', '13:00')).id;
    const res = await Promise.all([decide(vp, a, 'APPROVED'), decide(admin, b, 'APPROVED')]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(res.find((r) => r.status === 409)!.body.error.code).toBe('ROOM_ALREADY_BOOKED');
  });

  test('back-to-back bookings are fine', async () => {
    const roomId = await setUp();
    expect((await decide(vp, ok(await book(roomId, '10:00', '12:00')).id, 'APPROVED')).status).toBe(200);
    expect((await decide(vp, ok(await book(roomId, '12:00', '13:00')).id, 'APPROVED')).status).toBe(200);
  });

  test('a booking must end after it starts', async () => {
    expect((await book(await setUp(), '12:00', '10:00')).status).toBe(400);
  });
});

describe('employee exit', () => {
  const exit = (c: Client = admin, id = employeeId) => c.post(`/employees/${id}/exit`).send({ exitedOn: today, reason: 'Resigned' });

  test('marks the employee as exited and ends their classes', async () => {
    expect((await exit()).status).toBe(200);
    expect((await admin.get('/employees')).body.items[0].status).toBe('EXITED');
    expect(await t.db.teachingAssignment.count({ where: { validUntil: null } })).toBe(0);
    expect(await t.db.auditEvent.count({ where: { action: 'employee.exited', reason: 'Resigned' } })).toBe(1);
  });

  test('signs them out everywhere at once', async () => {
    expect((await teacher.get('/me')).status).toBe(200);
    ok(await exit());
    expect((await teacher.get('/me')).status).toBe(401);
  });

  test('a person with no other role cannot sign in again', async () => {
    ok(await exit());
    const res = await t.http().post('/api/v1/auth/login').set('Origin', ORIGIN).send({ identifier: 'teacher@school.test', password: PASSWORD, client: 'web' });
    expect(res.status).toBe(401);
  });

  test('a teacher who is also a parent loses staff access and keeps the parent role', async () => {
    const parent = await t.db.role.findUniqueOrThrow({ where: { key: 'PARENT' } });
    await t.db.userRole.create({ data: { userId: teacherUserId, roleId: parent.id, validFrom: new Date('2020-01-01') } });
    ok(await exit());
    const c = await signIn(t, 'teacher@school.test');
    expect((await c.get('/me')).body.roles).toEqual(['PARENT']);
  });

  test('the last School Administrator cannot be exited', async () => {
    const user = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'admin@school.test' } });
    const departmentId = (await t.db.department.findFirstOrThrow()).id;
    const { id } = ok(await admin.post('/employees').send({ userId: user.id, firstName: 'Asha', departmentId, designation: 'Admin', category: 'NON_TEACHING', employment: 'PERMANENT', joinedOn: day(-10) }));
    const res = await exit(admin, id);
    expect(res.status).toBe(422);
    expect((await admin.get('/me')).status).toBe(200);
  });

  test('cannot be done twice', async () => {
    ok(await exit());
    expect((await exit()).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a teacher cannot exit anyone', async () => {
    expect((await exit(teacher)).status).toBe(403);
  });
});

describe('teacher home', () => {
  test('lists today\'s classes with the state of each register', async () => {
    expect((await teacher.get('/me/teaching/today')).body).toEqual({
      date: today,
      sections: [{ id: section, class: 'VII', section: 'A', register: 'NOT_TAKEN' }],
    });
    ok(await teacher.post('/attendance/registers').send({ sectionId: section, date: today }));
    expect((await teacher.get('/me/teaching/today')).body.sections[0].register).toBe('OPEN');
  });

  test('says so on a holiday', async () => {
    ok(await admin.post('/holidays').send({ academicYearId: yearId, kind: 'HOLIDAY', title: 'Founders day', from: today, to: today }));
    expect((await teacher.get('/me/teaching/today')).body.sections[0].register).toBe('NOT_A_SCHOOL_DAY');
  });

  test('is empty for someone who teaches nothing', async () => {
    expect((await vp.get('/me/teaching/today')).body.sections).toEqual([]);
  });
});

describe('announcements', () => {
  const draft = (audience: object) => ({ title: 'PTM on Saturday', body: 'Please come at 10am.', audience });
  const create = async (audience: object) => ok(await admin.post('/announcements').send(draft(audience))).id as string;
  const publish = (id: string) => admin.post(`/announcements/${id}/publish`);
  async function fanOut(id: string) {
    await notifications.announcementPublished(id);
    for (const d of await t.db.notificationDelivery.findMany({ where: { status: 'QUEUED' } })) await notifications.send(d.id);
  }

  test.each([
    [{ guardians: { all: true } }, 2],
    [{ guardians: { sectionIds: ['SECTION'] } }, 1],
    [{ guardians: { classIds: ['CLASS'] } }, 2],
    [{ staff: true }, 1],
    [{ staff: true, guardians: { all: true } }, 3],
  ])('the preview for %j counts %i people', async (template, count) => {
    const audience = JSON.parse(JSON.stringify(template).replace('SECTION', section).replace('CLASS', classId));
    expect((await admin.post('/announcements/audience-preview').send({ audience })).body).toEqual({ recipients: count });
  });

  test('an audience of nobody in particular is refused', async () => {
    expect((await admin.post('/announcements').send(draft({}))).status).toBe(400);
  });

  test('a draft reaches nobody', async () => {
    const id = await create({ guardians: { all: true } });
    await fanOut(id);
    expect(await t.db.notification.count({ where: { eventKey: 'announcement.published' } })).toBe(0);
  });

  test('publishing emails the guardians of the chosen section and nobody else', async () => {
    const id = await create({ guardians: { sectionIds: [section] } });
    expect((await publish(id)).status).toBe(200);
    expect(await t.db.outboxEvent.count({ where: { type: 'announcement.published', aggregateId: id } })).toBe(1);
    await fanOut(id);
    expect(t.mail.sent).toEqual([expect.objectContaining({ channel: 'EMAIL', to: 'suresh@example.test', subject: 'PTM on Saturday', text: 'Please come at 10am.' })]);
  });

  test('a guardian of two children in the audience gets it once', async () => {
    ok(await admin.post(`/students/${zoya}/guardians`).send({ guardianId: father, relation: 'FATHER', portalAccess: true }));
    const id = await create({ guardians: { all: true } });
    ok(await publish(id));
    await fanOut(id);
    expect(t.mail.sent.filter((m) => m.to === 'suresh@example.test')).toHaveLength(1);
  });

  test('cannot be published twice or edited once published', async () => {
    const id = await create({ staff: true });
    ok(await publish(id));
    expect((await publish(id)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await admin.put(`/announcements/${id}`).send(draft({ staff: true }))).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('retracting tells the people who got it', async () => {
    const id = await create({ staff: true });
    ok(await publish(id));
    await fanOut(id);
    expect((await admin.post(`/announcements/${id}/retract`)).status).toBe(200);
    await notifications.announcementRetracted(id);
    expect((await teacher.get('/me/notifications')).body.items.map((n: { title: string }) => n.title)).toContain('Withdrawn: PTM on Saturday');
  });

  test('a teacher cannot publish', async () => {
    const id = await create({ staff: true });
    expect((await teacher.post(`/announcements/${id}/publish`)).status).toBe(403);
  });
});

describe('delivery log', () => {
  beforeEach(async () => {
    const person = await t.db.person.findFirstOrThrow({ where: { primaryPhone: '+919876500000' } });
    await notifications.notify({ eventKey: 'test', personId: person.id, dedupeKey: 'log-test', title: 'T', body: 'private text', channels: ['SMS'] });
  });

  test('shows status and a masked number, never the full number or the message', async () => {
    const res = await admin.get('/notification-deliveries');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([expect.objectContaining({ channel: 'SMS', status: 'QUEUED', destination: '••••••0000', event: 'test' })]);
    expect(JSON.stringify(res.body)).not.toContain('98765');
    expect(JSON.stringify(res.body)).not.toContain('private text');
  });

  test('is not open to teachers', async () => {
    expect((await teacher.get('/notification-deliveries')).status).toBe(403);
  });
});

describe('parent portal', () => {
  const invite = (c: Client = admin) => c.post(`/students/${kiran}/guardians/${father}/invite`);
  async function parent(): Promise<Client> {
    ok(await invite());
    const mail = t.mail.sent.find((m) => m.to === 'suresh@example.test')!;
    const token = /#token=([\w-]+)/.exec(mail.text)![1]!;
    const res = await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
    expect(res.status).toBe(204);
    return signIn(t, 'suresh@example.test');
  }

  test('inviting a guardian emails them a link and grants the parent role only', async () => {
    const c = await parent();
    expect((await c.get('/me')).body.roles).toEqual(['PARENT']);
  });

  test('a guardian with no email address cannot be invited, and is told why', async () => {
    await t.db.person.updateMany({ where: { email: 'suresh@example.test' }, data: { email: null } });
    expect((await invite()).body.error.code).toBe('GUARDIAN_HAS_NO_EMAIL');
  });

  test('someone who is not a guardian of this student cannot be invited through them', async () => {
    const res = await admin.post(`/students/${zoya}/guardians/${father}/invite`);
    expect(res.status).toBe(404);
  });

  test('a teacher cannot invite guardians', async () => {
    expect((await invite(teacher)).status).toBe(403);
  });

  test('a staff member who is also a guardian keeps their account and gains the parent role', async () => {
    const teacherPerson = (await t.db.user.findUniqueOrThrow({ where: { id: teacherUserId } })).personId;
    await t.db.person.update({ where: { id: teacherPerson }, data: { email: 'teacher@school.test' } });
    const g = await t.db.guardian.create({ data: { personId: teacherPerson } });
    await t.db.studentGuardian.create({ data: { studentId: kiran, guardianId: g.id, relation: 'MOTHER' } });
    ok(await admin.post(`/students/${kiran}/guardians/${g.id}/invite`));
    expect((await teacher.get('/me')).body.roles).toEqual(['PARENT', 'TEACHER']);
  });

  test('the parent sees their own child and no other', async () => {
    const c = await parent();
    expect((await c.get('/me/children')).body.items).toEqual([expect.objectContaining({ id: kiran, firstName: 'Kiran', class: 'VII', section: 'A' })]);
  });

  test('home shows the child\'s attendance', async () => {
    const e = await t.db.enrollment.findFirstOrThrow({ where: { studentId: kiran } });
    for (const [offset, status] of [[-4, 'PRESENT'], [-3, 'PRESENT'], [-2, 'PRESENT'], [-1, 'ABSENT'], [0, 'PRESENT']] as const) {
      const r = ok(await vp.post('/attendance/registers').send({ sectionId: section, date: day(offset) }));
      ok(await vp.put(`/attendance/registers/${r.id}/records`).send({ records: [{ enrollmentId: e.id, status }] }));
      ok(await vp.post(`/attendance/registers/${r.id}/submit`));
    }
    const c = await parent();
    expect((await c.get(`/me/home?student=${kiran}`)).body).toMatchObject({
      attendance: { percent: 80, workingDays: 5, today: 'PRESENT' },
    });
  });

  test('another family\'s child is a 404', async () => {
    const c = await parent();
    expect((await c.get(`/me/home?student=${zoya}`)).status).toBe(404);
  });

  test('switching portal access off ends their view of the child at once', async () => {
    const c = await parent();
    await t.db.studentGuardian.updateMany({ where: { guardianId: father }, data: { portalAccess: false } });
    expect((await c.get('/me/children')).body.items).toEqual([]);
    expect((await c.get(`/me/home?student=${kiran}`)).status).toBe(404);
  });

  test.each(['/students', '/attendance/sections?date=2027-01-01', '/employees', '/enquiries', '/announcements'])('a parent cannot reach the staff endpoint %s', async (path) => {
    const c = await parent();
    expect((await c.get(path)).status).toBe(403);
  });
});
