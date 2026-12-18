/** Batch 6: a candidate's CV is kept with the application, and interviews are scheduled and scored. */
import { FilesService } from '../../src/modules/files/application/files.service.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let hr: Client;
let files: FilesService;
let id: string;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

beforeAll(async () => {
  t = await startApp();
  files = t.app.get(FilesService);
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  t.scanner.available = true;
  await t.createUser('hr@school.test', ['HR_MANAGER']);
  hr = await signIn(t, 'hr@school.test');
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  const openingId = ok(await hr.post('/job-openings').send({ title: 'Physics teacher', departmentId, positions: 1, description: 'Classes XI and XII' })).id;
  id = ok(await hr.post('/job-applications').send({ openingId, firstName: 'Sanjay', lastName: 'Menon' })).id;
});

async function upload(as: Client) {
  const intent = await as.post('/files/upload-intents').send({ name: 'cv.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, classification: 'INTERNAL' });
  expect((await fetch(intent.body.uploadUrl, { method: 'PUT', headers: intent.body.headers, body: new Uint8Array(PDF) })).status).toBeLessThan(300);
  expect((await as.post(`/files/${intent.body.id}/complete`)).status).toBe(202);
  return intent.body.id as string;
}
const inMinutes = (m: number) => new Date(t.clock.now().getTime() + m * 60_000).toISOString();
const toInterview = async () => {
  ok(await hr.post(`/job-applications/${id}/transitions`).send({ to: 'SHORTLISTED' }));
  ok(await hr.post(`/job-applications/${id}/transitions`).send({ to: 'INTERVIEW' }));
};
const schedule = (over: object = {}) => hr.post(`/job-applications/${id}/interviews`).send({ scheduledAt: inMinutes(10), panel: 'Principal and Head of Science', ...over });

describe('a candidate\'s CV', () => {
  test('it is attached to the application and shows once checked', async () => {
    const fileId = await upload(hr);
    ok(await hr.post(`/job-applications/${id}/resume`).send({ fileId }));
    expect((await hr.get('/job-applications')).body.items[0].resume).toMatchObject({ id: fileId, name: 'cv.pdf', scan: 'PENDING' });
    await files.process(fileId);
    expect((await hr.get('/job-applications')).body.items[0].resume.scan).toBe('CLEAN');
    expect((await hr.get(`/files/${fileId}/download-url`)).status).toBe(200);
  });

  test('a candidate\'s CV is not open to other staff', async () => {
    const fileId = await upload(hr);
    ok(await hr.post(`/job-applications/${id}/resume`).send({ fileId }));
    await files.process(fileId);
    expect((await s.arun.get(`/files/${fileId}/download-url`)).status).toBe(404);
  });

  test('a file that was already used elsewhere cannot be attached', async () => {
    const fileId = await upload(hr);
    ok(await hr.post(`/job-applications/${id}/resume`).send({ fileId }));
    expect((await hr.post(`/job-applications/${id}/resume`).send({ fileId })).status).toBe(422);
  });

  test('somebody without the recruitment permission cannot attach one', async () => {
    const fileId = await upload(s.arun);
    expect((await s.arun.post(`/job-applications/${id}/resume`).send({ fileId })).status).toBe(403);
  });
});

describe('interviews', () => {
  test('one is scheduled for somebody who is at the interview stage', async () => {
    await toInterview();
    ok(await schedule());
    expect((await hr.get(`/job-applications/${id}/interviews`)).body.items).toEqual([expect.objectContaining({ panel: 'Principal and Head of Science', score: null, outcome: null })]);
  });

  test('not for somebody who has not reached that stage', async () => {
    expect((await schedule()).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('it is scored once it has taken place, with a recommendation', async () => {
    await toInterview();
    const { id: interviewId } = ok(await schedule());
    t.clock.advanceMinutes(15);
    ok(await hr.post(`/interviews/${interviewId}/score`).send({ score: 82, outcome: 'RECOMMENDED' }));
    expect((await hr.get(`/job-applications/${id}/interviews`)).body.items[0]).toMatchObject({ score: 82, outcome: 'RECOMMENDED' });
  });

  test('it cannot be scored before it happens', async () => {
    await toInterview();
    const { id: interviewId } = ok(await schedule());
    expect((await hr.post(`/interviews/${interviewId}/score`).send({ score: 70, outcome: 'ON_HOLD' })).body.error.code).toBe('INTERVIEW_NOT_HELD');
  });

  test('a score outside 0 to 100 is refused', async () => {
    await toInterview();
    const { id: interviewId } = ok(await schedule());
    t.clock.advanceMinutes(15);
    expect((await hr.post(`/interviews/${interviewId}/score`).send({ score: 140, outcome: 'RECOMMENDED' })).status).toBe(400);
  });

  test('scoring is recorded in the audit trail, including a correction', async () => {
    await toInterview();
    const { id: interviewId } = ok(await schedule());
    t.clock.advanceMinutes(15);
    ok(await hr.post(`/interviews/${interviewId}/score`).send({ score: 60, outcome: 'ON_HOLD' }));
    ok(await hr.post(`/interviews/${interviewId}/score`).send({ score: 75, outcome: 'RECOMMENDED' }));
    expect(await t.db.auditEvent.count({ where: { action: 'interview.scored', entityId: interviewId } })).toBe(2);
  });

  test('other staff cannot see or score interviews', async () => {
    await toInterview();
    const { id: interviewId } = ok(await schedule());
    expect((await s.arun.get(`/job-applications/${id}/interviews`)).status).toBe(403);
    expect((await s.arun.post(`/interviews/${interviewId}/score`).send({ score: 50, outcome: 'ON_HOLD' })).status).toBe(403);
  });
});
