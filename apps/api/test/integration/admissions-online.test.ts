/** Batch 2 of the remaining work: the public application form, application documents, offer letters, assessments, follow-ups, funnel. */
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, signIn, ORIGIN, type Ctx, type Client } from '../support/app.js';
import { day, ok } from '../support/school.js';

let t: Ctx;
let files: FilesService;
let admin: Client, officer: Client, principal: Client, teacher: Client;
let officerId: string, teacherId: string;
let yearId: string, classId: string, cycleId: string;

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  t.scanner.available = true;
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  officerId = (await t.createUser('officer@school.test', ['ADMISSION_OFFICER'])).id;
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  teacherId = (await t.createUser('teacher@school.test', ['TEACHER'])).id;
  admin = await signIn(t, 'admin@school.test');
  officer = await signIn(t, 'officer@school.test');
  principal = await signIn(t, 'principal@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  yearId = ok(await admin.post('/academic-years').send({ name: 'next', startsOn: day(30), endsOn: day(390) })).id;
  classId = ok(await admin.post('/classes').send({ name: 'VI', level: 6, stage: 'MIDDLE' })).id;
  cycleId = ok(await principal.post('/admission-cycles').send({ academicYearId: yearId, name: 'Admissions', opensOn: day(-10), closesOn: day(30) })).id;
  ok(await principal.put(`/admission-cycles/${cycleId}/seats`).send({ seats: [{ classId, seats: 5 }] }));
}, 60_000);

const form = (over: object = {}) => ({
  admissionCycleId: cycleId, classId,
  applicant: { firstName: 'Aanya', lastName: 'Verma', dateOfBirth: '2015-06-01' },
  guardian: { firstName: 'Neha', phone: '+919811112222', relation: 'MOTHER' },
  ...over,
});
const apply = (over: object = {}) => t.http().post('/api/v1/public/applications').set('Origin', ORIGIN).send(form(over));
const track = (token: string) => t.http().post('/api/v1/public/applications/track').set('Origin', ORIGIN).send({ token });
const application = async (): Promise<string> =>
  ok(await officer.post('/applications').send({ admissionCycleId: cycleId, classId, applicant: { firstName: 'Aanya' }, guardians: [{ firstName: 'Neha', phone: '+919811112222', relation: 'MOTHER' }] })).id;
const move = (id: string, to: string, over: object = {}, as: Client = officer) => as.post(`/applications/${id}/transitions`).send({ to, ...over });
async function offered() {
  const id = await application();
  ok(await move(id, 'SUBMITTED'));
  ok(await move(id, 'UNDER_REVIEW'));
  ok(await move(id, 'OFFERED', { offerExpiresOn: day(14) }, principal));
  return id;
}

describe('the public application form', () => {
  test('lists the cycles that are open now, with their classes', async () => {
    ok(await principal.post('/admission-cycles').send({ academicYearId: yearId, name: 'Later', opensOn: day(60), closesOn: day(90) }));
    const res = await t.http().get('/api/v1/public/admission-options');
    expect(res.body).toEqual({ cycles: [{ id: cycleId, name: 'Admissions', closesOn: day(30), classes: [{ id: classId, name: 'VI' }] }] });
  });

  test('a parent applies without signing in and gets a number and a tracking token', async () => {
    const res = await apply();
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ applicationNo: expect.any(String), token: expect.stringMatching(/^[\w-]{32,}$/) });
    expect((await officer.get('/applications')).body.items).toEqual([expect.objectContaining({ applicantName: 'Aanya Verma', status: 'SUBMITTED' })]);
  });

  test('the token itself is not stored', async () => {
    const { token } = ok(await apply());
    expect(JSON.stringify(await t.db.application.findFirstOrThrow())).not.toContain(token);
  });

  test('nothing is accepted for a cycle that is not open', async () => {
    const later = ok(await principal.post('/admission-cycles').send({ academicYearId: yearId, name: 'Later', opensOn: day(60), closesOn: day(90) })).id;
    ok(await principal.put(`/admission-cycles/${later}/seats`).send({ seats: [{ classId, seats: 5 }] }));
    expect((await apply({ admissionCycleId: later })).body.error.code).toBe('CYCLE_CLOSED');
  });

  test('nor for a class the cycle is not taking', async () => {
    const other = ok(await admin.post('/classes').send({ name: 'XII', level: 12, stage: 'SENIOR' })).id;
    expect((await apply({ classId: other })).body.error.code).toBe('CLASS_NOT_OFFERED');
  });

  test('a bot that fills in the hidden field creates nothing', async () => {
    expect((await apply({ company: 'spam ltd' })).status).toBe(201);
    expect(await t.db.application.count()).toBe(0);
  });

  test('one address cannot flood the school', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await apply({ applicant: { firstName: `Child${i}` } })).status);
    expect(statuses).toContain(429);
  });

  test('the form cannot set its own status', async () => {
    ok(await apply({ status: 'ACCEPTED' }));
    expect((await t.db.application.findFirstOrThrow()).status).toBe('SUBMITTED');
  });
});

