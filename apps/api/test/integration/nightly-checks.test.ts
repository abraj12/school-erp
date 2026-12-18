/** Batch 8: the audit log is checked every night, and uploads nobody attached are cleared away. */
import pg from 'pg';
import { NightlyChecks } from '../../src/modules/platform/nightly-checks.js';
import { CONFIG } from '../../src/common/tokens.js';
import { ObjectStore } from '../../src/modules/files/infra/object-store.js';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let checks: NightlyChecks;
let store: ObjectStore;
let owner: pg.Client;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

beforeAll(async () => {
  t = await startApp();
  checks = t.app.get(NightlyChecks);
  store = new ObjectStore(t.app.get(CONFIG));
  owner = new pg.Client({ connectionString: process.env.TEST_OWNER_DATABASE_URL });
  await owner.connect();
}, 120_000);
afterAll(async () => {
  await owner?.end();
  await t?.close();
});
beforeEach(async () => {
  s = await buildSchool(t);
});

const titles = async (c: Client) => ((await c.get('/me/notifications')).body.items as { title: string }[]).map((n) => n.title);

describe('the audit log check', () => {
  test('says nothing when the chain is whole', async () => {
    expect(await checks.auditChain()).toBeNull();
    expect(await titles(s.principal)).not.toContain('The audit log has been altered');
  });

  test('tells the Principal, once, when a record has been changed', async () => {
    const first = await t.db.auditEvent.findFirstOrThrow({ orderBy: { seq: 'asc' } });
    await owner.query("UPDATE audit_events SET action = 'rewritten' WHERE seq = $1", [first.seq.toString()]);
    expect(await checks.auditChain()).toBe(first.seq.toString());
    expect(await checks.auditChain()).toBe(first.seq.toString());
    const alerts = (await titles(s.principal)).filter((x) => x === 'The audit log has been altered');
    expect(alerts).toHaveLength(1);
    await owner.query("UPDATE audit_events SET action = $2 WHERE seq = $1", [first.seq.toString(), first.action]);
  });
});

describe('uploads nobody attached', () => {
  async function upload() {
    const intent = await s.admin.post('/files/upload-intents').send({ name: 'x.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, classification: 'INTERNAL' });
    expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(PDF) })).status).toBeLessThan(300);
    ok(await s.admin.post(`/files/${intent.body.id}/complete`));
    return intent.body.id as string;
  }
  const age = (id: string, days: number) => t.db.file.update({ where: { id }, data: { createdAt: new Date(Date.now() - days * 86_400_000) } });

  test('are cleared after two days: the stored bytes go and the record says so', async () => {
    const id = await upload();
    await age(id, 3);
    const f = await t.db.file.findUniqueOrThrow({ where: { id } });
    expect(await checks.clearUnattached()).toBe(1);
    expect(await store.size(f.bucket, f.objectKey)).toBeNull();
    expect((await t.db.file.findUniqueOrThrow({ where: { id } })).ownerType).toBe('abandoned');
    expect(await checks.clearUnattached()).toBe(0);
  });

  test('a recent upload is left alone', async () => {
    const id = await upload();
    expect(await checks.clearUnattached()).toBe(0);
    expect((await t.db.file.findUniqueOrThrow({ where: { id } })).ownerType).toBeNull();
  });

  test('a file that belongs to something is left alone, however old', async () => {
    const id = await upload();
    await t.db.file.update({ where: { id }, data: { ownerType: 'homework', ownerId: s.kiran, linkedAt: new Date() } });
    await age(id, 30);
    expect(await checks.clearUnattached()).toBe(0);
  });

  test('so is one used as a photo or document without being linked', async () => {
    const id = await upload();
    await age(id, 30);
    const person = await t.db.person.findFirstOrThrow();
    await t.db.person.update({ where: { id: person.id }, data: { photoFileId: id } });
    expect(await checks.clearUnattached()).toBe(0);
  });
});
