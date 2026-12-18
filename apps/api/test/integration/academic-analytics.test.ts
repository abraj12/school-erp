/** Batch 8: how classes compare in an exam, and how a class does from one exam to the next. */
import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let termId: string;
let mathCs: string;
let examNo = 0;
let sciCs: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  termId = ok(await s.admin.post(`/academic-years/${s.yearId}/terms`).send({ name: 'Term 1', startsOn: day(-100), endsOn: day(100) })).id;
  const cs = async (subjectId: string) => ok(await s.vp.post('/class-subjects').send({ academicYearId: s.yearId, classId: s.classId, subjectId })).id as string;
  [mathCs, sciCs] = [await cs(s.math), await cs(s.science)];
});

const move = (examId: string, to: string, c: Client = s.coordinator) => c.post(`/exams/${examId}/transitions`).send({ to });
type Entry = number | 'ABSENT';
/** Everyone has to have something entered before an exam can move on, so those not given a mark are exempt (and so not counted). */
async function examWith(name: string, given: { math?: Record<string, Entry>; science?: Record<string, Entry> }, stage: 'MARKS_ENTRY' | 'MODERATION' = 'MODERATION') {
  examNo++;
  const id = ok(await s.coordinator.post('/exams').send({ academicYearId: s.yearId, termId, name, kind: 'UNIT', weightPct: 20 })).id as string;
  const paper = async (cs: string) => ok(await s.coordinator.post(`/exams/${id}/papers`).send({ classSubjectId: cs, date: day(5 + examNo), startsAt: cs === mathCs ? '09:00' : '13:00', durationMin: 60, maxMarks: 100, passMarks: 33 })).id as string;
  const papers = { math: await paper(mathCs), science: await paper(sciCs) };
  for (const to of ['SCHEDULED', 'IN_PROGRESS', 'MARKS_ENTRY']) ok(await move(id, to));
  for (const subject of ['math', 'science'] as const) {
    for (const st of [s.kiran, s.divya, s.zoya]) {
      const g = given[subject]?.[st];
      await t.db.mark.create({ data: { examPaperId: papers[subject], enrollmentId: s.enrollment[st]!, ...(g === undefined ? { status: 'EXEMPT' } : g === 'ABSENT' ? { status: 'ABSENT' } : { status: 'PRESENT', marks: g }) } });
    }
  }
  if (stage === 'MODERATION') ok(await move(id, 'MODERATION'));
  return id;
}

describe('comparing classes in an exam', () => {
  test('gives each class and subject its average and how many passed', async () => {
    const id = await examWith('Unit 1', { math: { [s.kiran]: 80, [s.divya]: 20 }, science: { [s.zoya]: 60 } });
    const rows = (await s.principal.get('/insights/class-comparison').query({ examId: id })).body.items;
    expect(rows).toEqual(expect.arrayContaining([
      { class: 'VII', section: 'A', subject: 'Mathematics', students: 2, average: 50, passed: 1 },
      { class: 'VII', section: 'B', subject: 'Science', students: 1, average: 60, passed: 1 },
    ]));
    expect(rows).toHaveLength(2);
  });

  test('leaves out children who were absent, and does not count them as failures', async () => {
    const id = await examWith('Unit 1', { math: { [s.kiran]: 90, [s.divya]: 'ABSENT' } });
    const rows = (await s.principal.get('/insights/class-comparison').query({ examId: id })).body.items;
    expect(rows).toEqual([{ class: 'VII', section: 'A', subject: 'Mathematics', students: 1, average: 90, passed: 1 }]);
  });

  test('a teacher sees only the classes they teach', async () => {
    const id = await examWith('Unit 1', { math: { [s.kiran]: 80 }, science: { [s.zoya]: 60 } });
    const mine = (await s.meera.get('/insights/class-comparison').query({ examId: id })).body.items;
    expect(mine.map((r: { section: string }) => r.section)).toEqual(['A']);
  });

  test('is not offered while marks are still being entered', async () => {
    const id = await examWith('Unit 1', { math: { [s.kiran]: 80 } }, 'MARKS_ENTRY');
    expect((await s.principal.get('/insights/class-comparison').query({ examId: id })).body.items).toEqual([]);
  });

  test('is for people who may see analytics', async () => {
    const id = await examWith('Unit 1', { math: { [s.kiran]: 80 } });
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    expect((await parent.get('/insights/class-comparison').query({ examId: id })).status).toBe(403);
    expect((await s.principal.get('/insights/class-comparison').query({ examId: 'nope' })).status).toBe(400);
  });
});

describe('a class over time', () => {
  test('shows the average of each exam in turn', async () => {
    await examWith('Unit 1', { math: { [s.kiran]: 60, [s.divya]: 40 } });
    await examWith('Unit 2', { math: { [s.kiran]: 80, [s.divya]: 60 } });
    const points = (await s.principal.get('/insights/class-trend').query({ sectionId: s.a })).body.items;
    expect(points.map((p: { exam: string; average: number }) => [p.exam, p.average])).toEqual([['Unit 1', 50], ['Unit 2', 70]]);
  });

  test('a teacher can see it only for a class they teach', async () => {
    await examWith('Unit 1', { math: { [s.kiran]: 60 }, science: { [s.zoya]: 50 } });
    expect((await s.meera.get('/insights/class-trend').query({ sectionId: s.a })).status).toBe(200);
    expect((await s.meera.get('/insights/class-trend').query({ sectionId: s.b })).status).toBe(404);
  });
});
