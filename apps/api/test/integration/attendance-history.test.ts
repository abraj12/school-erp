import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let vp: Client;
let teacher: Client;
let yearId: string;
let mine: string;
let other: string;
let kiran: string;
let zoya: string;
let kiranEnrollment: string;

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000);
const today = day(0);

function ok<T>(res: { status: number; body: T }): T {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('vp@school.test', ['VICE_PRINCIPAL']);
  const teacherUser = await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  vp = await signIn(t, 'vp@school.test');
  teacher = await signIn(t, 'teacher@school.test');

  const departmentId = ok(await admin.post('/departments').send({ name: 'Maths', kind: 'ACADEMIC' })).id;
  const employeeId = ok(await admin.post('/employees').send({
    userId: teacherUser.id, firstName: 'Meera', departmentId,
    designation: 'TGT', category: 'TEACHING', employment: 'PERMANENT', joinedOn: day(-400),
  })).id;
  const subjectId = ok(await vp.post('/subjects').send({ code: 'MATH', name: 'Mathematics', kind: 'THEORY' })).id;
  yearId = ok(await admin.post('/academic-years').send({ name: 'current', startsOn: day(-120), endsOn: day(200) })).id;
  ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [], leaveTreatment: 'EXCLUDED' }));
  const classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  mine = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  other = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'B', capacity: 40 })).id;
  kiran = ok(await admin.post('/students').send({ firstName: 'Kiran', admittedOn: day(-100) })).id;
  zoya = ok(await admin.post('/students').send({ firstName: 'Zoya', admittedOn: day(-100) })).id;
  // Kiran has been in section A for ten days, today included.
  ok(await admin.post('/sections/allocations').send({ sectionId: mine, studentIds: [kiran], joinedOn: day(-9) }));
  ok(await admin.post('/sections/allocations').send({ sectionId: other, studentIds: [zoya], joinedOn: day(-9) }));
  kiranEnrollment = (await t.db.enrollment.findFirstOrThrow({ where: { studentId: kiran } })).id;
  ok(await vp.post('/teaching-assignments').send({ employeeId, sectionId: mine, subjectId, validFrom: day(-60) }));
});

/** Takes and submits Kiran's register for one date, as the Vice Principal. */
async function took(offset: number, status: string, submit = true) {
  const r = ok(await vp.post('/attendance/registers').send({ sectionId: mine, date: day(offset) }));
  ok(await vp.put(`/attendance/registers/${r.id}/records`).send({ records: [{ enrollmentId: kiranEnrollment, status }] }));
  if (submit) ok(await vp.post(`/attendance/registers/${r.id}/submit`));
  return r.id as string;
}
const history = (c: Client = admin, id = kiran) => c.get(`/students/${id}/attendance?academicYearId=${yearId}`);

describe('attendance percentage', () => {
  test('counts present and late as attended, half day as half, over the working days since joining', async () => {
    const marks = ['PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'ABSENT'];
    for (const [i, status] of marks.entries()) await took(i - 9, status);
    expect((await history()).body).toMatchObject({
      workingDays: 10,
      unrecordedDays: 0,
      percent: 75,
      counts: { PRESENT: 6, LATE: 1, HALF_DAY: 1, ABSENT: 2, ON_LEAVE: 0, EXCUSED: 0 },
    });
  });

  test('a past working day with no register counts in the denominator and is reported', async () => {
    for (let i = -9; i <= -2; i++) await took(i, 'PRESENT');
    await took(0, 'PRESENT');
    expect((await history()).body).toMatchObject({ workingDays: 10, unrecordedDays: 1, percent: 90 });
  });

  test('today does not count against the student until its register is submitted', async () => {
    for (let i = -9; i <= -1; i++) await took(i, 'PRESENT');
    await took(0, 'ABSENT', false);
    expect((await history()).body).toMatchObject({ workingDays: 9, unrecordedDays: 0, percent: 100 });
  });

  test.each([
    ['EXCLUDED', 9, 100],
    ['ABSENT', 10, 90],
    ['PRESENT', 10, 100],
  ])('with leave treated as %s', async (leaveTreatment, workingDays, percent) => {
    ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [], leaveTreatment }));
    for (let i = -9; i <= -1; i++) await took(i, 'PRESENT');
    await took(0, 'ON_LEAVE');
    expect((await history()).body).toMatchObject({ workingDays, percent });
  });

  test('a holiday added afterwards changes the percentage', async () => {
    for (let i = -9; i <= 0; i++) await took(i, i === -5 ? 'ABSENT' : 'PRESENT');
    expect((await history()).body.percent).toBe(90);
    ok(await admin.post('/holidays').send({ academicYearId: yearId, kind: 'HOLIDAY', title: 'Cyclone', from: day(-5), to: day(-5), confirmVoid: true }));
    expect((await history()).body).toMatchObject({ workingDays: 9, percent: 100 });
  });

  test('is null before there is anything to divide by', async () => {
    const fresh = ok(await admin.post('/students').send({ firstName: 'New', admittedOn: today })).id;
    expect((await history(admin, fresh)).body).toMatchObject({ workingDays: 0, percent: null });
  });

  test('a section change keeps the earlier days', async () => {
    await took(-9, 'ABSENT');
    ok(await admin.put(`/academic-years/${yearId}/session-config`).send({ weeklyOff: [], leaveTreatment: 'EXCLUDED' }));
    ok(await vp.post(`/students/${kiran}/section-change`).send({ sectionId: other, effectiveOn: day(-4), reason: 'Balance sections' }));
    const res = await history();
    expect(res.body.workingDays).toBe(9);
    expect(res.body.counts.ABSENT).toBe(1);
  });
});

