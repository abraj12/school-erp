import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { loadConfig } from '../../src/common/config.js';
import { startWorker } from '../../src/worker.setup.js';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { ChannelNotConfiguredError, CaptureMessenger } from '../../src/modules/iam/infra/messenger.js';
import { buildMessenger } from '../../src/modules/iam/infra/messenger.factory.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import { AbsenceAlerts } from '../../src/modules/notifications/absence-alerts.js';

let t: Ctx;
let admin: Client;
let vp: Client;
let notifications: NotificationsService;
let alerts: AbsenceAlerts;
let kiran: string;
let enrollmentId: string;
let section: string;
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
  alerts = t.app.get(AbsenceAlerts);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
  admin = await signIn(t, 'admin@school.test');
  vp = await signIn(t, 'vp@school.test');
  const yearId = ok(await admin.post('/academic-years').send({ name: 'current', startsOn: day(-120), endsOn: day(200) })).id;
  ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [], leaveTreatment: 'EXCLUDED' }));
  const classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  section = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: day(-100) })).id;
  ok(await admin.post('/sections/allocations').send({ sectionId: section, studentIds: [kiran], joinedOn: day(-90) }));
  enrollmentId = (await t.db.enrollment.findFirstOrThrow()).id;
  father = ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Suresh', phone: '+919876500000', relation: 'FATHER', isPrimary: true })).guardianId;
  t.mail.sent.length = 0;
});

async function take(status: string, offset = 0, submit = true) {
  const r = ok(await vp.post('/attendance/registers').send({ sectionId: section, date: day(offset) }));
  ok(await vp.put(`/attendance/registers/${r.id}/records`).send({ records: [{ enrollmentId, status }] }));
  if (submit) ok(await vp.post(`/attendance/registers/${r.id}/submit`));
  return r.id as string;
}
const deliveries = () => t.db.notificationDelivery.findMany({ where: { channel: 'SMS' }, orderBy: { createdAt: 'asc' } });
async function sendAll() {
  for (const d of await t.db.notificationDelivery.findMany({ where: { status: 'QUEUED' } })) await notifications.send(d.id);
}

