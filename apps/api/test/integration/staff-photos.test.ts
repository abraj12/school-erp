/** Batch 6: staff photos, shown on staff ID cards. */
import sharp from 'sharp';
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let hr: Client;
let files: FilesService;
let png: Buffer;

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
  png = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#cc3333' } }).png().toBuffer();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  t.scanner.available = true;
  await t.createUser('hr@school.test', ['HR_MANAGER']);
  hr = await signIn(t, 'hr@school.test');
});

async function upload(as: Client, bytes: Buffer = png, mimeType = 'image/png') {
  const intent = await as.post('/files/upload-intents').send({ name: 'photo', mimeType, sizeBytes: bytes.length, classification: 'CONFIDENTIAL' });
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(bytes) })).status).toBeLessThan(300);
  expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}
const set = (fileId: string, c: Client = hr, employeeId = s.meeraId) => c.put(`/employees/${employeeId}/photo`).send({ fileId });
const bytesOf = (c: Client, path: string) =>
  c.get(path).buffer(true).parse((res, done) => {
    const chunks: Buffer[] = [];
    res.on('data', (d: Buffer) => chunks.push(d));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });

describe('a staff photo', () => {
  test('a person starts with none', async () => {
    expect((await hr.get(`/employees/${s.meeraId}/photo`)).body).toEqual({ fileId: null, pending: null });
  });

  test('it is shown only once it has passed the virus check', async () => {
    const id = await upload(hr);
    ok(await set(id));
    expect((await hr.get(`/employees/${s.meeraId}/photo`)).body).toEqual({ fileId: null, pending: 'PENDING' });
    await files.process(id);
    expect((await hr.get(`/employees/${s.meeraId}/photo`)).body).toEqual({ fileId: id, pending: null });
    const img = await bytesOf(hr, `/employees/${s.meeraId}/photo/image`);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
  });

  test('something that is not a picture is refused', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    const id = await upload(hr, pdf, 'application/pdf');
    expect((await set(id)).body.error.code).toBe('NOT_A_PHOTO');
  });

  test('a teacher can neither set nor see staff photos', async () => {
    const id = await upload(hr);
    expect((await set(id, s.meera, s.arunId)).status).toBe(403);
    expect((await s.meera.get(`/employees/${s.arunId}/photo`)).status).toBe(403);
  });

  test('it can be removed', async () => {
    const id = await upload(hr);
    ok(await set(id));
    await files.process(id);
    ok(await hr.delete(`/employees/${s.meeraId}/photo`));
    expect((await hr.get(`/employees/${s.meeraId}/photo`)).body.fileId).toBeNull();
  });

  test('the staff card carries the photo once there is one', async () => {
    ok(await s.admin.post('/id-cards/issue').send({ kind: 'STAFF', validUntil: day(200) }));
    const images = async () => ((await bytesOf(s.admin, '/id-cards/print.pdf?kind=STAFF')).body as Buffer).toString('latin1').split('/Subtype /Image').length - 1;
    const before = await images();
    const id = await upload(hr);
    ok(await set(id));
    await files.process(id);
    expect(await images()).toBe(before + 1);
  });
});
