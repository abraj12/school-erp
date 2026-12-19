import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

const nextYear = async () =>
  ok(await s.admin.post('/academic-years').send({ name: 'next', startsOn: '2099-04-01', endsOn: '2100-03-31' })).id as string;

describe('copying a year\'s structure into a new year', () => {
  test('sections and the subjects each class studies are copied; students and teachers are not', async () => {
    ok(await s.vp.post('/class-subjects').send({ academicYearId: s.yearId, classId: s.classId, subjectId: s.math }));
    const target = await nextYear();

    const res = await s.admin.post(`/academic-years/${target}/clone`).send({ fromYearId: s.yearId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sectionsCopied: 2, subjectsCopied: 1, skipped: 0 });

    const sections = await t.db.section.findMany({ where: { academicYearId: target }, orderBy: { name: 'asc' } });
    expect(sections.map((x) => [x.name, x.capacity, x.classId, x.classTeacherId])).toEqual([
      ['A', 40, s.classId, null],
      ['B', 40, s.classId, null],
    ]);
    expect(await t.db.enrollment.count({ where: { academicYearId: target } })).toBe(0);
    expect(await t.db.classSubject.count({ where: { academicYearId: target } })).toBe(1);
    expect(await t.db.auditEvent.count({ where: { action: 'academic_year.cloned' } })).toBe(1);
  });

  test('running it twice does not duplicate anything; what is already there is skipped', async () => {
    const target = await nextYear();
    await s.admin.post(`/academic-years/${target}/clone`).send({ fromYearId: s.yearId });
    const again = await s.admin.post(`/academic-years/${target}/clone`).send({ fromYearId: s.yearId });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ sectionsCopied: 0, skipped: 2 });
    expect(await t.db.section.count({ where: { academicYearId: target } })).toBe(2);
  });

  test('a closed year cannot be the target, and a year cannot be copied into itself', async () => {
    const target = await nextYear();
    expect((await s.admin.post(`/academic-years/${s.yearId}/clone`).send({ fromYearId: s.yearId })).status).toBe(422);
    for (const to of ['ACTIVE', 'CLOSING', 'CLOSED']) {
      await t.db.academicYear.update({ where: { id: target }, data: { status: to as 'ACTIVE' } });
    }
    const res = await s.admin.post(`/academic-years/${target}/clone`).send({ fromYearId: s.yearId });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('YEAR_CLOSED');
  });

  test('only people who manage academic years can copy', async () => {
    const target = await nextYear();
    expect((await s.meera.post(`/academic-years/${target}/clone`).send({ fromYearId: s.yearId })).status).toBe(403);
  });
});

describe('the checklist before a year is closed', () => {
  test('students not yet promoted and unpaid invoices are listed as open', async () => {
    const res = await s.admin.get(`/academic-years/${s.yearId}/close-checklist`);
    expect(res.status).toBe(200);
    const by = Object.fromEntries((res.body.items as { key: string; open: number }[]).map((i) => [i.key, i.open]));
    expect(by.unpromoted).toBe(3);
    expect(by.unpaidInvoices).toBe(0);
    expect(res.body.ready).toBe(false);
  });

  test('a year with nothing open is ready to close', async () => {
    const target = await nextYear();
    const res = await s.admin.get(`/academic-years/${target}/close-checklist`);
    expect(res.body.ready).toBe(true);
  });

  test('an unknown year is not found, and teachers cannot see the checklist', async () => {
    expect((await s.admin.get('/academic-years/00000000-0000-4000-8000-000000000000/close-checklist')).status).toBe(404);
    expect((await s.meera.get(`/academic-years/${s.yearId}/close-checklist`)).status).toBe(403);
  });
});