describe('absence alerts', () => {
  test('submitting a register records the event in the same transaction', async () => {
    const id = await take('ABSENT');
    expect(await t.db.outboxEvent.count({ where: { type: 'attendance.changed', aggregateId: id } })).toBe(1);
  });

  test.each(['ABSENT', 'LATE'])('a guardian is told when the student is %s', async (status) => {
    await alerts.run(await take(status));
    await sendAll();
    expect(t.mail.sent).toEqual([expect.objectContaining({ channel: 'SMS', to: '+919876500000' })]);
    expect(t.mail.sent[0]!.text).toContain('Kiran');
    expect(t.mail.sent[0]!.text).toContain(status === 'ABSENT' ? 'absent' : 'late');
    expect((await deliveries())[0]!.status).toBe('SENT');
  });

  test('nobody is told when the student is present', async () => {
    await alerts.run(await take('PRESENT'));
    expect(await t.db.notification.count()).toBe(0);
  });

  test('nothing is sent from a register that has not been submitted', async () => {
    await alerts.run(await take('ABSENT', 0, false));
    expect(await t.db.notification.count()).toBe(0);
  });

  test('running twice still alerts once', async () => {
    const id = await take('ABSENT');
    await Promise.all([alerts.run(id), alerts.run(id)]);
    await alerts.run(id);
    expect(await t.db.notification.count()).toBe(1);
    expect(await deliveries()).toHaveLength(1);
  });

  test('a guardian who is neither primary nor has portal access is not told', async () => {
    ok(await admin.post(`/students/${kiran}/guardians`).send({ firstName: 'Neighbour', phone: '+919876511111', relation: 'OTHER' }));
    await alerts.run(await take('ABSENT'));
    await sendAll();
    expect(t.mail.sent.map((m) => m.to)).toEqual(['+919876500000']);
  });

  test('eligibility is checked again at send time', async () => {
    await alerts.run(await take('ABSENT'));
    expect((await admin.delete(`/students/${kiran}/guardians/${father}`)).status).toBe(204);
    await sendAll();
    expect(t.mail.sent).toEqual([]);
    expect((await deliveries())[0]).toMatchObject({ status: 'SUPPRESSED', error: 'NOT_ELIGIBLE' });
  });

  test('a guardian with no phone number gets the in-app notice only', async () => {
    await t.db.person.updateMany({ where: { primaryPhone: '+919876500000' }, data: { primaryPhone: null } });
    await alerts.run(await take('ABSENT'));
    await sendAll();
    expect(t.mail.sent).toEqual([]);
    expect((await deliveries())[0]).toMatchObject({ status: 'SUPPRESSED', error: 'NO_DESTINATION' });
  });

  test('a number on the suppression list is not messaged', async () => {
    await notifications.suppress('SMS', '+919876500000', 'OPT_OUT');
    await alerts.run(await take('ABSENT'));
    await sendAll();
    expect(t.mail.sent).toEqual([]);
    expect((await deliveries())[0]).toMatchObject({ status: 'SUPPRESSED', error: 'SUPPRESSED_CONTACT' });
  });

  test('an unconfigured channel is recorded as such and not retried', async () => {
    await alerts.run(await take('ABSENT'));
    const spy = jestSpyThrow(new ChannelNotConfiguredError('SMS'));
    try {
      await sendAll();
    } finally {
      spy();
    }
    expect((await deliveries())[0]).toMatchObject({ status: 'SUPPRESSED', error: 'CHANNEL_NOT_CONFIGURED' });
  });

  test('a provider failure leaves the delivery queued and throws, so the job is retried', async () => {
    await alerts.run(await take('ABSENT'));
    const [d] = await deliveries();
    const spy = jestSpyThrow(new Error('gateway timeout'));
    try {
      await expect(notifications.send(d!.id)).rejects.toThrow('gateway timeout');
    } finally {
      spy();
    }
    expect((await deliveries())[0]).toMatchObject({ status: 'QUEUED', attempts: 1 });
  });

  test('a delivery that was already sent is not sent again', async () => {
    await alerts.run(await take('ABSENT'));
    const [d] = await deliveries();
    await notifications.send(d!.id);
    await notifications.send(d!.id);
    expect(t.mail.sent).toHaveLength(1);
  });

  test('if the mark is corrected before the alert runs, nothing is sent', async () => {
    const id = await take('ABSENT');
    ok(await vp.put(`/attendance/registers/${id}/records`).send({ records: [{ enrollmentId, status: 'PRESENT' }] }));
    await alerts.run(id);
    expect(await t.db.notification.count()).toBe(0);
  });

  test('if the mark is corrected after the alert went out, one correction follows', async () => {
    const id = await take('ABSENT');
    await alerts.run(id);
    await sendAll();
    const rec = await t.db.attendanceRecord.findFirstOrThrow();
    ok(await vp.post(`/attendance/records/${rec.id}/corrections`).send({ status: 'PRESENT', reason: 'Marked the wrong row' }));
    expect(await t.db.outboxEvent.count({ where: { type: 'attendance.changed', aggregateId: id } })).toBe(2);
    await alerts.run(id);
    await alerts.run(id);
    await sendAll();
    expect(t.mail.sent).toHaveLength(2);
    expect(t.mail.sent[1]!.text).toContain('corrected');
  });

  test('a register for a date well in the past sends nothing', async () => {
    await alerts.run(await take('ABSENT', -10));
    expect(await t.db.notification.count()).toBe(0);
  });

  test('a holiday declared after submission stops the alerts', async () => {
    const id = await take('ABSENT');
    const yearId = (await t.db.academicYear.findFirstOrThrow()).id;
    ok(await admin.post('/holidays').send({ academicYearId: yearId, kind: 'HOLIDAY', title: 'Cyclone', from: today, to: today, confirmVoid: true }));
    await alerts.run(id);
    expect(await t.db.notification.count()).toBe(0);
  });

  test('with a real worker, submitting is all it takes', async () => {
    ok(await admin.put('/settings/attendance.alertHoldMinutes').send({ value: 0 }));
    await take('ABSENT');
    const worker = await startWorker(
      { db: t.db, redisUrl: process.env.REDIS_URL!, files: t.app.get(FilesService), notifications, alerts },
      { pollMs: 100 },
    );
    try {
      for (let i = 0; i < 150 && t.mail.sent.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
      expect(t.mail.sent).toEqual([expect.objectContaining({ channel: 'SMS', to: '+919876500000' })]);
    } finally {
      await worker.close();
    }
  }, 60_000);
});

function jestSpyThrow(error: Error) {
  const original = t.mail.send.bind(t.mail);
  t.mail.send = () => Promise.reject(error);
  return () => {
    t.mail.send = original;
  };
}

describe('in-app notifications', () => {
  let teacher: Client;
  let other: Client;

  beforeEach(async () => {
    const u = await t.createUser('teacher@school.test', ['TEACHER']);
    await t.createUser('other@school.test', ['TEACHER']);
    teacher = await signIn(t, 'teacher@school.test');
    other = await signIn(t, 'other@school.test');
    const departmentId = ok(await admin.post('/departments').send({ name: 'Maths', kind: 'ACADEMIC' })).id;
    const employeeId = ok(await admin.post('/employees').send({ userId: u.id, firstName: 'Meera', departmentId, designation: 'TGT', category: 'TEACHING', employment: 'PERMANENT', joinedOn: day(-400) })).id;
    const subjectId = ok(await vp.post('/subjects').send({ code: 'MATH', name: 'Mathematics', kind: 'THEORY' })).id;
    const { id } = ok(await vp.post('/teaching-assignments').send({ employeeId, sectionId: section, subjectId, validFrom: today }));
    const event = await t.db.outboxEvent.findFirstOrThrow({ where: { type: 'teaching_assignment.created', aggregateId: id } });
    await notifications.teachingAssignmentCreated(event.aggregateId);
  });

  test('a teacher is told about a new class', async () => {
    const res = await teacher.get('/me/notifications');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ unread: 1, items: [{ title: 'You have a new class', body: 'Mathematics for VII A.', read: false }] });
  });

  test('nobody else sees it', async () => {
    expect((await other.get('/me/notifications')).body).toMatchObject({ unread: 0, items: [] });
  });

  test('it can be marked read by its recipient', async () => {
    const id = (await teacher.get('/me/notifications')).body.items[0].id;
    expect((await teacher.post(`/me/notifications/${id}/read`)).status).toBe(204);
    expect((await teacher.get('/me/notifications')).body.unread).toBe(0);
  });

  test('and not by anyone else', async () => {
    const id = (await teacher.get('/me/notifications')).body.items[0].id;
    expect((await other.post(`/me/notifications/${id}/read`)).status).toBe(404);
  });
});

