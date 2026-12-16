import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';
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
  t.mail.sent.length = 0;
});

const phone = { label: 'Latha’s phone', platform: 'android', pushToken: 'test-push-token-aaaaaaaa' };
const register = (c: Client = parent, over: object = {}) => c.post('/devices').send({ ...phone, ...over });

async function notifyKiranParent() {
  const link = await t.db.studentGuardian.findFirstOrThrow({ where: { studentId: s.kiran, portalAccess: true }, include: { guardian: true } });
  await t.app.get(NotificationsService).notify({
    eventKey: 'test.event', personId: link.guardian.personId, dedupeKey: 'test:1', studentId: s.kiran, channels: [],
    title: 'School fees for Kiran are overdue', body: '₹4,500 for Kiran is overdue.',
  });
  return t.db.notificationDelivery.findMany({ where: { channel: 'PUSH' } });
}
const send = (id: string) => t.app.get(NotificationsService).send(id);
const pushes = () => t.mail.sent.filter((m) => (m.channel as string) === 'PUSH');

describe('push notifications', () => {
  test('nothing is queued for someone with no phone registered', async () => {
    expect(await notifyKiranParent()).toEqual([]);
  });

  test('a registered phone is sent the notification', async () => {
    expect((await register()).status).toBe(201);
    const [d] = await notifyKiranParent();
    await send(d!.id);
    expect(pushes().map((m) => m.to)).toEqual(['test-push-token-aaaaaaaa']);
    expect((await t.db.notificationDelivery.findUniqueOrThrow({ where: { id: d!.id } })).status).toBe('SENT');
  });

  test('what appears on a locked screen names no child and no amount', async () => {
    ok(await register());
    const [d] = await notifyKiranParent();
    await send(d!.id);
    const shown = JSON.stringify([pushes()[0]!.subject, pushes()[0]!.text]);
    expect(shown).not.toMatch(/Kiran|4,500|fees|overdue/);
  });

  test('a phone removed before the message goes out gets nothing', async () => {
    const { id } = ok(await register());
    const [d] = await notifyKiranParent();
    expect((await parent.delete(`/devices/${id}`)).status).toBe(204);
    await send(d!.id);
    expect(pushes()).toEqual([]);
    expect((await t.db.notificationDelivery.findUniqueOrThrow({ where: { id: d!.id } }))).toMatchObject({ status: 'SUPPRESSED', error: 'NO_DESTINATION' });
  });

  test('a phone that changes hands stops receiving the previous person\'s notifications', async () => {
    ok(await register());
    ok(await register(s.meera, { label: 'Meera’s phone' }));
    expect(await notifyKiranParent()).toEqual([]);
  });

  test('registering the same phone twice does not send twice', async () => {
    ok(await register());
    ok(await register());
    const [d] = await notifyKiranParent();
    await send(d!.id);
    expect(pushes()).toHaveLength(1);
  });

  test('nobody can remove somebody else\'s phone', async () => {
    const { id } = ok(await register());
    expect((await s.meera.delete(`/devices/${id}`)).status).toBe(404);
  });

  test('registering needs a signed-in person', async () => {
    expect((await t.http().post('/api/v1/devices').send(phone)).status).toBeGreaterThanOrEqual(401);
    expect(await t.db.device.count()).toBe(0);
  });
});

describe('minimum app version', () => {
  test('an app can ask before anyone has signed in', async () => {
    const res = await t.http().get('/api/v1/mobile/min-version');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ minimumVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
  });
});
