/** Batch 4a of the remaining work: files on homework, study material and announcements; editing an event. */
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let files: FilesService;
let s: School;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  t.scanner.available = true;
});

async function upload(as: Client, name = 'sheet.pdf') {
  const intent = await as.post('/files/upload-intents').send({ name, mimeType: 'application/pdf', sizeBytes: PDF.length, classification: 'INTERNAL' });
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(PDF) })).status).toBeLessThan(300);
  expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}

describe('files on homework', () => {
  const make = async () =>
    ok(await s.meera.post('/homework').send({ sectionId: s.a, subjectId: s.math, title: 'Fractions', instructions: 'Do the sheet', dueAt: inMinutes(120), online: true })).id as string;

  test('the teacher attaches a worksheet and sees it listed', async () => {
    const id = await make();
    const fileId = await upload(s.meera);
    expect((await s.meera.post(`/homework/${id}/files`).send({ fileId })).status).toBe(201);
    expect((await s.meera.get(`/homework/${id}/files`)).body.items).toEqual([{ id: fileId, name: 'sheet.pdf', scan: 'PENDING' }]);
  });

  test('another teacher cannot attach to it or list it', async () => {
    const id = await make();
    const fileId = await upload(s.arun);
    expect((await s.arun.post(`/homework/${id}/files`).send({ fileId })).status).toBe(404);
    expect((await s.arun.get(`/homework/${id}/files`)).status).toBe(404);
  });

  test("a teacher cannot attach somebody else's upload", async () => {
    const id = await make();
    const theirs = await upload(s.arun);
    expect((await s.meera.post(`/homework/${id}/files`).send({ fileId: theirs })).body.error.code).toBe('FILE_NOT_USABLE');
  });

  test('a parent sees only worksheets that have passed the virus check, and only once published', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const id = await make();
    const fileId = await upload(s.meera);
    ok(await s.meera.post(`/homework/${id}/files`).send({ fileId }));
    ok(await s.meera.post(`/homework/${id}/publish`));
    expect((await parent.get(`/me/homework?student=${s.kiran}`)).body.items[0].files).toEqual([]);
    expect((await parent.get(`/files/${fileId}/download-url`)).body.error.code).toBe('FILE_NOT_READY');
    await files.process(fileId);
    expect((await parent.get(`/me/homework?student=${s.kiran}`)).body.items[0].files).toEqual([{ id: fileId, name: 'sheet.pdf', scan: 'CLEAN' }]);
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('a teacher of another section cannot download it, though teachers hold homework.read for their own classes', async () => {
    const id = await make();
    const fileId = await upload(s.meera);
    ok(await s.meera.post(`/homework/${id}/files`).send({ fileId }));
    ok(await s.meera.post(`/homework/${id}/publish`));
    await files.process(fileId);
    expect((await s.arun.get(`/files/${fileId}/download-url`)).status).toBe(404);
    expect((await s.meera.get(`/files/${fileId}/download-url`)).status).toBe(200);
    expect((await s.vp.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('a draft worksheet is not open to parents', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const id = await make();
    const fileId = await upload(s.meera);
    ok(await s.meera.post(`/homework/${id}/files`).send({ fileId }));
    await files.process(fileId);
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test("a parent of a child in another section cannot open it", async () => {
    const other = await s.parentOf(s.zoya, 'zara@example.test');
    const id = await make();
    const fileId = await upload(s.meera);
    ok(await s.meera.post(`/homework/${id}/files`).send({ fileId }));
    ok(await s.meera.post(`/homework/${id}/publish`));
    await files.process(fileId);
    expect((await other.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });
});

describe('study material as a file', () => {
  const body = (over: object = {}) => ({ classId: s.classId, sectionId: s.a, subjectId: s.math, kind: 'FILE', title: 'Chapter notes', ...over });

  test('a file material needs no link', async () => {
    expect((await s.meera.post('/study-materials').send(body())).status).toBe(201);
  });

  test('a link material still needs a link', async () => {
    expect((await s.meera.post('/study-materials').send(body({ kind: 'LINK' }))).status).toBe(400);
  });

  test('parents get the file once the material is published and the file is clean', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const id = ok(await s.meera.post('/study-materials').send(body())).id as string;
    const fileId = await upload(s.meera, 'notes.pdf');
    expect((await s.meera.post(`/study-materials/${id}/files`).send({ fileId })).status).toBe(201);
    ok(await s.meera.post(`/study-materials/${id}/publish`).send({ published: true }));
    await files.process(fileId);
    expect((await parent.get(`/me/study-materials?student=${s.kiran}`)).body.items[0]).toEqual(expect.objectContaining({ title: 'Chapter notes', kind: 'FILE', files: [{ id: fileId, name: 'notes.pdf', scan: 'CLEAN' }] }));
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('not while it is unpublished, and not by another teacher', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const id = ok(await s.meera.post('/study-materials').send(body())).id as string;
    const fileId = await upload(s.meera);
    ok(await s.meera.post(`/study-materials/${id}/files`).send({ fileId }));
    await files.process(fileId);
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(404);
    const theirs = await upload(s.arun);
    expect((await s.arun.post(`/study-materials/${id}/files`).send({ fileId: theirs })).status).toBe(404);
  });
});

describe('files on an announcement', () => {
  const draft = async () => ok(await s.vp.post('/announcements').send({ title: 'Annual day', body: 'Details attached', audience: { guardians: { all: true } } })).id as string;

  test('the office attaches a circular to a draft and lists it', async () => {
    const id = await draft();
    const fileId = await upload(s.vp, 'circular.pdf');
    expect((await s.vp.post(`/announcements/${id}/files`).send({ fileId })).status).toBe(201);
    expect((await s.vp.get(`/announcements/${id}/files`)).body.items).toEqual([{ id: fileId, name: 'circular.pdf', scan: 'PENDING' }]);
  });

  test('a teacher cannot attach or list', async () => {
    const id = await draft();
    const fileId = await upload(s.meera);
    expect((await s.meera.post(`/announcements/${id}/files`).send({ fileId })).status).toBe(403);
  });

  test('a parent in the audience can open it after it is published, not before', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const id = await draft();
    const fileId = await upload(s.vp);
    ok(await s.vp.post(`/announcements/${id}/files`).send({ fileId }));
    await files.process(fileId);
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(404);
    ok(await s.vp.post(`/announcements/${id}/publish`));
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('a parent outside the audience cannot open it', async () => {
    const outside = await s.parentOf(s.zoya, 'zara@example.test');
    const id = ok(await s.vp.post('/announcements').send({ title: 'Staff only', body: 'x', audience: { staff: true } })).id as string;
    const fileId = await upload(s.vp);
    ok(await s.vp.post(`/announcements/${id}/files`).send({ fileId }));
    await files.process(fileId);
    ok(await s.vp.post(`/announcements/${id}/publish`));
    expect((await outside.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test('a retracted announcement closes its files to parents', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const id = await draft();
    const fileId = await upload(s.vp);
    ok(await s.vp.post(`/announcements/${id}/files`).send({ fileId }));
    await files.process(fileId);
    ok(await s.vp.post(`/announcements/${id}/publish`));
    ok(await s.vp.post(`/announcements/${id}/retract`));
    expect((await parent.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });
});

describe('editing an event', () => {
  const create = async () =>
    ok(await s.vp.post('/events').send({ academicYearId: s.yearId, title: 'Sports day', startsAt: inMinutes(1000), endsAt: inMinutes(1100), audience: { staff: true } })).id as string;
  const edit = (id: string, over: object = {}) =>
    s.vp.patch(`/events/${id}`).send({ title: 'Sports day', startsAt: inMinutes(1000), endsAt: inMinutes(1100), audience: { staff: true }, ...over });

  test('a draft can be renamed, moved and addressed to chosen classes', async () => {
    const id = await create();
    const res = await edit(id, { title: 'Annual sports day', audience: { guardians: { classIds: [s.classId] } } });
    expect(res.status).toBe(200);
    const row = (await s.vp.get(`/events?academicYearId=${s.yearId}`)).body.items.find((e: { id: string }) => e.id === id);
    expect(row).toEqual(expect.objectContaining({ title: 'Annual sports day', audience: { guardians: { classIds: [s.classId] } } }));
  });

  test('a published event can be changed too, and parents then see the new class list', async () => {
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    const id = await create();
    ok(await s.vp.post(`/events/${id}/publish`));
    const from = new Date(Date.now()).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    expect((await parent.get(`/me/calendar?from=${from}&to=${to}`)).body.items).toEqual([]);
    ok(await edit(id, { audience: { guardians: { all: true } } }));
    expect((await parent.get(`/me/calendar?from=${from}&to=${to}`)).body.items.map((i: { title: string }) => i.title)).toEqual(['Sports day']);
  });

  test('a cancelled event cannot be edited', async () => {
    const id = await create();
    ok(await s.vp.post(`/events/${id}/publish`));
    ok(await s.vp.post(`/events/${id}/cancel`));
    expect((await edit(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('it cannot end before it starts', async () => {
    const id = await create();
    expect((await edit(id, { startsAt: inMinutes(500), endsAt: inMinutes(400) })).status).toBe(400);
  });

  test('a teacher cannot edit', async () => {
    const id = await create();
    expect((await s.meera.patch(`/events/${id}`).send({ title: 'X', startsAt: inMinutes(1), endsAt: inMinutes(2), audience: { staff: true } })).status).toBe(403);
  });

  test('an unknown event is not found', async () => {
    expect((await edit('019e0000-0000-7000-8000-000000000000')).status).toBe(404);
  });
});
