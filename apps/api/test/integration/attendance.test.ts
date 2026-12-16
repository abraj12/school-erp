import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let vp: Client;
let teacher: Client;
let hr: Client;
let teacherUserId: string;
let employeeId: string;
let subjectId: string;
let departmentId: string;
let yearId: string;
let mine: string;
let other: string;
let enrolled: string[];
let otherEnrolled: string;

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
  await t.createUser('hr@school.test', ['HR_MANAGER']);
  teacherUserId = (await t.createUser('teacher@school.test', ['TEACHER'])).id;
  admin = await signIn(t, 'admin@school.test');
  vp = await signIn(t, 'vp@school.test');
  hr = await signIn(t, 'hr@school.test');
  teacher = await signIn(t, 'teacher@school.test');

  departmentId = ok(await hr.post('/departments').send({ name: 'Mathematics', kind: 'ACADEMIC' })).id;
  employeeId = ok(await hr.post('/employees').send({
    userId: teacherUserId, firstName: 'Meera', lastName: 'Iyer', departmentId,
    designation: 'TGT Mathematics', category: 'TEACHING', employment: 'PERMANENT', joinedOn: day(-400),
  })).id;
  subjectId = ok(await vp.post('/subjects').send({ code: 'MATH', name: 'Mathematics', kind: 'THEORY' })).id;

  yearId = ok(await admin.post('/academic-years').send({ name: 'current', startsOn: day(-120), endsOn: day(200) })).id;
  await t.db.sessionConfig.update({ where: { academicYearId: yearId }, data: { weeklyOff: [] } });
  const classId = ok(await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).id;
  mine = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 40 })).id;
  other = ok(await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'B', capacity: 40 })).id;
  const ids: string[] = [];
  for (const firstName of ['Kiran', 'Divya', 'Zoya']) {
    ids.push(ok(await admin.post('/students').send({ firstName, admittedOn: day(-100) })).id);
  }
  ok(await admin.post('/sections/allocations').send({ sectionId: mine, studentIds: ids.slice(0, 2), joinedOn: day(-90) }));
  ok(await admin.post('/sections/allocations').send({ sectionId: other, studentIds: ids.slice(2), joinedOn: day(-90) }));
  enrolled = (await t.db.enrollment.findMany({ where: { sectionId: mine }, orderBy: { id: 'asc' } })).map((e) => e.id);
  otherEnrolled = (await t.db.enrollment.findFirstOrThrow({ where: { sectionId: other } })).id;
  ok(await vp.post('/teaching-assignments').send({ employeeId, sectionId: mine, subjectId, validFrom: day(-60) }));
});

const open = (c: Client, sectionId = mine, date = today) => c.post('/attendance/registers').send({ sectionId, date });
const mark = (c: Client, id: string, statuses: string[] = ['PRESENT', 'ABSENT']) =>
  c.put(`/attendance/registers/${id}/records`).send({ records: statuses.map((status, i) => ({ enrollmentId: enrolled[i], status })) });
const submitted = async () => {
  const id = ok(await open(teacher)).id as string;
  ok(await mark(teacher, id));
  ok(await teacher.post(`/attendance/registers/${id}/submit`));
  return id;
};

describe('staff and departments', () => {
  test('an employee gets a system-generated code and is attached to the given user account', async () => {
    const e = await t.db.employee.findUniqueOrThrow({ where: { id: employeeId }, include: { person: { include: { user: true } } } });
    expect(e.employeeCode).toBe('EMP-00001');
    expect(e.person.user?.id).toBe(teacherUserId);
  });

  test('one user account cannot back two employee records', async () => {
    const res = await hr.post('/employees').send({ userId: teacherUserId, firstName: 'Again', departmentId, designation: 'x', category: 'TEACHING', employment: 'CONTRACT', joinedOn: today });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_AN_EMPLOYEE');
  });

  test('a teacher cannot create employees or departments', async () => {
    expect((await teacher.post('/departments').send({ name: 'Science', kind: 'ACADEMIC' })).status).toBe(403);
    expect((await teacher.get('/employees')).status).toBe(403);
  });

  test('HR sees the staff list', async () => {
    expect((await hr.get('/employees')).body.items).toEqual([
      expect.objectContaining({ employeeCode: 'EMP-00001', firstName: 'Meera', department: 'Mathematics', status: 'ACTIVE' }),
    ]);
  });
});

