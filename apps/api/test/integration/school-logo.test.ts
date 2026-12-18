/** Batch 8: the school's logo goes through the same upload and virus check as every other file. */
import sharp from 'sharp';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let files: FilesService;

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  t.scanner.available = true;
});

const profile = { name: 'Algions School', legalName: 'Algions AI Labs Private Limited', board: 'CBSE', phone: '02012345678', email: 'office@school.test', address: { line1: '1 Main Road', city: 'Pune', state: 'Maharashtra', postalCode: '411001' } };
const png = () => sharp({ create: { width: 40, height: 20, channels: 3, background: '#cc2222' } }).png().toBuffer();
async function upload(as: Client, bytes: Buffer, name: string, mimeType: string) {
  const intent = await as.post('/files/upload-intents').send({ name, mimeType, sizeBytes: bytes.length, classification: 'INTERNAL' });
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(bytes) })).status).toBeLessThan(300);
  ok(await as.post(`/files/${intent.body.id}/complete`));
  return intent.body.id as string;
}
const image = (c: Client) => c.get('/school-profile/logo/image').buffer(true).parse((r, cb) => { const x: Buffer[] = []; r.on('data', (d: Buffer) => x.push(d)); r.on('end', () => cb(null, Buffer.concat(x))); });

describe('the logo', () => {
  test('needs the school profile to exist first', async () => {
    const id = await upload(s.admin, await png(), 'logo.png', 'image/png');
    expect((await s.admin.put('/school-profile/logo').send({ fileId: id })).body.error.code).toBe('PROFILE_FIRST');
  });

  test('shows only once it has passed its virus check, whole and not cropped', async () => {
    ok(await s.admin.put('/school-profile').send(profile));
    const id = await upload(s.admin, await png(), 'logo.png', 'image/png');
    ok(await s.admin.put('/school-profile/logo').send({ fileId: id }));
    expect((await s.admin.get('/school-profile/logo')).body).toEqual({ fileId: null, pending: 'PENDING' });
    await files.process(id);
    expect((await s.admin.get('/school-profile/logo')).body).toEqual({ fileId: id, pending: null });
    const res = await image(s.meera);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/jpeg');
    const meta = await sharp(res.body as Buffer).metadata();
    expect([meta.width, meta.height]).toEqual([400, 400]);
  });

  test('has to be a picture', async () => {
    ok(await s.admin.put('/school-profile').send(profile));
    const pdf = await upload(s.admin, Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'), 'x.pdf', 'application/pdf');
    expect((await s.admin.put('/school-profile/logo').send({ fileId: pdf })).body.error.code).toBe('NOT_A_PHOTO');
  });

  test('only the people who manage the school can change it, and it can be removed', async () => {
    ok(await s.admin.put('/school-profile').send(profile));
    const id = await upload(s.admin, await png(), 'logo.png', 'image/png');
    expect((await s.meera.put('/school-profile/logo').send({ fileId: id })).status).toBe(403);
    ok(await s.admin.put('/school-profile/logo').send({ fileId: id }));
    await files.process(id);
    ok(await s.admin.delete('/school-profile/logo'));
    expect((await s.admin.get('/school-profile/logo')).body).toEqual({ fileId: null, pending: null });
    expect((await image(s.admin)).status).toBe(404);
    expect(await t.db.auditEvent.count({ where: { action: 'school_logo.set' } })).toBe(1);
  });
});
