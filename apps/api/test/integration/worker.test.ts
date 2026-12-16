import { startWorker } from '../../src/worker.setup.js';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import { AbsenceAlerts } from '../../src/modules/notifications/absence-alerts.js';
import { bootstrapAdmin } from '../../src/modules/iam/application/bootstrap.js';
import { startApp, signIn, ORIGIN, PASSWORD, type Ctx } from '../support/app.js';

let t: Ctx;
beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(() => t.reset());

test('an uploaded file is scanned by the worker without anyone calling the service', async () => {
  await t.createUser('teacher@school.test', ['TEACHER']);
  const c = await signIn(t, 'teacher@school.test');
  const bytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const intent = await c.post('/files/upload-intents')
    .send({ name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, classification: 'INTERNAL' });
  await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(bytes) });
  expect((await c.post(`/files/${intent.body.id}/complete`)).status).toBe(202);

  const worker = await startWorker(
    { db: t.db, redisUrl: process.env.REDIS_URL!, files: t.app.get(FilesService), notifications: t.app.get(NotificationsService), alerts: t.app.get(AbsenceAlerts) },
    { pollMs: 100 },
  );
  try {
    let status = 'PENDING';
    for (let i = 0; i < 100 && status === 'PENDING'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await t.db.file.findUniqueOrThrow({ where: { id: intent.body.id } })).scanStatus;
    }
    expect(status).toBe('CLEAN');
  } finally {
    await worker.close();
  }
}, 60_000);

describe('first administrator', () => {
  test('gets a single-use invite link and, once accepted, holds SCHOOL_ADMIN', async () => {
    const link = await bootstrapAdmin(t.db, { email: 'owner@school.test', firstName: 'Owner', origin: ORIGIN });
    const token = /#token=([\w-]+)/.exec(link)![1]!;
    const res = await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
    expect(res.status).toBe(204);
    const c = await signIn(t, 'owner@school.test');
    expect((await c.get('/me')).body).toMatchObject({ roles: ['SCHOOL_ADMIN'], mfaSetupRequired: true });
  });

  test('refuses to run once an administrator exists', async () => {
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    await expect(bootstrapAdmin(t.db, { email: 'x@school.test', firstName: 'X', origin: ORIGIN })).rejects.toThrow(/already/);
  });
});
