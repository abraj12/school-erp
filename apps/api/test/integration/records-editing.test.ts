/** Batch 1 of the remaining work: class teachers, roll numbers, staff and subject editing, department heads, student export. */
import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
}, 120_000);

describe('class teacher', () => {
  const set = (classTeacherId: string | null) => s.admin.patch(`/sections/${s.a}`).send({ classTeacherId });
  const sectionA = async () => (await s.admin.get(`/sections?academicYearId=${s.yearId}`)).body.items.find((x: { id: string }) => x.id === s.a);

  test('a section starts without one', async () => {
    expect((await sectionA()).classTeacher).toBeNull();
  });

  test('a teacher can be made class teacher', async () => {
    expect((await set(s.meeraId)).status).toBe(200);
    expect((await sectionA()).classTeacher).toEqual({ id: s.meeraId, name: 'Meera' });
  });

  test('and taken off again', async () => {
    ok(await set(s.meeraId));
    ok(await set(null));
    expect((await sectionA()).classTeacher).toBeNull();
  });

  test('changing the seats leaves the class teacher alone', async () => {
    ok(await set(s.meeraId));
    ok(await s.admin.patch(`/sections/${s.a}`).send({ capacity: 35 }));
    expect((await sectionA()).classTeacher?.id).toBe(s.meeraId);
  });

  test('someone who has left cannot be one', async () => {
    await t.db.employee.update({ where: { id: s.meeraId }, data: { status: 'EXITED' } });
    expect((await set(s.meeraId)).body.error.code).toBe('NOT_A_TEACHER');
  });

  test('non-teaching staff cannot be one', async () => {
    await t.db.employee.update({ where: { id: s.meeraId }, data: { category: 'SUPPORT' } });
    expect((await set(s.meeraId)).body.error.code).toBe('NOT_A_TEACHER');
  });

  test('a teacher cannot appoint themselves', async () => {
    expect((await s.meera.patch(`/sections/${s.a}`).send({ classTeacherId: s.meeraId })).status).toBe(403);
  });
});

describe('roll numbers', () => {
  const number = (as = s.admin, section = s.a) => as.post(`/sections/${section}/roll-numbers`);
  const rolls = async () =>
    (await t.db.enrollment.findMany({ where: { sectionId: s.a, status: 'ACTIVE' }, orderBy: { rollNo: 'asc' }, include: { student: { include: { person: true } } } }))
      .map((e) => [e.rollNo, e.student.person.firstName]);

  test('students are numbered in alphabetical order', async () => {
    expect((await number()).body).toEqual({ numbered: 2 });
    expect(await rolls()).toEqual([[1, 'Divya'], [2, 'Kiran']]);
  });

  test('numbering again after a newcomer re-does the whole class', async () => {
    ok(await number());
    const id = ok(await s.admin.post('/students').send({ firstName: 'Aarav', admittedOn: day(-10) })).id;
    ok(await s.admin.post('/sections/allocations').send({ sectionId: s.a, studentIds: [id], joinedOn: day(-5) }));
    ok(await number());
    expect(await rolls()).toEqual([[1, 'Aarav'], [2, 'Divya'], [3, 'Kiran']]);
  });

  test('other sections are untouched', async () => {
    ok(await number());
    expect((await t.db.enrollment.findFirstOrThrow({ where: { studentId: s.zoya } })).rollNo).toBeNull();
  });

  test('the roll number shows on the student profile', async () => {
    ok(await number());
    expect((await s.admin.get(`/students/${s.kiran}`)).body.enrollments[0].rollNo).toBe(2);
  });

  test('a closed year cannot be renumbered', async () => {
    await t.db.academicYear.update({ where: { id: s.yearId }, data: { status: 'CLOSED' } });
    expect((await number()).body.error.code).toBe('YEAR_CLOSED');
  });

  test('a teacher cannot renumber', async () => {
    expect((await number(s.meera)).status).toBe(403);
  });

  test('is in the audit log', async () => {
    ok(await number());
    expect(await t.db.auditEvent.count({ where: { action: 'section.roll_numbers_assigned', entityId: s.a } })).toBe(1);
  });
});