describe('tracking an application', () => {
  let token: string;
  let id: string;
  beforeEach(async () => {
    token = ok(await apply()).token;
    id = (await t.db.application.findFirstOrThrow()).id;
  });

  test('shows that it was received', async () => {
    expect((await track(token)).body).toEqual({ applicationNo: expect.any(String), child: 'Aanya', className: 'VI', progress: 'RECEIVED' });
  });

  test('shows when the school is looking at it', async () => {
    ok(await move(id, 'UNDER_REVIEW'));
    expect((await track(token)).body.progress).toBe('IN_REVIEW');
  });

  test.each(['OFFERED', 'WAITLISTED', 'REJECTED'])('%s is shown only as a decision the school will communicate', async (to) => {
    ok(await move(id, 'UNDER_REVIEW'));
    ok(await move(id, to, { offerExpiresOn: day(14), reason: 'Panel decision' }, principal));
    const res = await track(token);
    expect(res.body.progress).toBe('DECIDED');
    expect(JSON.stringify(res.body)).not.toMatch(/OFFERED|WAITLISTED|REJECTED|Panel/);
  });

  test('a wrong token finds nothing', async () => {
    expect((await track('x'.repeat(43))).status).toBe(404);
  });
});

describe('documents on an application', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  let id: string, typeId: string, fileId: string;
  async function upload(as: Client) {
    const intent = await as.post('/files/upload-intents').send({ name: 'birth.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, classification: 'CONFIDENTIAL' });
    expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(PDF) })).status).toBeLessThan(300);
    expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
    return intent.body.id as string;
  }
  const attach = (file = fileId, as: Client = officer) => as.post(`/applications/${id}/documents/${typeId}/file`).send({ fileId: file });
  const verify = () => officer.put(`/applications/${id}/documents/${typeId}`).send({ verification: 'VERIFIED' });
  beforeEach(async () => {
    typeId = ok(await principal.post('/document-types').send({ key: 'BIRTH_CERT', name: 'Birth certificate', appliesTo: 'STUDENT', required: true })).id;
    id = await application();
    fileId = await upload(officer);
  });

  test('a scan can be attached and shows on the application', async () => {
    expect((await attach()).status).toBe(201);
    expect((await officer.get(`/applications/${id}`)).body.documents).toEqual([expect.objectContaining({ name: 'Birth certificate', verification: 'PENDING', file: { id: fileId, name: 'birth.pdf', scan: 'PENDING' } })]);
  });

  test('it cannot be verified until it has passed the virus check', async () => {
    ok(await attach());
    expect((await verify()).body.error.code).toBe('FILE_NOT_READY');
    await files.process(fileId);
    expect((await verify()).status).toBe(200);
  });

  test('a paper original can still be verified with no scan at all', async () => {
    expect((await verify()).status).toBe(200);
  });

  test('a new scan puts a verified document back to waiting', async () => {
    ok(await verify());
    ok(await attach());
    expect((await officer.get(`/applications/${id}`)).body.documents[0].verification).toBe('PENDING');
  });

  test("somebody else's upload cannot be attached", async () => {
    expect((await attach(await upload(principal))).body.error.code).toBe('FILE_NOT_USABLE');
  });

  test('a teacher can neither attach nor download', async () => {
    ok(await attach());
    await files.process(fileId);
    expect((await attach(fileId, teacher)).status).toBe(403);
    expect((await teacher.get(`/files/${fileId}/download-url`)).status).toBe(404);
    expect((await officer.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });
});

