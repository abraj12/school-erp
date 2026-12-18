import sharp from 'sharp';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let files: FilesService;
let c: Client;
beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  t.scanner.available = true;
  await t.createUser('teacher@school.test', ['TEACHER']);
  c = await signIn(t, 'teacher@school.test');
});

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

async function upload(bytes: Buffer, mimeType = 'application/pdf', classification = 'INTERNAL') {
  const intent = await c.post('/files/upload-intents')
    .send({ name: 'file.bin', mimeType, sizeBytes: bytes.length, classification });
  expect(intent.status).toBe(201);
  const put = await fetch(intent.body.uploadUrl, {
    method: 'PUT',
    headers: intent.body.headers,
    body: new Uint8Array(bytes),
  });
  expect(put.status).toBeLessThan(300);
  expect((await c.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}

test('a clean upload becomes downloadable only after it has been scanned', async () => {
  const id = await upload(PDF);
  const early = await c.get(`/files/${id}/download-url`);
  expect(early.status).toBe(422);
  expect(early.body.error.code).toBe('FILE_NOT_READY');

  await files.process(id);
  const res = await c.get(`/files/${id}/download-url`);
  expect(res.status).toBe(200);
  const got = await fetch(res.body.url);
  expect(got.status).toBe(200);
  expect(Buffer.from(await got.arrayBuffer())).toEqual(PDF);
  expect(got.headers.get('content-disposition')).toMatch(/^attachment/);
});

test('completing an upload queues the scan in the same transaction', async () => {
  const id = await upload(PDF);
  const events = await t.db.outboxEvent.findMany({ where: { type: 'file.uploaded' } });
  expect(events.map((e) => e.aggregateId)).toEqual([id]);
});

test('completing before anything was uploaded is refused', async () => {
  const intent = await c.post('/files/upload-intents')
    .send({ name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, classification: 'INTERNAL' });
  const res = await c.post(`/files/${intent.body.id}/complete`);
  expect(res.status).toBe(422);
  expect(res.body.error.code).toBe('UPLOAD_MISSING');
});

test('an infected file is marked, removed from storage and never served', async () => {
  const id = await upload(Buffer.concat([PDF, Buffer.from(EICAR)]));
  await files.process(id);
  const row = await t.db.file.findUniqueOrThrow({ where: { id } });
  expect(row.scanStatus).toBe('INFECTED');
  expect((await c.get(`/files/${id}/download-url`)).status).toBe(422);
  expect(await t.db.auditEvent.count({ where: { action: 'file.infected', entityId: id } })).toBe(1);
});

test('content that is not what it claims to be is rejected', async () => {
  const id = await upload(Buffer.from('<html><script>alert(1)</script></html>'), 'image/png');
  await files.process(id);
  expect((await t.db.file.findUniqueOrThrow({ where: { id } })).scanStatus).toBe('ERROR');
});

test('if the scanner is down the file stays unavailable and the job fails for retry', async () => {
  const id = await upload(PDF);
  t.scanner.available = false;
  await expect(files.process(id)).rejects.toThrow();
  expect((await t.db.file.findUniqueOrThrow({ where: { id } })).scanStatus).toBe('PENDING');
});

test('photos lose their EXIF metadata, including location', async () => {
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } })
    .jpeg()
    .withExif({ IFD0: { ImageDescription: 'home address' } })
    .toBuffer();
  expect((await sharp(jpeg).metadata()).exif).toBeDefined();
  const id = await upload(jpeg, 'image/jpeg');
  await files.process(id);
  const res = await c.get(`/files/${id}/download-url`);
  const clean = Buffer.from(await (await fetch(res.body.url)).arrayBuffer());
  expect((await sharp(clean).metadata()).exif).toBeUndefined();
  expect(clean.toString('latin1')).not.toContain('home address');
});

test.each([
  [{ name: 'x.exe', mimeType: 'application/x-msdownload', sizeBytes: 10 }, 'FILE_TYPE_NOT_ALLOWED'],
  [{ name: 'x.svg', mimeType: 'image/svg+xml', sizeBytes: 10 }, 'FILE_TYPE_NOT_ALLOWED'],
  [{ name: 'big.pdf', mimeType: 'application/pdf', sizeBytes: 500 * 1024 * 1024 }, 'FILE_TOO_LARGE'],
])('refuses an intent for %o', async (body, code) => {
  const res = await c.post('/files/upload-intents').send({ ...body, classification: 'INTERNAL' });
  expect(res.status).toBe(422);
  expect(res.body.error.code).toBe(code);
});

test('a client cannot declare its own upload PUBLIC', async () => {
  const res = await c.post('/files/upload-intents')
    .send({ name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, classification: 'PUBLIC' });
  expect(res.status).toBe(400);
});

test('another user cannot see, complete or download someone else’s unlinked file', async () => {
  const id = await upload(PDF);
  await files.process(id);
  await t.createUser('other@school.test', ['TEACHER']);
  const other = await signIn(t, 'other@school.test');
  expect((await other.get(`/files/${id}/download-url`)).status).toBe(404);
  expect((await other.post(`/files/${id}/complete`)).status).toBe(404);
});

test('a linked file is served only if the owning module allows it', async () => {
  const id = await upload(PDF);
  await files.process(id);
  await t.db.file.update({ where: { id }, data: { ownerType: 'unregistered', ownerId: id, linkedAt: new Date() } });
  // No resolver is registered for this owner type: deny, even to the uploader.
  expect((await c.get(`/files/${id}/download-url`)).status).toBe(404);
});

test.each([
  ['CONFIDENTIAL', 1],
  ['RESTRICTED', 1],
  ['INTERNAL', 0],
])('downloading a %s file writes %i access log row(s)', async (classification, rows) => {
  const id = await upload(PDF, 'application/pdf', classification);
  await files.process(id);
  expect((await c.get(`/files/${id}/download-url`)).status).toBe(200);
  expect(await t.db.fileAccessLog.count({ where: { fileId: id } })).toBe(rows);
});

test('uploads need the files.upload permission', async () => {
  await t.createUser('student@home.test', ['STUDENT']);
  const parent = await signIn(t, 'student@home.test');
  const res = await parent.post('/files/upload-intents')
    .send({ name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, classification: 'INTERNAL' });
  expect(res.status).toBe(403);
});