describe('bounces and complaints', () => {
  const event = (type: string, to: string[]) =>
    t.db.webhookEvent.create({ data: { provider: 'RESEND', externalId: `${type}-${to.join()}`, signatureValid: true, payload: { type, data: { to } } } });

  test.each([
    ['email.bounced', 'BOUNCE'],
    ['email.complained', 'COMPLAINT'],
  ])('%s suppresses the address', async (type, reason) => {
    await notifications.processWebhook((await event(type, ['Parent@Example.test'])).id);
    expect(await t.db.contactSuppression.findMany()).toEqual([expect.objectContaining({ channel: 'EMAIL', reason })]);
    expect(await notifications.isSuppressed('EMAIL', 'parent@example.test')).toBe(true);
  });

  test('a delivered event suppresses nothing', async () => {
    await notifications.processWebhook((await event('email.delivered', ['parent@example.test'])).id);
    expect(await t.db.contactSuppression.count()).toBe(0);
  });

  test('a temporary bounce does not suppress the address', async () => {
    const e = await t.db.webhookEvent.create({ data: { provider: 'RESEND', externalId: 'soft', signatureValid: true, payload: { type: 'email.bounced', data: { to: ['p@example.test'], bounce: { type: 'Transient' } } } } });
    await notifications.processWebhook(e.id);
    expect(await t.db.contactSuppression.count()).toBe(0);
  });
});

