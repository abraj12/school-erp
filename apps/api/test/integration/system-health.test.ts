import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let teacher: Client;
let adminPerson: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  adminPerson = (await t.createUser('admin@school.test', ['SCHOOL_ADMIN'])).personId;
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  teacher = await signIn(t, 'teacher@school.test');
});

const event = (over: { attempts?: number; ageMinutes?: number; published?: boolean } = {}) =>
  t.db.outboxEvent.create({
    data: {
      type: 'test.event', aggregateType: 'test', aggregateId: '00000000-0000-4000-8000-000000000001', payload: {},
      attempts: over.attempts ?? 0,
      createdAt: new Date(Date.now() - (over.ageMinutes ?? 0) * 60_000),
      publishedAt: over.published ? new Date() : null,
    },
  });

describe('system health', () => {
  test('a quiet system reports nothing waiting and nothing failing', async () => {
    const res = await admin.get('/system/health');
    expect(res.status).toBe(200);
    expect(res.body.queue).toEqual({ waiting: 0, oldestWaitingMinutes: 0, failing: 0 });
    expect(res.body.messages).toEqual({ queued: 0, failedLastDay: 0 });
    expect(res.body.healthy).toBe(true);
  });

  test('waiting and repeatedly failing background work is counted, and the oldest wait is shown', async () => {
    await event({ ageMinutes: 30 });
    await event({ ageMinutes: 5, attempts: 6 });
    await event({ published: true, ageMinutes: 90 });
    const res = await admin.get('/system/health');
    expect(res.body.queue).toMatchObject({ waiting: 2, failing: 1 });
    expect(res.body.queue.oldestWaitingMinutes).toBeGreaterThanOrEqual(30);
    expect(res.body.healthy).toBe(false);
  });

  test('messages that failed in the last day are counted; older ones are not', async () => {
    const n = await t.db.notification.create({ data: { eventKey: 'test', recipientPersonId: adminPerson, data: {}, dedupeKey: 'health-test' } });
    await t.db.notificationDelivery.create({ data: { notificationId: n.id, channel: 'EMAIL', status: 'FAILED', error: 'bounced' } });
    await t.db.notificationDelivery.create({ data: { notificationId: n.id, channel: 'EMAIL', status: 'FAILED', createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const res = await admin.get('/system/health');
    expect(res.body.messages.failedLastDay).toBe(1);
  });

  test('only people allowed to see system health can read it', async () => {
    expect((await teacher.get('/system/health')).status).toBe(403);
  });
});