describe('offer letters', () => {
  const letter = (id: string, as: Client = officer) => as.get(`/applications/${id}/offer-letter.pdf`);

  test('an offered application has a letter', async () => {
    const res = await letter(await offered()).buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  test('there is none before an offer is made', async () => {
    expect((await letter(await application())).body.error.code).toBe('NO_OFFER');
  });

  test('nor after the offer has run out', async () => {
    const id = await offered();
    await t.db.application.update({ where: { id }, data: { offerExpiresOn: new Date(day(-1)) } });
    expect((await letter(id)).body.error.code).toBe('NO_OFFER');
  });

  test('a teacher cannot download one', async () => {
    expect((await letter(await offered(), teacher)).status).toBe(403);
  });
});

describe('assessments', () => {
  let id: string, aid: string;
  beforeEach(async () => {
    id = await application();
    aid = ok(await officer.post(`/applications/${id}/assessments`).send({ kind: 'TEST', scheduledAt: `${day(5)}T10:00:00+05:30` })).id;
  });
  const record = (body: object, as: Client = officer, app = id) => as.patch(`/applications/${app}/assessments/${aid}`).send(body);

  test('a score is recorded afterwards', async () => {
    expect((await record({ score: 78.5, remarks: 'Strong in maths' })).status).toBe(200);
    expect((await officer.get(`/applications/${id}`)).body.assessments).toEqual([expect.objectContaining({ id: aid, score: 78.5, remarks: 'Strong in maths' })]);
  });

  test('not through another application', async () => {
    expect((await record({ score: 1 }, officer, await application())).status).toBe(404);
  });

  test('not by a teacher', async () => {
    expect((await record({ score: 1 }, teacher)).status).toBe(403);
  });
});

describe('enquiry follow-up', () => {
  let id: string;
  beforeEach(async () => {
    id = ok(await officer.post('/enquiries').send({ source: 'PHONE', childName: 'Kabir', classId, academicYearId: yearId, contactName: 'Imran', contactPhone: '+919822223333' })).id;
  });
  const assign = (assignedTo: string | null, as: Client = officer) => as.patch(`/enquiries/${id}`).send({ assignedTo });

  test('the officers who can take an enquiry are listed', async () => {
    const ids = (await officer.get('/enquiry-officers')).body.items.map((o: { id: string }) => o.id);
    expect(ids).toContain(officerId);
    expect(ids).not.toContain(teacherId);
  });

  test('an enquiry is given to an officer', async () => {
    expect((await assign(officerId)).status).toBe(200);
    expect((await officer.get(`/enquiries/${id}`)).body.assignedTo).toEqual({ id: officerId, name: 'officer' });
  });

  test('and taken back', async () => {
    ok(await assign(officerId));
    ok(await assign(null));
    expect((await officer.get(`/enquiries/${id}`)).body.assignedTo).toBeNull();
  });

  test('it cannot be given to somebody who does not handle enquiries', async () => {
    expect((await assign(teacherId)).body.error.code).toBe('NOT_AN_OFFICER');
  });

  test('a follow-up is ticked off', async () => {
    const f = ok(await officer.post(`/enquiries/${id}/followups`).send({ dueOn: day(2), note: 'Call back' })).id;
    expect((await officer.get(`/enquiries/${id}`)).body.followups[0].done).toBe(false);
    expect((await officer.post(`/enquiries/${id}/followups/${f}/done`)).status).toBe(200);
    expect((await officer.get(`/enquiries/${id}`)).body.followups[0].done).toBe(true);
  });

  test('a follow-up of another enquiry is not found', async () => {
    const f = ok(await officer.post(`/enquiries/${id}/followups`).send({ dueOn: day(2), note: 'Call back' })).id;
    const other = ok(await officer.post('/enquiries').send({ source: 'PHONE', childName: 'Sara', classId, academicYearId: yearId, contactName: 'Ali', contactPhone: '+919833334444' })).id;
    expect((await officer.post(`/enquiries/${other}/followups/${f}/done`)).status).toBe(404);
  });
});

describe('the funnel', () => {
  test('counts enquiries and applications for one admission cycle', async () => {
    ok(await officer.post('/enquiries').send({ source: 'PHONE', childName: 'Kabir', classId, academicYearId: yearId, contactName: 'Imran', contactPhone: '+919822223333' }));
    await offered();
    await application();
    expect((await officer.get(`/admission-cycles/${cycleId}/funnel`)).body).toEqual({
      enquiries: 1, applications: 2, underReview: 0, offered: 1, accepted: 0, registered: 0, closed: 0, seats: 5,
    });
  });

  test('a cycle that does not exist is a 404', async () => {
    expect((await officer.get('/admission-cycles/0190a000-0000-7000-8000-000000000000/funnel')).status).toBe(404);
  });

  test('a teacher cannot see it', async () => {
    expect((await teacher.get(`/admission-cycles/${cycleId}/funnel`)).status).toBe(403);
  });
});
