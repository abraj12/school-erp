import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let files: FilesService;
let admin: Client, officer: Client, principal: Client, teacher: Client, hr: Client;
let kiran: string, zoya: string;
beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  t.scanner.available = true;
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  const as = async (name: string, role: string) => {
    await t.createUser(`${name}@school.test`, [role]);
    return signIn(t, `${name}@school.test`);
  };
  admin = await as('admin', 'SCHOOL_ADMIN');
  officer = await as('officer', 'ADMISSION_OFFICER');
  principal = await as('principal', 'PRINCIPAL');
  teacher = await as('teacher', 'TEACHER');
  hr = await as('hr', 'HR_MANAGER');
  kiran = (await admin.post('/students').send({ firstName: 'Kiran', admittedOn: '2027-04-05' })).body.id;
  zoya = (await admin.post('/students').send({ firstName: 'Zoya', admittedOn: '2027-04-05' })).body.id;
}, 60_000);

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');

async function upload(as: Client, bytes: Buffer = PDF, classification = 'CONFIDENTIAL') {
  const intent = await as.post('/files/upload-intents').send({ name: 'scan.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, classification });
  expect(intent.status).toBe(201);
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(bytes) })).status).toBeLessThan(300);
  expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}

describe('student documents', () => {
  const attach = (fileId: string, as: Client = officer, student = kiran) =>
    as.post(`/students/${student}/documents`).send({ kind: 'BIRTH_CERTIFICATE', fileId });
  const list = async () => (await officer.get(`/students/${kiran}/documents`)).body.items;
  let fileId: string;
  let id: string;
  beforeEach(async () => {
    fileId = await upload(officer);
    const res = await attach(fileId);
    expect(res.status).toBe(201);
    id = res.body.id;
  });
  const decide = (verified: boolean, as: Client = officer, student = kiran) =>
    as.post(`/students/${student}/documents/${id}/decision`).send({ verified });

  test('an attached document is listed, waiting for its virus scan', async () => {
    expect(await list()).toEqual([expect.objectContaining({ id, kind: 'BIRTH_CERTIFICATE', status: 'PENDING', file: { id: fileId, name: 'scan.pdf', scan: 'PENDING' } })]);
  });

  test('it cannot be downloaded or verified before the scan has passed', async () => {
    expect((await officer.get(`/files/${fileId}/download-url`)).status).toBe(422);
    const res = await decide(true);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('FILE_NOT_READY');
  });

  test('once scanned it can be downloaded and verified', async () => {
    await files.process(fileId);
    expect((await officer.get(`/files/${fileId}/download-url`)).status).toBe(200);
    expect((await decide(true)).status).toBe(200);
    expect(await list()).toEqual([expect.objectContaining({ status: 'VERIFIED' })]);
  });

  test('it can be rejected at any time', async () => {
    expect((await decide(false)).status).toBe(200);
    expect(await list()).toEqual([expect.objectContaining({ status: 'REJECTED' })]);
  });

  test('an infected file is reported as such and can never be verified', async () => {
    const bad = await upload(officer, Buffer.concat([PDF, EICAR]));
    id = (await attach(bad)).body.id;
    await files.process(bad);
    expect(await list()).toEqual(expect.arrayContaining([expect.objectContaining({ id, file: expect.objectContaining({ scan: 'INFECTED' }) })]));
    expect((await decide(true)).status).toBe(422);
  });

  test('the Principal can read and download but not add or verify', async () => {
    await files.process(fileId);
    expect((await principal.get(`/students/${kiran}/documents`)).status).toBe(200);
    expect((await principal.get(`/files/${fileId}/download-url`)).status).toBe(200);
    expect((await attach(await upload(principal), principal)).status).toBe(403);
    expect((await decide(true, principal)).status).toBe(403);
  });

  test('a teacher can neither see the list nor download the file', async () => {
    await files.process(fileId);
    expect((await teacher.get(`/students/${kiran}/documents`)).status).toBe(403);
    expect((await teacher.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test('HR cannot download a student document', async () => {
    await files.process(fileId);
    expect((await hr.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test("somebody else's upload cannot be attached", async () => {
    const res = await attach(await upload(teacher));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('FILE_NOT_USABLE');
  });

  test('a file cannot be attached twice, and the failed attempt leaves no record behind', async () => {
    expect((await attach(fileId, officer, zoya)).status).toBe(422);
    expect((await officer.get(`/students/${zoya}/documents`)).body.items).toEqual([]);
  });

  test('a document cannot be decided through another student', async () => {
    expect((await decide(false, officer, zoya)).status).toBe(404);
  });

  test('a student who does not exist is a 404', async () => {
    expect((await attach(await upload(officer), officer, '00000000-0000-7000-8000-000000000000')).status).toBe(404);
  });

  test('downloads are logged even if the uploader called the file INTERNAL', async () => {
    const quiet = await upload(officer, PDF, 'INTERNAL');
    expect((await attach(quiet)).status).toBe(201);
    await files.process(quiet);
    expect((await officer.get(`/files/${quiet}/download-url`)).status).toBe(200);
    expect(await t.db.fileAccessLog.count({ where: { fileId: quiet } })).toBe(1);
  });

  test('attaching and deciding are audited', async () => {
    await decide(false);
    const actions = (await t.db.auditEvent.findMany({ where: { action: { startsWith: 'student_document.' } } })).map((e) => e.action).sort();
    expect(actions).toEqual(['student_document.added', 'student_document.rejected']);
  });
});

describe('staff documents', () => {
  let employee: string;
  let fileId: string;
  let id: string;
  beforeEach(async () => {
    const person = await t.db.person.create({ data: { firstName: 'Meera' } });
    const departmentId = (await t.db.department.create({ data: { name: 'Mathematics', kind: 'ACADEMIC' } })).id;
    employee = (await t.db.employee.create({ data: { personId: person.id, departmentId, employeeCode: 'EMP-1', designation: 'TGT', category: 'TEACHING', employment: 'PERMANENT', joinedOn: new Date('2020-06-01') } })).id;
    fileId = await upload(hr, PDF, 'RESTRICTED');
    const res = await hr.post(`/employees/${employee}/documents`).send({ kind: 'Police verification', fileId });
    expect(res.status).toBe(201);
    id = res.body.id;
  });
  const decide = (verified: boolean) => hr.post(`/staff-documents/${id}/decision`).send({ verified });

  test('the file is listed with its scan state', async () => {
    expect((await hr.get(`/employees/${employee}/documents`)).body.items).toEqual([expect.objectContaining({ id, file: { id: fileId, name: 'scan.pdf', scan: 'PENDING' } })]);
  });

  test('it cannot be verified until the scan has passed', async () => {
    expect((await decide(true)).body.error.code).toBe('FILE_NOT_READY');
    await files.process(fileId);
    expect((await decide(true)).status).toBe(200);
  });

  test('HR can download it; a teacher, the officer and the Principal cannot', async () => {
    await files.process(fileId);
    expect((await hr.get(`/files/${fileId}/download-url`)).status).toBe(200);
    for (const who of [teacher, officer, principal]) expect((await who.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test("somebody else's upload cannot be attached, and no record is left behind", async () => {
    const res = await hr.post(`/employees/${employee}/documents`).send({ kind: 'PAN', fileId: await upload(teacher) });
    expect(res.status).toBe(422);
    expect(await t.db.staffDocument.count()).toBe(1);
  });

  test('a document recorded by reference only still works as before', async () => {
    const res = await hr.post(`/employees/${employee}/documents`).send({ kind: 'Degree', reference: 'On paper, file 12' });
    expect(res.status).toBe(201);
    id = res.body.id;
    expect((await decide(true)).status).toBe(200);
  });
});
