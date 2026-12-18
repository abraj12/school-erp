/** Batch 8: the school can see which outside services are connected, without ever seeing a secret. */
import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, type School } from '../support/school.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

describe('the integrations list', () => {
  test('names each outside service and says whether it is connected', async () => {
    const items = (await s.admin.get('/integrations/status')).body.items as { key: string; state: string; name: string; what: string; howTo: string }[];
    expect(items.map((i) => i.key)).toEqual(['EMAIL', 'TEXT_MESSAGES', 'ONLINE_PAYMENTS', 'FILE_STORAGE', 'VIRUS_CHECK', 'AI_SUMMARIES']);
    for (const i of items) {
      expect(['CONNECTED', 'NOT_CONNECTED']).toContain(i.state);
      expect(i.name.length).toBeGreaterThan(2);
      expect(i.what.length).toBeGreaterThan(10);
    }
  });

  test('email is not connected without a key, and text messages and the AI summaries are never connected yet', async () => {
    const by = Object.fromEntries(((await s.admin.get('/integrations/status')).body.items as { key: string; state: string }[]).map((i) => [i.key, i.state]));
    expect(by.EMAIL).toBe('NOT_CONNECTED');
    expect(by.TEXT_MESSAGES).toBe('NOT_CONNECTED');
    expect(by.AI_SUMMARIES).toBe('NOT_CONNECTED');
  });

  test('never shows a key, a password or an address of the school\'s servers', async () => {
    const text = JSON.stringify((await s.admin.get('/integrations/status')).body);
    for (const secret of [process.env.FIELD_ENCRYPTION_KEY, process.env.S3_SECRET_KEY, process.env.DATABASE_URL, process.env.REDIS_URL]) {
      if (secret) expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/localhost|postgres|redis:\/\//);
  });

  test('is for whoever may see the integrations', async () => {
    expect((await s.meera.get('/integrations/status')).status).toBe(403);
  });
});