describe('who can see a student\'s attendance', () => {
  test('their teacher', async () => {
    expect((await history(teacher)).status).toBe(200);
  });
  test('not a teacher of another section', async () => {
    expect((await history(teacher, zoya)).status).toBe(404);
  });
  test('not someone without attendance.read', async () => {
    await t.createUser('lib@school.test', ['LIBRARIAN']);
    expect((await history(await signIn(t, 'lib@school.test'))).status).toBe(403);
  });
});

describe('office board', () => {
  const board = (c: Client = admin, date = today) => c.get(`/attendance/board?date=${date}`);

  test('shows which registers are in and which are not', async () => {
    await took(0, 'ABSENT');
    expect((await board()).body.items).toEqual([
      { sectionId: mine, class: 'VII', section: 'A', enrolled: 1, state: 'SUBMITTED', absent: 1 },
      { sectionId: other, class: 'VII', section: 'B', enrolled: 1, state: 'NOT_TAKEN', absent: 0 },
    ]);
  });

  test('says so when the date is a holiday', async () => {
    ok(await admin.post('/holidays').send({ academicYearId: yearId, kind: 'HOLIDAY', title: 'Founders day', from: today, to: today }));
    expect((await board()).body.items.map((x: { state: string }) => x.state)).toEqual(['NOT_A_SCHOOL_DAY', 'NOT_A_SCHOOL_DAY']);
  });

  test('is a school-wide view: a teacher cannot open it', async () => {
    expect((await board(teacher)).status).toBe(403);
  });
});

describe('registers that were never taken', () => {
  test('a teacher cannot start one once the lock window for that date has passed', async () => {
    const res = await teacher.post('/attendance/registers').send({ sectionId: mine, date: day(-5) });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('REGISTER_LOCKED');
    expect(await t.db.attendanceRegister.count()).toBe(0);
  });

  test('a teacher cannot keep filling in one that was opened and never submitted', async () => {
    const id = await took(-5, 'PRESENT', false);
    const res = await teacher.put(`/attendance/registers/${id}/records`).send({ records: [{ enrollmentId: kiranEnrollment, status: 'ABSENT' }] });
    expect(res.body.error.code).toBe('REGISTER_LOCKED');
    expect((await teacher.post(`/attendance/registers/${id}/submit`)).body.error.code).toBe('REGISTER_LOCKED');
  });

  test('a teacher can still open an old register to read it', async () => {
    const id = await took(-5, 'PRESENT');
    const res = await teacher.post('/attendance/registers').send({ sectionId: mine, date: day(-5) });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);
  });

  test('the Vice Principal can take it late', async () => {
    await took(-5, 'PRESENT');
    expect(await t.db.attendanceRegister.count({ where: { status: 'SUBMITTED' } })).toBe(1);
  });
});

describe('leave requests', () => {
  const ask = (c: Client = teacher, id = kiran, from = today, to = day(2)) =>
    c.post(`/students/${id}/leave-requests`).send({ from, to, reason: 'Family wedding' });
  const decide = (c: Client, id: string, decision: string) => c.post(`/leave-requests/${id}/decision`).send({ decision });

  test('a teacher records one for their student and it waits for a decision', async () => {
    const res = await ask();
    expect(res.status).toBe(201);
    expect((await admin.get(`/students/${kiran}/leave-requests`)).body.items).toEqual([
      expect.objectContaining({ from: today, to: day(2), reason: 'Family wedding', status: 'PENDING' }),
    ]);
  });

  test('not for a student in another section', async () => {
    expect((await ask(teacher, zoya)).status).toBe(404);
    expect((await teacher.get(`/students/${zoya}/leave-requests`)).status).toBe(404);
  });

  test('cannot be decided by id from outside the section', async () => {
    const { id } = ok(await ask(vp, zoya));
    expect((await decide(teacher, id, 'APPROVED')).status).toBe(404);
  });

  test('the end date cannot be before the start', async () => {
    expect((await ask(teacher, kiran, day(2), today)).status).toBe(400);
  });

  test('an approved leave is flagged on the register for the days it covers', async () => {
    const { id } = ok(await ask());
    ok(await decide(teacher, id, 'APPROVED'));
    const res = await teacher.post('/attendance/registers').send({ sectionId: mine, date: today });
    expect(res.body.students[0]).toMatchObject({ onLeave: true, status: null });
  });

  test.each(['REJECTED', 'CANCELLED'])('a %s leave is not flagged', async (decision) => {
    const { id } = ok(await ask());
    ok(await decide(teacher, id, decision));
    const res = await teacher.post('/attendance/registers').send({ sectionId: mine, date: today });
    expect(res.body.students[0].onLeave).toBe(false);
  });

  test('a decision is final, except that an approved leave can be cancelled', async () => {
    const { id } = ok(await ask());
    ok(await decide(teacher, id, 'APPROVED'));
    expect((await decide(teacher, id, 'REJECTED')).body.error.code).toBe('INVALID_TRANSITION');
    expect((await decide(teacher, id, 'CANCELLED')).status).toBe(200);
  });

  test('two people deciding at once: one wins', async () => {
    const { id } = ok(await ask());
    const codes = (await Promise.all([decide(teacher, id, 'APPROVED'), decide(vp, id, 'REJECTED')])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 422]);
  });
});
