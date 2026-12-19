import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'latha@example.test');
});

describe('tests with written answers', () => {
  let choice: string;
  let essay: string;
  let id: string;
  let attempt: { id: string; questions: { id: string; kind: string; maxMarks: number; options: string[] }[] };
  const submit = (answers: number[], written: Record<string, string>) => parent.post(`/me/assessment-attempts/${attempt.id}/submit`).send({ answers, written });
  const list = () => parent.get(`/me/children/${s.kiran}/assessments`);

  beforeEach(async () => {
    choice = ok(await s.meera.post('/questions').send({ subjectId: s.math, text: '2 + 2 = ?', options: ['3', '4', '5'], correct: 1 })).id;
    essay = ok(await s.meera.post('/questions').send({ subjectId: s.math, kind: 'WRITTEN', text: 'Explain how you add fractions.', maxMarks: 5 })).id;
    ok(await s.coordinator.post(`/questions/${choice}/approve`));
    ok(await s.coordinator.post(`/questions/${essay}/approve`));
    id = ok(await s.meera.post('/assessments').send({ sectionId: s.a, subjectId: s.math, title: 'Mixed', durationMin: 20, questionIds: [choice, essay] })).id;
    ok(await s.meera.post(`/assessments/${id}/open`));
    attempt = ok(await parent.post(`/me/children/${s.kiran}/assessments/${id}/start`));
  });

  test('a written question needs marks but no options, and a choice question still needs options', async () => {
    expect((await s.meera.post('/questions').send({ subjectId: s.math, kind: 'WRITTEN', text: 'x' })).status).toBe(400);
    expect((await s.meera.post('/questions').send({ subjectId: s.math, kind: 'CHOICE', text: 'x', maxMarks: 2 })).status).toBe(400);
  });

  test('the student sees which questions are written and what each is worth, never the right answer', async () => {
    expect(attempt.questions.map((q) => [q.kind, q.maxMarks])).toEqual([['CHOICE', 1], ['WRITTEN', 5]]);
    expect(JSON.stringify(attempt)).not.toContain('correct');
  });

  test('the score stays hidden until the teacher has marked the written answer and released the test', async () => {
    ok(await submit([1, -1], { [essay]: 'Make the bottoms the same, then add the tops.' }));
    expect((await list()).body.items[0]).toMatchObject({ state: 'SUBMITTED', score: null, outOf: 6 });

    const rows = ok(await s.meera.get(`/assessments/${id}/attempts`)).items;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: attempt.id, student: 'Kiran', graded: false });
    expect(rows[0].written).toEqual([{ questionId: essay, text: 'Explain how you add fractions.', maxMarks: 5, answer: 'Make the bottoms the same, then add the tops.', marks: null }]);

    ok(await s.meera.post(`/assessment-attempts/${attempt.id}/grade`).send({ marks: { [essay]: 4 } }));
    ok(await s.meera.post(`/assessments/${id}/release`));
    expect((await list()).body.items[0]).toMatchObject({ score: 5, outOf: 6 });
  });

  test('a test cannot be released while handed-in written answers are unmarked', async () => {
    ok(await submit([1, -1], { [essay]: 'An answer' }));
    const res = await s.meera.post(`/assessments/${id}/release`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('UNGRADED_ANSWERS');
  });

  test('marks above the question\'s worth, negative marks and marks for choice questions are refused', async () => {
    ok(await submit([1, -1], { [essay]: 'An answer' }));
    const grade = (marks: Record<string, number>) => s.meera.post(`/assessment-attempts/${attempt.id}/grade`).send({ marks });
    expect((await grade({ [essay]: 6 })).status).toBe(422);
    expect((await grade({ [essay]: -1 })).status).toBe(400);
    expect((await grade({ [choice]: 1 })).status).toBe(422);
  });

  test('an attempt that has not been handed in cannot be marked', async () => {
    const res = await s.meera.post(`/assessment-attempts/${attempt.id}/grade`).send({ marks: { [essay]: 3 } });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOT_SUBMITTED');
  });

  test('other teachers cannot see or mark the answers, and a parent cannot reach them at all', async () => {
    ok(await submit([1, -1], { [essay]: 'An answer' }));
    expect((await s.arun.get(`/assessments/${id}/attempts`)).status).toBe(404);
    expect((await s.arun.post(`/assessment-attempts/${attempt.id}/grade`).send({ marks: { [essay]: 3 } })).status).toBe(404);
    expect((await parent.get(`/assessments/${id}/attempts`)).status).toBe(403);
  });

  test('marking is recorded in the audit log', async () => {
    ok(await submit([1, -1], { [essay]: 'An answer' }));
    ok(await s.meera.post(`/assessment-attempts/${attempt.id}/grade`).send({ marks: { [essay]: 2 } }));
    expect(await t.db.auditEvent.count({ where: { action: 'assessment_attempt.graded' } })).toBe(1);
  });

  test('a test of choice questions only still scores at once and releases without marking', async () => {
    const other = ok(await s.meera.post('/assessments').send({ sectionId: s.a, subjectId: s.math, title: 'Plain', durationMin: 10, questionIds: [choice] })).id;
    ok(await s.meera.post(`/assessments/${other}/open`));
    const a = ok(await parent.post(`/me/children/${s.kiran}/assessments/${other}/start`));
    ok(await parent.post(`/me/assessment-attempts/${a.id}/submit`).send({ answers: [1] }));
    ok(await s.meera.post(`/assessments/${other}/release`));
    expect((await list()).body.items.find((x: { title: string }) => x.title === 'Plain')).toMatchObject({ score: 1, outOf: 1 });
  });
});
