import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, day, ok, today, weekdayOf, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let templateId: string;
let p1: string;
let p2: string;
let recess: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  templateId = ok(await s.vp.post('/period-templates').send({
    academicYearId: s.yearId, name: 'Middle school', days: [0, 1, 2, 3, 4, 5, 6],
    periods: [
      { startsAt: '08:30', endsAt: '09:15' },
      { startsAt: '09:15', endsAt: '10:00' },
      { startsAt: '10:00', endsAt: '10:20', isBreak: true },
    ],
  })).id;
  const tpl = (await s.vp.get(`/period-templates?academicYearId=${s.yearId}`)).body.items[0];
  [p1, p2, recess] = tpl.periods.map((p: { id: string }) => p.id);
});

const wd = weekdayOf(today);
type Slot = { weekday: number; periodId: string; subjectId: string; employeeId: string; roomId?: string };
const draft = (sectionId: string, slots: Slot[], effectiveFrom = today) =>
  s.vp.post('/timetables').send({ sectionId, periodTemplateId: templateId, effectiveFrom, slots });
const mathP1 = (): Slot => ({ weekday: wd, periodId: p1, subjectId: s.math, employeeId: s.meeraId });
const sciP1 = (): Slot => ({ weekday: wd, periodId: p1, subjectId: s.science, employeeId: s.arunId });
const submit = (id: string) => s.vp.post(`/timetables/${id}/submit`);
async function publish(sectionId: string, slots: Slot[], effectiveFrom = today) {
  const { id } = ok(await draft(sectionId, slots, effectiveFrom));
  ok(await submit(id));
  await s.approve('TIMETABLE');
  return id as string;
}

describe('bell schedules', () => {
  test('periods are numbered in the order given', async () => {
    expect((await s.meera.get(`/period-templates?academicYearId=${s.yearId}`)).body.items[0].periods).toEqual([
      expect.objectContaining({ sequence: 1, startsAt: '08:30', isBreak: false }),
      expect.objectContaining({ sequence: 2, startsAt: '09:15', isBreak: false }),
      expect.objectContaining({ sequence: 3, startsAt: '10:00', isBreak: true }),
    ]);
  });

  test.each([
    ['periods that overlap', [{ startsAt: '08:30', endsAt: '09:15' }, { startsAt: '09:00', endsAt: '10:00' }]],
    ['a period that ends before it starts', [{ startsAt: '09:15', endsAt: '08:30' }]],
    ['a time that does not exist', [{ startsAt: '25:00', endsAt: '26:00' }]],
  ])('%s are refused', async (_n, periods) => {
    expect((await s.vp.post('/period-templates').send({ academicYearId: s.yearId, name: 'Bad', days: [1], periods })).status).toBe(400);
  });

  test('a teacher cannot create one', async () => {
    expect((await s.meera.post('/period-templates').send({ academicYearId: s.yearId, name: 'X', days: [1], periods: [{ startsAt: '08:00', endsAt: '09:00' }] })).status).toBe(403);
  });
});

describe('checking a timetable', () => {
  const problems = async (id: string) => (await s.vp.get(`/timetables/${id}/problems`)).body.items as string[];

  test('a clean draft has none', async () => {
    expect(await problems(ok(await draft(s.a, [mathP1()])).id)).toEqual([]);
  });

  test('a teacher who is not assigned that subject in that section is named', async () => {
    const id = ok(await draft(s.a, [{ ...mathP1(), employeeId: s.arunId }])).id;
    expect(await problems(id)).toEqual(['Arun is not assigned to teach Mathematics to VII A.']);
  });

  test('a lesson placed in the break is refused', async () => {
    const id = ok(await draft(s.a, [{ ...mathP1(), periodId: recess }])).id;
    expect((await problems(id))[0]).toMatch(/is a break/);
  });

  test('a teacher already booked in another published timetable is a clash, and both are named', async () => {
    ok(await s.vp.post('/teaching-assignments').send({ employeeId: s.meeraId, sectionId: s.b, subjectId: s.math, validFrom: day(-60) }));
    await publish(s.a, [mathP1()]);
    const id = ok(await draft(s.b, [mathP1()])).id;
    expect(await problems(id)).toEqual([expect.stringMatching(/^Meera is already teaching VII A on \w+ in period 1\.$/)]);
  });

  test('a room already in use is a clash', async () => {
    const building = ok(await s.admin.post('/buildings').send({ code: 'M', name: 'Main', kind: 'ACADEMIC' }));
    const roomId = ok(await s.admin.post('/rooms').send({ buildingId: building.id, code: 'L1', name: 'Lab 1', floor: 0, kind: 'LAB', capacity: 40 })).id;
    await publish(s.a, [{ ...mathP1(), roomId }]);
    const id = ok(await draft(s.b, [{ ...sciP1(), roomId }])).id;
    expect(await problems(id)).toEqual([expect.stringMatching(/^Lab 1 is already used by VII A/)]);
  });

  test('replacing a section\'s own timetable is not a clash with itself', async () => {
    await publish(s.a, [mathP1()]);
    expect(await problems(ok(await draft(s.a, [mathP1()], day(7))).id)).toEqual([]);
  });

  test('two lessons for the section in one period cannot even be saved', async () => {
    expect((await draft(s.a, [mathP1(), mathP1()])).status).toBe(400);
  });
});