describe('teaching assignments', () => {
  test('are listed with teacher, class and subject', async () => {
    expect((await vp.get('/teaching-assignments')).body.items).toEqual([
      expect.objectContaining({ teacher: 'Meera Iyer', class: 'VII', section: 'A', subject: 'Mathematics', validUntil: null }),
    ]);
  });

  test.each(['EXITED', 'SUSPENDED'] as const)('cannot go to an employee who is %s', async (status) => {
    await t.db.employee.update({ where: { id: employeeId }, data: { status } });
    const res = await vp.post('/teaching-assignments').send({ employeeId, sectionId: other, subjectId, validFrom: today });
    expect(res.body.error.code).toBe('EMPLOYEE_NOT_ELIGIBLE');
  });

  test('cannot go to non-teaching staff', async () => {
    await t.db.employee.update({ where: { id: employeeId }, data: { category: 'SUPPORT' } });
    const res = await vp.post('/teaching-assignments').send({ employeeId, sectionId: other, subjectId, validFrom: today });
    expect(res.body.error.code).toBe('EMPLOYEE_NOT_ELIGIBLE');
  });
});

describe('which sections a caller can take attendance for', () => {
  const names = async (c: Client) => (await c.get(`/attendance/sections?date=${today}`)).body.items.map((s: { section: string }) => s.section);

  test('a teacher sees only assigned sections', async () => {
    expect(await names(teacher)).toEqual(['A']);
  });
  test('the vice principal sees all', async () => {
    expect(await names(vp)).toEqual(['A', 'B']);
  });
  test('a teacher with no employee record sees none', async () => {
    await t.createUser('new@school.test', ['TEACHER']);
    expect(await names(await signIn(t, 'new@school.test'))).toEqual([]);
  });
  test('an assignment that ended yesterday gives nothing today', async () => {
    await t.db.teachingAssignment.updateMany({ data: { validUntil: new Date(day(-1)) } });
    expect(await names(teacher)).toEqual([]);
  });
  test('an assignment that starts tomorrow gives nothing today', async () => {
    await t.db.teachingAssignment.updateMany({ data: { validFrom: new Date(day(1)) } });
    expect(await names(teacher)).toEqual([]);
  });
  test('an exited teacher loses access even if nobody ended the assignment', async () => {
    await t.db.employee.update({ where: { id: employeeId }, data: { status: 'EXITED' } });
    expect(await names(teacher)).toEqual([]);
  });
});

