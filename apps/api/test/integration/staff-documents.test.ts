/** Batch 6: staff see their own documents, and are reminded before one runs out. */
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { StaffDocumentReminders } from '../../src/modules/operations/staff-document-reminders.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let hr: Client;
let files: FilesService;
let reminders: StaffDocumentReminders;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
  reminders = t.app.get(StaffDocumentReminders);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  t.scanner.available = true;
  await t.createUser('hr@school.test', ['HR_MANAGER']);
  hr = await signIn(t, 'hr@school.test');
});

const add = (employeeId: string, over: object = {}) => hr.post(`/employees/${employeeId}/documents`).send({ kind: 'Police verification', ...over });
async function upload(as: Client) {
  const intent = await as.post('/files/upload-intents').send({ name: 'pv.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, classification: 'INTERNAL' });
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(PDF) })).status).toBeLessThan(300);
  expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}
const titles = async (c: Client) => ((await c.get('/me/notifications')).body.items as { title: string }[]).map((n) => n.title);

describe('a person\'s own documents', () => {
  test('they see their own, with the state each is in, and nobody else\'s', async () => {
    ok(await add(s.meeraId, { expiresOn: day(200), reference: 'PV-1' }));
    ok(await add(s.arunId));
    const mine = (await s.meera.get('/me/documents')).body.items as { kind: string; reference: string; status: string }[];
    expect(mine).toEqual([expect.objectContaining({ kind: 'Police verification', reference: 'PV-1', status: 'PENDING' })]);
  });

  test('they can download their own file once it has been checked, and nobody else can', async () => {
    const fileId = await upload(hr);
    ok(await add(s.meeraId, { fileId }));
    await files.process(fileId);
    expect((await s.meera.get(`/files/${fileId}/download-url`)).status).toBe(200);
    expect((await s.arun.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test('somebody who is not on the staff list has none', async () => {
    expect((await s.admin.get('/me/documents')).status).toBe(404);
  });
});

describe('expiry reminders', () => {
  test('a document running out within a month is flagged to its owner, once', async () => {
    ok(await add(s.meeraId, { expiresOn: day(20) }));
    expect(await reminders.run()).toBe(1);
    expect(await titles(s.meera)).toContain('A document of yours runs out soon');
    expect(await reminders.run()).toBe(0);
  });

  test('a second reminder comes in the last week, and another once it has run out', async () => {
    const { id } = ok(await add(s.meeraId, { expiresOn: day(20) }));
    await reminders.run();
    await t.db.staffDocument.update({ where: { id }, data: { expiresOn: new Date(day(5)) } });
    expect(await reminders.run()).toBe(1);
    await t.db.staffDocument.update({ where: { id }, data: { expiresOn: new Date(day(-1)) } });
    expect(await reminders.run()).toBe(1);
    expect(await t.db.notification.count({ where: { eventKey: 'staff_document.expiring' } })).toBe(3);
  });

  test('documents far from expiring, rejected, or without a date are left alone', async () => {
    ok(await add(s.meeraId, { expiresOn: day(90) }));
    const rejected = ok(await add(s.meeraId, { kind: 'Passport', expiresOn: day(10) }));
    ok(await hr.post(`/staff-documents/${rejected.id}/decision`).send({ verified: false }));
    ok(await add(s.meeraId, { kind: 'Degree' }));
    expect(await reminders.run()).toBe(0);
  });

  test('somebody who has left is not reminded', async () => {
    ok(await add(s.arunId, { expiresOn: day(10) }));
    await t.db.employee.update({ where: { id: s.arunId }, data: { status: 'EXITED', exitedOn: new Date(day(-1)) } });
    expect(await reminders.run()).toBe(0);
  });
});
