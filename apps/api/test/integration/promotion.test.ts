import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let nextYear: string;
let class8: string;
let targetA: string;
let targetB: string;
let repeatA: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  nextYear = ok(await s.admin.post('/academic-years').send({ name: 'next', startsOn: day(201), endsOn: day(560) })).id;
  class8 = ok(await s.admin.post('/classes').send({ name: 'VIII', level: 8, stage: 'MIDDLE' })).id;
  const section = async (classId: string, name: string, capacity = 40) =>
    ok(await s.admin.post('/sections').send({ academicYearId: nextYear, classId, name, capacity })).id as string;
  [targetA, targetB, repeatA] = [await section(class8, 'A'), await section(class8, 'B'), await section(s.classId, 'A')];
});

const annual = (studentId: string, result: 'PASS' | 'FAIL' | 'WITHHELD', status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED') =>
  t.db.reportCard.create({ data: { enrollmentId: s.enrollment[studentId]!, kind: 'ANNUAL', status, snapshot: { result, subjects: [] } } });
const create = () => s.vp.post('/promotion-runs').send({ fromYearId: s.yearId, toYearId: nextYear });
type Item = { id: string; student: string; outcome: string; targetSectionId: string | null; target: string | null; error: string | null; done: boolean };
const items = async (runId: string) => (await s.vp.get(`/promotion-runs/${runId}`)).body.items as Item[];
const itemOf = async (runId: string, name: string) => (await items(runId)).find((i) => i.student === name)!;
const set = (runId: string, itemId: string, body: object) => s.vp.put(`/promotion-runs/${runId}/items/${itemId}`).send(body);
const submit = (runId: string) => s.vp.post(`/promotion-runs/${runId}/submit`);
const execute = (runId: string) => s.vp.post(`/promotion-runs/${runId}/execute`);
const yearTo = (id: string, to: string) => s.admin.post(`/academic-years/${id}/transitions`).send({ to });
async function closing() {
  ok(await yearTo(s.yearId, 'ACTIVE'));
  ok(await yearTo(s.yearId, 'CLOSING'));
}
async function approvedRun() {
  await annual(s.kiran, 'PASS');
  await annual(s.divya, 'FAIL');
  await annual(s.zoya, 'PASS');
  const { id } = ok(await create());
  ok(await submit(id));
  await s.approve('PROMOTION');
  return id as string;
}

describe('the proposal', () => {
  test('a student who passed goes up, into the section with the same letter', async () => {
    await annual(s.kiran, 'PASS');
    const { id } = ok(await create());
    expect(await itemOf(id, 'Kiran')).toMatchObject({ outcome: 'PROMOTE', targetSectionId: targetA, target: 'VIII A' });
    expect(await itemOf(id, 'Zoya')).toMatchObject({ outcome: 'HOLD' });
  });

  test('a student who failed repeats the class', async () => {
    await annual(s.divya, 'FAIL');
    expect(await itemOf(ok(await create()).id, 'Divya')).toMatchObject({ outcome: 'DETAIN', targetSectionId: repeatA, target: 'VII A' });
  });

  test.each([['there is no annual result yet', null], ['the result is withheld', 'WITHHELD']] as const)('a student is held back for a decision when %s', async (_n, result) => {
    if (result) await annual(s.kiran, result);
    expect(await itemOf(ok(await create()).id, 'Kiran')).toMatchObject({ outcome: 'HOLD', targetSectionId: null });
  });

  test('an unpublished draft result is not used', async () => {
    await annual(s.kiran, 'PASS', 'DRAFT');
    expect(await itemOf(ok(await create()).id, 'Kiran')).toMatchObject({ outcome: 'HOLD' });
  });

  test('a student in the highest class graduates', async () => {
    await t.db.schoolClass.delete({ where: { id: class8 } }).catch(() => undefined);
    await t.db.section.deleteMany({ where: { classId: class8 } });
    await t.db.schoolClass.delete({ where: { id: class8 } });
    await annual(s.kiran, 'PASS');
    expect(await itemOf(ok(await create()).id, 'Kiran')).toMatchObject({ outcome: 'GRADUATE', targetSectionId: null });
  });

  test('a teacher cannot start one', async () => {
    expect((await s.meera.post('/promotion-runs').send({ fromYearId: s.yearId, toYearId: nextYear })).status).toBe(403);
  });
});

describe('review', () => {
  test('the Vice Principal can change an outcome and choose the section', async () => {
    const { id } = ok(await create());
    const item = await itemOf(id, 'Kiran');
    expect((await set(id, item.id, { outcome: 'PROMOTE', targetSectionId: targetB, note: 'Passed the re-exam' })).status).toBe(200);
    expect(await itemOf(id, 'Kiran')).toMatchObject({ outcome: 'PROMOTE', target: 'VIII B' });
  });

  test('a section from the wrong year is refused', async () => {
    const { id } = ok(await create());
    expect((await set(id, (await itemOf(id, 'Kiran')).id, { outcome: 'PROMOTE', targetSectionId: s.b })).status).toBe(404);
  });

  test('it cannot be sent while someone being promoted has no section', async () => {
    const { id } = ok(await create());
    ok(await set(id, (await itemOf(id, 'Kiran')).id, { outcome: 'PROMOTE' }));
    const res = await submit(id);
    expect(res.body.error.code).toBe('SECTIONS_MISSING');
    expect(res.body.error.message).toContain('Kiran');
  });

  test('once sent for approval it cannot be edited', async () => {
    const id = await approvedRun();
    expect((await set(id, (await itemOf(id, 'Kiran')).id, { outcome: 'LEAVE' })).body.error.code).toBe('INVALID_TRANSITION');
  });
});

describe('carrying it out', () => {
  test('nothing moves before the Principal approves', async () => {
    await annual(s.kiran, 'PASS');
    const { id } = ok(await create());
    ok(await submit(id));
    await closing();
    expect((await execute(id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('nothing moves while the current year is still running', async () => {
    const id = await approvedRun();
    ok(await yearTo(s.yearId, 'ACTIVE'));
    expect((await execute(id)).body.error.code).toBe('YEAR_NOT_CLOSING');
  });

  test('each student ends up where the run says, with last year kept as history', async () => {
    const id = await approvedRun();
    await closing();
    expect((await execute(id)).body).toEqual({ status: 'EXECUTED', done: 3, failed: 0 });
    const kiran = (await s.admin.get(`/students/${s.kiran}`)).body.enrollments;
    expect(kiran).toEqual([
      expect.objectContaining({ status: 'ACTIVE', year: 'next', class: 'VIII', section: 'A', joinedOn: day(201) }),
      expect.objectContaining({ status: 'PROMOTED', year: 'current', class: 'VII', section: 'A' }),
    ]);
    expect((await s.admin.get(`/students/${s.divya}`)).body.enrollments[0]).toMatchObject({ year: 'next', class: 'VII', section: 'A' });
    expect((await s.admin.get(`/students/${s.divya}`)).body.enrollments[1]).toMatchObject({ status: 'DETAINED' });
  });

  test('running it again changes nothing', async () => {
    const id = await approvedRun();
    await closing();
    ok(await execute(id));
    expect((await execute(id)).body.error.code).toBe('INVALID_TRANSITION');
    expect(await t.db.enrollment.count({ where: { academicYearId: nextYear } })).toBe(3);
  });

  test('pressing the button twice at the same moment moves each student once', async () => {
    const id = await approvedRun();
    await closing();
    await Promise.all([execute(id), execute(id)]);
    expect(await t.db.enrollment.count({ where: { academicYearId: nextYear } })).toBe(3);
  });

  test('a full section fails only the students who do not fit, and says so', async () => {
    const id = await approvedRun();
    await t.db.section.update({ where: { id: targetA }, data: { capacity: 1 } });
    await t.db.promotionItem.updateMany({ where: { promotionRunId: id, enrollmentId: s.enrollment[s.zoya]! }, data: { targetSectionId: targetA } });
    await closing();
    expect((await execute(id)).body).toEqual({ status: 'FAILED', done: 2, failed: 1 });
    const failed = (await items(id)).filter((i) => i.error);
    expect(failed).toEqual([expect.objectContaining({ error: 'VIII A is full (1 seats).' })]);
  });

  test('after making room, a retry finishes the rest without touching the others', async () => {
    const id = await approvedRun();
    await t.db.section.update({ where: { id: targetA }, data: { capacity: 1 } });
    await t.db.promotionItem.updateMany({ where: { promotionRunId: id, enrollmentId: s.enrollment[s.zoya]! }, data: { targetSectionId: targetA } });
    await closing();
    ok(await execute(id));
    await t.db.section.update({ where: { id: targetA }, data: { capacity: 2 } });
    expect((await execute(id)).body).toEqual({ status: 'EXECUTED', done: 3, failed: 0 });
    expect(await t.db.enrollment.count({ where: { academicYearId: nextYear } })).toBe(3);
  });

  test('a student marked as graduating becomes GRADUATED, with a status record', async () => {
    const { id } = ok(await create());
    ok(await set(id, (await itemOf(id, 'Kiran')).id, { outcome: 'GRADUATE' }));
    ok(await submit(id));
    await s.approve('PROMOTION');
    await closing();
    ok(await execute(id));
    expect((await t.db.student.findUniqueOrThrow({ where: { id: s.kiran } })).status).toBe('GRADUATED');
    expect(await t.db.studentStatusEvent.count({ where: { studentId: s.kiran, toStatus: 'GRADUATED' } })).toBe(1);
  });

  test('students on hold are left exactly as they are', async () => {
    await annual(s.kiran, 'PASS');
    const { id } = ok(await create());
    ok(await submit(id));
    await s.approve('PROMOTION');
    await closing();
    expect((await execute(id)).body).toEqual({ status: 'EXECUTED', done: 1, failed: 0 });
    expect(await t.db.enrollment.count({ where: { studentId: s.zoya, status: 'ACTIVE', academicYearId: s.yearId } })).toBe(1);
  });
});

describe('changing over to the new year', () => {
  const rollover = (c = s.principal, over: object = {}) => c.post('/academic-years/rollover').send({ fromYearId: s.yearId, toYearId: nextYear, ...over });

  test('closes one year and opens the other in a single step', async () => {
    const id = await approvedRun();
    await closing();
    ok(await execute(id));
    expect((await rollover()).status).toBe(200);
    const years = (await s.admin.get('/academic-years')).body.items;
    expect(years.map((y: { name: string; status: string }) => [y.name, y.status])).toEqual([['next', 'ACTIVE'], ['current', 'CLOSED']]);
  });

  test('is refused while students have not been moved, and says how many', async () => {
    await closing();
    const res = await rollover();
    expect(res.body.error.code).toBe('STUDENTS_NOT_PROMOTED');
    expect(res.body.error.message).toContain('3 students');
  });

  test('the Principal can go ahead anyway, with a reason', async () => {
    await closing();
    expect((await rollover(s.principal, { overrideReason: 'Re-exam results are due in June' })).status).toBe(200);
    expect(await t.db.auditEvent.count({ where: { action: 'academic_year.rollover', reason: 'Re-exam results are due in June' } })).toBe(1);
  });

  test('is the Principal\'s decision, not the Vice Principal\'s', async () => {
    await closing();
    expect((await rollover(s.vp)).status).toBe(403);
  });
});