describe('marking', () => {
  test('opening a register lists the enrolled students, unmarked', async () => {
    const res = await open(teacher);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'OPEN', date: today });
    expect(res.body.students).toEqual([
      expect.objectContaining({ firstName: 'Divya', status: null }),
      expect.objectContaining({ firstName: 'Kiran', status: null }),
    ]);
  });

  test('opening twice, even at once, gives the same register', async () => {
    const [a, b] = await Promise.all([open(teacher), open(teacher)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.id).toBe(b.body.id);
  });

  test('a teacher gets 404 for a section they do not teach', async () => {
    expect((await open(teacher, other)).status).toBe(404);
  });

  test('a teacher gets 404 for another section register by id', async () => {
    const id = ok(await open(vp, other)).id;
    expect((await teacher.get(`/attendance/registers/${id}`)).status).toBe(404);
    expect((await mark(teacher, id)).status).toBe(404);
    expect((await teacher.post(`/attendance/registers/${id}/submit`)).status).toBe(404);
  });

  test('the administrator can read a register but not mark it', async () => {
    const id = ok(await open(teacher)).id;
    expect((await admin.get(`/attendance/registers/${id}`)).status).toBe(200);
    expect((await mark(admin, id)).status).toBe(403);
  });

  test('attendance cannot be taken for a future date', async () => {
    expect((await open(teacher, mine, day(1))).body.error.code).toBe('FUTURE_DATE');
  });

  test('attendance cannot be taken on a weekly off', async () => {
    const weekday = new Date(today).getUTCDay();
    await t.db.sessionConfig.update({ where: { academicYearId: yearId }, data: { weeklyOff: [weekday] } });
    expect((await open(teacher)).body.error.code).toBe('NOT_A_WORKING_DAY');
  });

  test('attendance cannot be taken outside the academic year', async () => {
    expect((await open(vp, mine, day(-130))).body.error.code).toBe('OUTSIDE_ACADEMIC_YEAR');
  });

  test('replaying the same bulk save leaves one record per student', async () => {
    const id = ok(await open(teacher)).id;
    ok(await mark(teacher, id));
    ok(await mark(teacher, id));
    expect(await t.db.attendanceRecord.count()).toBe(2);
  });

  test('a student from another section cannot be slipped into the register', async () => {
    const id = ok(await open(teacher)).id;
    const res = await teacher.put(`/attendance/registers/${id}/records`).send({ records: [{ enrollmentId: otherEnrolled, status: 'PRESENT' }] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOT_IN_REGISTER');
    expect(await t.db.attendanceRecord.count()).toBe(0);
  });

  test('a register cannot be submitted while a student is unmarked', async () => {
    const id = ok(await open(teacher)).id;
    ok(await mark(teacher, id, ['PRESENT']));
    const res = await teacher.post(`/attendance/registers/${id}/submit`);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('UNMARKED_STUDENTS');
  });

  test('a fully marked register is submitted', async () => {
    const id = await submitted();
    expect((await teacher.get(`/attendance/registers/${id}`)).body.status).toBe('SUBMITTED');
  });
});

describe('locking and corrections', () => {

  test('a submitted register can still be amended before the lock time', async () => {
    const id = await submitted();
    expect((await mark(teacher, id, ['PRESENT', 'LATE'])).status).toBe(200);
  });

  test('after the lock time the teacher cannot change it', async () => {
    const id = await submitted();
    await t.db.attendanceRegister.update({ where: { id }, data: { submittedAt: new Date(Date.now() - 72 * 3_600_000) } });
    const res = await mark(teacher, id, ['PRESENT', 'PRESENT']);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('REGISTER_LOCKED');
  });

  test('a locked register reports itself as LOCKED', async () => {
    const id = await submitted();
    await t.db.attendanceRegister.update({ where: { id }, data: { submittedAt: new Date(Date.now() - 72 * 3_600_000) } });
    expect((await admin.get(`/attendance/registers/${id}`)).body.status).toBe('LOCKED');
  });

  test('the vice principal corrects a locked record with a reason, and it is audited', async () => {
    const id = await submitted();
    await t.db.attendanceRegister.update({ where: { id }, data: { submittedAt: new Date(Date.now() - 72 * 3_600_000) } });
    const rec = await t.db.attendanceRecord.findFirstOrThrow({ where: { status: 'ABSENT' } });
    const res = await vp.post(`/attendance/records/${rec.id}/corrections`).send({ status: 'PRESENT', reason: 'Was at a district competition' });
    expect(res.status).toBe(200);
    const ev = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'attendance.corrected' } });
    expect(ev.reason).toBe('Was at a district competition');
    expect(ev.before).toMatchObject({ status: 'ABSENT' });
    expect(ev.after).toMatchObject({ status: 'PRESENT' });
  });

  test('a correction without a reason is refused', async () => {
    await submitted();
    const rec = await t.db.attendanceRecord.findFirstOrThrow();
    expect((await vp.post(`/attendance/records/${rec.id}/corrections`).send({ status: 'PRESENT' })).status).toBe(400);
  });

  test('a teacher cannot use the correction endpoint', async () => {
    await submitted();
    const rec = await t.db.attendanceRecord.findFirstOrThrow();
    expect((await teacher.post(`/attendance/records/${rec.id}/corrections`).send({ status: 'PRESENT', reason: 'please' })).status).toBe(403);
  });

});