describe('which messenger is used', () => {
  let server: Server;
  let seen: { path: string; headers: IncomingHttpHeaders; body: unknown }[] = [];
  let status = 200;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push({ path: req.url!, headers: req.headers, body: JSON.parse(raw) });
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(status === 200 ? { id: 'email_123' } : { name: 'application_error', message: 'upstream down', statusCode: status }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    seen = [];
    status = 200;
  });

  const config = (env: Record<string, string>) =>
    loadConfig({
      DATABASE_URL: 'postgresql://x', REDIS_URL: 'redis://x', APP_ORIGIN: 'https://erp.school.test',
      FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), ...env,
    });
  const resend = () => ({
    RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'School <office@mail.school.test>',
    RESEND_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  const email = { channel: 'EMAIL' as const, to: 'parent@example.test', subject: 'Hello', text: 'Body', idempotencyKey: 'delivery-1' };

  test('production refuses to start without Resend credentials', () => {
    expect(() => buildMessenger(config({ NODE_ENV: 'production' }))).toThrow(/RESEND_API_KEY/);
  });

  test('production sends email through Resend with the idempotency key', async () => {
    const res = await buildMessenger(config({ NODE_ENV: 'production', ...resend() })).send(email);
    expect(res).toEqual({ id: 'email_123' });
    expect(seen).toEqual([expect.objectContaining({
      path: '/emails',
      headers: expect.objectContaining({ authorization: 'Bearer re_test_key', 'idempotency-key': 'delivery-1' }),
      body: expect.objectContaining({ from: 'School <office@mail.school.test>', to: 'parent@example.test', subject: 'Hello', text: 'Body' }),
    })]);
  });

  test('a Resend error is an exception, never a silent success', async () => {
    status = 500;
    await expect(buildMessenger(config({ NODE_ENV: 'production', ...resend() })).send(email)).rejects.toThrow(/upstream down/);
  });

  test('production has no SMS provider yet and says so', async () => {
    await expect(buildMessenger(config({ NODE_ENV: 'production', ...resend() })).send({ channel: 'SMS', to: '+919876500000', text: 'x' })).rejects.toThrow(ChannelNotConfiguredError);
  });

  test('development without a key captures everything', () => {
    expect(buildMessenger(config({ NODE_ENV: 'development' }))).toBeInstanceOf(CaptureMessenger);
  });

  test('development with a key still does not email people who are not on the allow-list', async () => {
    await buildMessenger(config({ NODE_ENV: 'development', ...resend() })).send(email);
    expect(seen).toEqual([]);
  });

  test('staging emails an allow-listed address and nobody else', async () => {
    const m = buildMessenger(config({ NODE_ENV: 'staging', ...resend(), EMAIL_ALLOWLIST: 'qa@school.test, Parent@Example.test' }));
    await m.send(email);
    await m.send({ ...email, to: 'someone-else@example.test' });
    expect(seen.map((s) => (s.body as { to: string }).to)).toEqual(['parent@example.test']);
  });
});

describe('sign-in messages when a provider is down', () => {
  test.each([
    ['/auth/otp/request', { phone: '+919876522222' }, { phone: '+919876533333' }],
    ['/auth/password/forgot', { identifier: 'known@school.test' }, { identifier: 'unknown@school.test' }],
  ])('%s answers the same whether or not the account exists', async (path, known, unknown) => {
    await t.createUser('known@school.test', ['TEACHER'], { phone: '+919876522222' });
    const post = (body: object) => t.http().post(`/api/v1${path}`).set('Origin', 'http://localhost:3000').send(body);
    const restore = jestSpyThrow(new ChannelNotConfiguredError('SMS'));
    try {
      const [a, b] = [await post(known), await post(unknown)];
      expect(a.status).toBeLessThan(300);
      expect(a.status).toBe(b.status);
      expect(a.body).toEqual(b.body);
    } finally {
      restore();
    }
  });
});