describe('editing a staff member', () => {
  const edit = (body: object, as = s.admin, id = s.meeraId) => as.patch(`/employees/${id}`).send(body);

  test('details are changed', async () => {
    expect((await edit({ lastName: 'Iyer', designation: 'PGT' })).status).toBe(200);
    expect((await s.admin.get('/employees')).body.items.find((e: { id: string }) => e.id === s.meeraId)).toMatchObject({ firstName: 'Meera', lastName: 'Iyer', designation: 'PGT' });
  });

  test('a last name can be cleared', async () => {
    ok(await edit({ lastName: 'Iyer' }));
    ok(await edit({ lastName: null }));
    expect((await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId }, include: { person: true } })).person.lastName).toBeNull();
  });

  test('the status cannot be changed this way', async () => {
    await edit({ status: 'EXITED', designation: 'PGT' });
    expect((await t.db.employee.findUniqueOrThrow({ where: { id: s.meeraId } })).status).toBe('ACTIVE');
  });

  test('a department that does not exist is refused', async () => {
    expect((await edit({ departmentId: '0190a000-0000-7000-8000-000000000000' })).status).toBe(404);
  });

  test('a staff member who does not exist is a 404', async () => {
    expect((await edit({ designation: 'x' }, s.admin, '0190a000-0000-7000-8000-000000000000')).status).toBe(404);
  });

  test('a teacher cannot edit staff records', async () => {
    expect((await edit({ designation: 'Principal' }, s.meera)).status).toBe(403);
  });

  test('is in the audit log', async () => {
    ok(await edit({ designation: 'PGT' }));
    expect(await t.db.auditEvent.count({ where: { action: 'employee.updated', entityId: s.meeraId } })).toBe(1);
  });
});

describe('subjects', () => {
  const codes = async (query = '') => (await s.vp.get(`/subjects${query}`)).body.items.map((x: { code: string }) => x.code).sort();

  test('a subject can be renamed', async () => {
    expect((await s.vp.patch(`/subjects/${s.math}`).send({ name: 'Maths' })).status).toBe(200);
    expect((await t.db.subject.findUniqueOrThrow({ where: { id: s.math } })).name).toBe('Maths');
  });

  test('an archived subject drops out of the list', async () => {
    ok(await s.vp.patch(`/subjects/${s.math}`).send({ archived: true }));
    expect(await codes()).toEqual(['SCI']);
  });

  test('but is still there when asked for', async () => {
    ok(await s.vp.patch(`/subjects/${s.math}`).send({ archived: true }));
    expect(await codes('?includeArchived=true')).toEqual(['MATH', 'SCI']);
  });

  test('and can be brought back', async () => {
    ok(await s.vp.patch(`/subjects/${s.math}`).send({ archived: true }));
    ok(await s.vp.patch(`/subjects/${s.math}`).send({ archived: false }));
    expect(await codes()).toEqual(['MATH', 'SCI']);
  });

  test('a teacher cannot change subjects', async () => {
    expect((await s.meera.patch(`/subjects/${s.math}`).send({ name: 'x' })).status).toBe(403);
  });
});

describe('department heads', () => {
  let id: string;
  beforeEach(async () => {
    id = (await t.db.department.findFirstOrThrow()).id;
  });
  const set = (body: object, as = s.admin) => as.patch(`/departments/${id}`).send(body);
  const head = async () => (await s.admin.get('/departments')).body.items[0].head;

  test('a department starts without a head', async () => {
    expect(await head()).toBeNull();
  });

  test('a staff member can be made head', async () => {
    expect((await set({ headId: s.meeraId })).status).toBe(200);
    expect(await head()).toEqual({ id: s.meeraId, name: 'Meera' });
  });

  test('and removed', async () => {
    ok(await set({ headId: s.meeraId }));
    ok(await set({ headId: null }));
    expect(await head()).toBeNull();
  });

  test('someone who has left cannot be head', async () => {
    await t.db.employee.update({ where: { id: s.meeraId }, data: { status: 'EXITED' } });
    expect((await set({ headId: s.meeraId })).body.error.code).toBe('NOT_ON_STAFF');
  });

  test('a teacher cannot appoint a head', async () => {
    expect((await set({ headId: s.meeraId }, s.meera)).status).toBe(403);
  });
});

describe('exporting the student list', () => {
  const csv = (as = s.admin) => as.get('/students/export.csv');

  test('one row per student, with class and roll number', async () => {
    ok(await s.admin.post(`/sections/${s.a}/roll-numbers`));
    const res = await csv();
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe('Admission number,First name,Last name,Class,Section,Roll number,Gender,Date of birth,Status');
    expect(lines).toHaveLength(4);
    expect(lines.find((l) => l.includes('Kiran'))).toMatch(/,Kiran,,VII,A,2,/);
  });

  test('a name that a spreadsheet would run as a formula is defused', async () => {
    const person = (await t.db.student.findUniqueOrThrow({ where: { id: s.kiran } })).personId;
    await t.db.person.update({ where: { id: person }, data: { firstName: '=HYPERLINK("http://bad")' } });
    expect((await csv()).text).toContain(`"'=HYPERLINK(""http://bad"")"`);
  });

  test('a teacher without school-wide student access cannot export', async () => {
    expect((await csv(s.meera)).status).toBe(403);
  });

  test('is in the audit log', async () => {
    await csv();
    expect(await t.db.auditEvent.count({ where: { action: 'students.exported' } })).toBe(1);
  });
});