describe('publishing', () => {
  test('a timetable with problems cannot be sent for approval', async () => {
    const id = ok(await draft(s.a, [{ ...mathP1(), employeeId: s.arunId }])).id;
    const res = await submit(id);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TIMETABLE_HAS_PROBLEMS');
  });

  test('a start date in the past cannot be sent', async () => {
    expect((await submit(ok(await draft(s.a, [mathP1()], day(-1))).id)).body.error.code).toBe('EFFECTIVE_DATE_PASSED');
  });

  test('nobody sees it until the Principal approves', async () => {
    ok(await submit(ok(await draft(s.a, [mathP1()])).id));
    expect((await s.meera.get('/me/timetable')).body.items).toEqual([]);
    await s.approve('TIMETABLE');
    expect((await s.meera.get('/me/timetable')).body.items).toEqual([
      expect.objectContaining({ weekday: wd, startsAt: '08:30', subject: 'Mathematics', class: 'VII', section: 'A' }),
    ]);
  });

  test('two drafts that clash with each other: the second approval fails on a fresh check', async () => {
    ok(await s.vp.post('/teaching-assignments').send({ employeeId: s.meeraId, sectionId: s.b, subjectId: s.math, validFrom: day(-60) }));
    ok(await submit(ok(await draft(s.a, [mathP1()])).id));
    ok(await submit(ok(await draft(s.b, [mathP1()])).id));
    const items = (await s.principal.get('/me/approvals')).body.items as { id: string }[];
    const decide = (id: string) => s.principal.post(`/approval-requests/${id}/decisions`).send({ decision: 'APPROVE' });
    const res = await Promise.all(items.map((i) => decide(i.id)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(await t.db.timetable.count({ where: { status: 'PUBLISHED' } })).toBe(1);
  });

  test('a new version takes over from its start date and the old one is kept', async () => {
    const first = await publish(s.a, [mathP1()]);
    await publish(s.a, [{ ...mathP1(), periodId: p2 }], day(7));
    const rows = await t.db.timetable.findMany({ orderBy: { effectiveFrom: 'asc' } });
    expect(rows).toEqual([
      expect.objectContaining({ id: first, status: 'PUBLISHED', effectiveTo: new Date(day(6)) }),
      expect.objectContaining({ status: 'PUBLISHED', effectiveTo: null }),
    ]);
    expect((await s.meera.get('/me/timetable')).body.items[0].startsAt).toBe('08:30');
  });

  test('a new version from the same date supersedes the old one outright', async () => {
    await publish(s.a, [mathP1()]);
    await publish(s.a, [{ ...mathP1(), periodId: p2 }]);
    expect(await t.db.timetable.count({ where: { status: 'SUPERSEDED' } })).toBe(1);
    expect((await s.meera.get('/me/timetable')).body.items).toEqual([expect.objectContaining({ startsAt: '09:15' })]);
  });

  test('a refusal returns it to draft', async () => {
    ok(await submit(ok(await draft(s.a, [mathP1()])).id));
    const [r] = (await s.principal.get('/me/approvals')).body.items;
    ok(await s.principal.post(`/approval-requests/${r.id}/decisions`).send({ decision: 'REJECT', comment: 'Maths should not be first thing' }));
    expect((await t.db.timetable.findFirstOrThrow()).status).toBe('DRAFT');
  });
});

describe('a parent', () => {
  test('sees their child\'s section timetable and nobody else\'s', async () => {
    await publish(s.a, [mathP1()]);
    await publish(s.b, [sciP1()]);
    const parent = await s.parentOf(s.kiran, 'latha@example.test');
    expect((await parent.get(`/me/children/${s.kiran}/timetable`)).body.items).toEqual([expect.objectContaining({ subject: 'Mathematics', teacher: 'Meera' })]);
    expect((await parent.get(`/me/children/${s.zoya}/timetable`)).status).toBe(404);
  });
});

describe('substitution', () => {
  beforeEach(async () => {
    await publish(s.a, [mathP1(), { ...mathP1(), periodId: p2 }]);
    await publish(s.b, [sciP1()]);
  });
  const absent = (date = today) => s.vp.post('/substitutions').send({ employeeId: s.meeraId, date, reason: 'Fever' });
  const board = async (date = today) => (await s.vp.get(`/substitutions?date=${date}`)).body.items as { id: string; period: number; status: string }[];
  const byPeriod = async (n: number) => (await board()).find((x) => x.period === n)!.id;
  const assign = (id: string, employeeId: string) => s.vp.post(`/substitutions/${id}/assign`).send({ employeeId });
  const respond = (id: string, accept: boolean, c = s.arun) => c.post(`/substitutions/${id}/respond`).send({ accept });

  test('marking a teacher absent opens one slot to cover for each of their lessons that day', async () => {
    expect((await absent()).body).toEqual({ opened: 2 });
    expect(await board()).toEqual([
      expect.objectContaining({ period: 1, status: 'OPEN', absent: 'Meera', class: 'VII', section: 'A', subject: 'Mathematics' }),
      expect.objectContaining({ period: 2, status: 'OPEN' }),
    ]);
  });

  test('marking them absent twice opens nothing new', async () => {
    ok(await absent());
    expect((await absent()).body).toEqual({ opened: 0 });
  });

  test('a teacher with their own lesson in that period is not suggested', async () => {
    ok(await absent());
    expect((await s.vp.get(`/substitutions/${await byPeriod(1)}/suggestions`)).body.items).toEqual([]);
    expect((await s.vp.get(`/substitutions/${await byPeriod(2)}/suggestions`)).body.items).toEqual([expect.objectContaining({ employeeId: s.arunId, name: 'Arun' })]);
  });

  test('and cannot be assigned to it either', async () => {
    ok(await absent());
    expect((await assign(await byPeriod(1), s.arunId)).body.error.code).toBe('TEACHER_NOT_FREE');
  });

  test('the substitute is asked, and can accept', async () => {
    ok(await absent());
    const id = await byPeriod(2);
    expect((await assign(id, s.arunId)).status).toBe(200);
    expect((await s.arun.get('/me/substitutions')).body.items).toEqual([expect.objectContaining({ id, status: 'ASSIGNED', period: 2 })]);
    expect((await respond(id, true)).body.status).toBe('ACCEPTED');
  });

  test('only the person asked can answer', async () => {
    ok(await absent());
    const id = await byPeriod(2);
    ok(await assign(id, s.arunId));
    expect((await respond(id, true, s.meera)).status).toBe(404);
  });

  test('a decline puts it back on the board for someone else', async () => {
    ok(await absent());
    const id = await byPeriod(2);
    ok(await assign(id, s.arunId));
    expect((await respond(id, false)).body.status).toBe('DECLINED');
    expect((await assign(id, s.arunId)).status).toBe(200);
  });

  test('calling off the absence cancels what has not happened', async () => {
    ok(await absent());
    expect((await s.vp.post('/substitutions/cancel').send({ employeeId: s.meeraId, date: today })).body).toEqual({ cancelled: 2 });
  });

  describe('access to the class', () => {
    const open = (date = today) => s.arun.post('/attendance/registers').send({ sectionId: s.a, date });
    async function cover(accept: boolean) {
      ok(await absent());
      const id = await byPeriod(2);
      ok(await assign(id, s.arunId));
      if (accept) ok(await respond(id, true));
    }

    test('none before anyone asks', async () => {
      expect((await open()).status).toBe(404);
    });
    test('none until they accept', async () => {
      await cover(false);
      expect((await open()).status).toBe(404);
    });
    test('they can take attendance for that section on that date once they accept', async () => {
      await cover(true);
      expect((await open()).status).toBe(200);
    });
    test('but not for another date', async () => {
      await cover(true);
      expect((await open(day(-1))).status).toBe(404);
    });
    test('the section appears in their list for that date only', async () => {
      await cover(true);
      const names = async (date: string) => (await s.arun.get(`/attendance/sections?date=${date}`)).body.items.map((x: { section: string }) => x.section);
      expect(await names(today)).toEqual(['A', 'B']);
      expect(await names(day(-1))).toEqual(['B']);
    });
  });
});
