/** Batch 5: files on messages between a parent and a teacher. */
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let files: FilesService;
let s: School;
let parent: Client;
let other: Client;
let meeraEmployee: string;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  t.scanner.available = true;
  parent = await s.parentOf(s.kiran, 'kiran.parent@school.test');
  other = await s.parentOf(s.zoya, 'zoya.parent@school.test');
  meeraEmployee = s.meeraId;
});

async function upload(as: Client, name = 'note.pdf') {
  const intent = await as.post('/files/upload-intents').send({ name, mimeType: 'application/pdf', sizeBytes: PDF.length, classification: 'INTERNAL' });
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(PDF) })).status).toBeLessThan(300);
  expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}
const start = (c: Client, body: object = {}) =>
  c.post('/me/conversations').send({ studentId: s.kiran, employeeId: meeraEmployee, body: 'Doctor\'s note for last week', ...body });

describe('files on messages', () => {
  test('a parent sends a note with a file, and the teacher sees it listed', async () => {
    const fileId = await upload(parent);
    const { id } = ok(await start(parent, { fileIds: [fileId] }));
    const view = ok(await s.meera.get(`/me/conversations/${id}`));
    expect(view.messages[0].files).toEqual([]); // not yet scanned, so not yet offered to the other side
    await files.process(fileId);
    const after = ok(await s.meera.get(`/me/conversations/${id}`));
    expect(after.messages[0].files).toEqual([{ id: fileId, name: 'note.pdf', scan: 'CLEAN' }]);
  });

  test('the sender sees their own file straight away', async () => {
    const fileId = await upload(parent);
    const { id } = ok(await start(parent, { fileIds: [fileId] }));
    expect(ok(await parent.get(`/me/conversations/${id}`)).messages[0].files).toEqual([{ id: fileId, name: 'note.pdf', scan: 'PENDING' }]);
  });

  test('the teacher can attach a file to a reply, and the parent downloads it once it is checked', async () => {
    const { id } = ok(await start(parent));
    const fileId = await upload(s.meera, 'plan.pdf');
    ok(await s.meera.post(`/me/conversations/${id}/messages`).send({ body: 'Here is the plan', fileIds: [fileId] }));
    expect((await parent.get(`/files/${fileId}/download-url`)).body.error.code).toBe('FILE_NOT_READY');
    await files.process(fileId);
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('nobody outside the conversation can download it', async () => {
    const fileId = await upload(parent);
    ok(await start(parent, { fileIds: [fileId] }));
    await files.process(fileId);
    expect((await other.get(`/files/${fileId}/download-url`)).status).toBe(404);
    expect((await s.arun.get(`/files/${fileId}/download-url`)).status).toBe(404);
    expect((await s.meera.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('a reviewer can open it, and a hidden message takes its files out of reach', async () => {
    const fileId = await upload(parent);
    const { id } = ok(await start(parent, { fileIds: [fileId] }));
    await files.process(fileId);
    ok(await s.vp.post(`/conversations/${id}/review`).send({ reason: 'Checking a complaint' }));
    expect((await s.vp.get(`/files/${fileId}/download-url`)).status).toBe(200);
    const messageId = (await t.db.message.findFirstOrThrow({ where: { conversationId: id } })).id;
    ok(await s.vp.post(`/messages/${messageId}/hide`).send({ reason: 'Not suitable' }));
    expect((await s.meera.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test('a file that belongs to somebody else cannot be sent', async () => {
    const theirs = await upload(other);
    expect((await start(parent, { fileIds: [theirs] })).body.error.code).toBe('FILE_NOT_USABLE');
  });

  test('no more than three files go with one message', async () => {
    const ids = [await upload(parent, 'a.pdf'), await upload(parent, 'b.pdf'), await upload(parent, 'c.pdf'), await upload(parent, 'd.pdf')];
    expect((await start(parent, { fileIds: ids })).status).toBe(400);
  });

  test('a message with a file that is refused is not saved at all', async () => {
    const theirs = await upload(other);
    await start(parent, { fileIds: [theirs] });
    expect(await t.db.message.count()).toBe(0);
  });
});
