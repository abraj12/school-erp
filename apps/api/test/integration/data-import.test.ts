import { startApp, type Ctx } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';

let t: Ctx;
let s: School;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
});

describe('students', () => {
  const row = (over: Record<string, string> = {}, n = 2) => ({
    row: n,
    values: {
      admissionNo: 'S-101', firstName: 'Aditi', lastName: 'Kulkarni', dateOfBirth: '14/06/2014', gender: 'Female', admittedOn: '2024-04-01',
      class: 'VII', section: 'A',
      guardian1Name: 'Prakash Kulkarni', guardian1Relation: 'Father', guardian1Phone: '98220 12345', guardian1Email: 'prakash@example.test',
      ...over,
    },
  });
  const run = (rows: object[], commit: boolean, c = s.admin) => c.post('/imports/students').send({ academicYearId: s.yearId, commit, rows });
  const problems = async (over: Record<string, string>) => ok(await run([row(over)], false)).problems as { row: number; column: string; message: string }[];
  const imported = () => t.db.student.findFirst({ where: { admissionNo: 'S-101' }, include: { person: true, enrollments: true, guardians: { include: { guardian: { include: { person: true } } } } } });

  describe('checking a file', () => {
    test('a good row is reported as ready, and nothing is saved', async () => {
      expect((await run([row()], false)).body).toEqual({ committed: false, toAdd: 1, alreadyHere: 0, problems: [] });
      expect(await imported()).toBeNull();
    });

    test.each<[string, Record<string, string>, string, RegExp]>([
      ['no admission number', { admissionNo: '' }, 'admissionNo', /required/i],
      ['no first name', { firstName: '  ' }, 'firstName', /required/i],
      ['no admission date', { admittedOn: '' }, 'admittedOn', /required/i],
      ['a date that does not exist', { dateOfBirth: '31/02/2014' }, 'dateOfBirth', /not a date/i],
      ['a birthday in the future', { dateOfBirth: day(30) }, 'dateOfBirth', /future/i],
      ['admitted in the future', { admittedOn: day(30) }, 'admittedOn', /future/i],
      ['a gender we cannot read', { gender: 'xyz' }, 'gender', /Male, Female/],
      ['a class that does not exist', { class: 'XV' }, 'section', /no section XV A/i],
      ['a section that does not exist', { section: 'Z' }, 'section', /no section VII Z/i],
      ['a class with no section', { section: '' }, 'section', /both/i],
      ['a phone number that is too short', { guardian1Phone: '12345' }, 'guardian1Phone', /phone/i],
      ['an email that is not one', { guardian1Email: 'prakash at home' }, 'guardian1Email', /email/i],
      ['a guardian with no relation', { guardian1Relation: '' }, 'guardian1Relation', /Father, Mother/],
      ['guardian details with no name', { guardian1Name: '' }, 'guardian1Name', /name/i],
    ])('%s', async (_name, over, column, message) => {
      expect(await problems(over)).toEqual([{ row: 2, column, message: expect.stringMatching(message) }]);
    });

    test('every problem in the file is reported at once, against the row it is on', async () => {
      const res = ok(await run([row(), row({ admissionNo: 'S-102', firstName: '' }, 3), row({ admissionNo: 'S-103', gender: 'xyz' }, 4)], false));
      expect(res.problems.map((p: { row: number }) => p.row)).toEqual([3, 4]);
    });

    test('the same admission number twice in one file', async () => {
      const res = ok(await run([row(), row({ firstName: 'Rohan' }, 3)], false));
      expect(res.problems).toEqual([{ row: 3, column: 'admissionNo', message: expect.stringContaining('row 2') }]);
    });

    test('more students than the section has seats', async () => {
      await t.db.section.update({ where: { id: s.a }, data: { capacity: 3 } });
      const res = ok(await run([row(), row({ admissionNo: 'S-102' }, 3)], false));
      expect(res.problems).toEqual([{ row: 3, column: 'section', message: expect.stringMatching(/VII A has 3 seats/) }]);
    });
  });

  describe('importing it', () => {
    test('creates the student with the school\'s own admission number', async () => {
      expect((await run([row()], true)).body).toEqual({ committed: true, toAdd: 1, alreadyHere: 0, problems: [] });
      expect(await imported()).toMatchObject({ admittedOn: new Date('2024-04-01'), person: { firstName: 'Aditi', lastName: 'Kulkarni', gender: 'FEMALE', dateOfBirth: new Date('2014-06-14') } });
    });

    test('puts them in their section', async () => {
      ok(await run([row()], true));
      expect((await imported())!.enrollments).toEqual([expect.objectContaining({ sectionId: s.a, academicYearId: s.yearId, status: 'ACTIVE' })]);
    });

    test('a student with no class yet is imported without one', async () => {
      ok(await run([row({ class: '', section: '' })], true));
      expect((await imported())!.enrollments).toEqual([]);
    });

    test('records the guardian, with the phone number in full form, and gives them no portal access', async () => {
      ok(await run([row()], true));
      expect((await imported())!.guardians).toEqual([expect.objectContaining({ relation: 'FATHER', isPrimary: true, portalAccess: false, pickupAllowed: false, guardian: expect.objectContaining({ person: expect.objectContaining({ firstName: 'Prakash', lastName: 'Kulkarni', primaryPhone: '+919822012345', email: 'prakash@example.test' }) }) })]);
    });

    test('contacts nobody and creates no logins', async () => {
      const users = await t.db.user.count();
      t.mail.sent.length = 0;
      ok(await run([row()], true));
      expect(t.mail.sent).toEqual([]);
      expect(await t.db.user.count()).toBe(users);
      expect(await t.db.notification.count()).toBe(0);
    });

    test('a second guardian is recorded and is not the primary contact', async () => {
      ok(await run([row({ guardian2Name: 'Sneha Kulkarni', guardian2Relation: 'mother' })], true));
      expect((await imported())!.guardians.map((g) => [g.relation, g.isPrimary]).sort()).toEqual([['FATHER', true], ['MOTHER', false]]);
    });

    test('siblings share one record for their father', async () => {
      ok(await run([row(), row({ admissionNo: 'S-102', firstName: 'Rohan', gender: 'Male' }, 3)], true));
      expect(await t.db.guardian.count()).toBe(1);
      expect(await t.db.studentGuardian.count()).toBe(2);
    });

    test('a younger sibling imported later joins the same record', async () => {
      ok(await run([row()], true));
      ok(await run([row({ admissionNo: 'S-102', firstName: 'Rohan', guardian1Name: 'PRAKASH kulkarni', guardian1Phone: '+91 98220-12345' })], true));
      expect(await t.db.guardian.count()).toBe(1);
    });

    test('two different people on one family phone stay two people', async () => {
      ok(await run([row({ guardian2Name: 'Sneha Kulkarni', guardian2Relation: 'Mother', guardian2Phone: '98220 12345' })], true));
      expect(await t.db.guardian.count()).toBe(2);
    });

    test('one bad row means none of the file goes in', async () => {
      const res = await run([row(), row({ admissionNo: 'S-102', firstName: '' }, 3)], true);
      expect(res.body).toMatchObject({ committed: false, problems: [expect.objectContaining({ row: 3 })] });
      expect(await imported()).toBeNull();
    });

    test('uploading the same file again adds nobody', async () => {
      ok(await run([row()], true));
      expect((await run([row()], true)).body).toEqual({ committed: true, toAdd: 0, alreadyHere: 1, problems: [] });
      expect(await t.db.student.count({ where: { admissionNo: 'S-101' } })).toBe(1);
    });

    test('an admission number that already belongs to a different child is a problem, not a skip', async () => {
      ok(await run([row()], true));
      expect(await problems({ firstName: 'Somebody', lastName: 'Else' })).toEqual([{ row: 2, column: 'admissionNo', message: expect.stringContaining('Aditi Kulkarni') }]);
    });

    test('pressing Import twice at the same moment imports once', async () => {
      const results = await Promise.all([run([row()], true), run([row()], true)]);
      expect(results.map((r) => r.body.toAdd).sort()).toEqual([0, 1]);
    });

    test('the next student registered by hand gets a number after the imported ones', async () => {
      const year = today.slice(0, 4);
      ok(await run([row({ admissionNo: `ADM-${year}-00041` })], true));
      expect(ok(await s.admin.post('/students').send({ firstName: 'New', admittedOn: today })).admissionNo).toBe(`ADM-${year}-00042`);
    });

    test('the audit log says how many, and holds no names', async () => {
      ok(await run([row()], true));
      const e = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'data_import.students' } });
      expect(JSON.stringify(e.after)).toContain('1');
      expect(JSON.stringify(e, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).not.toMatch(/Aditi|Prakash|98220/);
    });
  });

  test('a school-sized file goes through', async () => {
    await t.db.section.update({ where: { id: s.a }, data: { capacity: 1000 } });
    const rows = Array.from({ length: 700 }, (_, i) => row({ admissionNo: `S-${1000 + i}`, guardian1Name: `Parent ${i}`, guardian1Phone: String(9000000000 + i) }, i + 2));
    expect(JSON.stringify(rows).length).toBeGreaterThan(150_000);
    expect((await run(rows, false)).body).toEqual({ committed: false, toAdd: 700, alreadyHere: 0, problems: [] });
    expect((await run(rows, true)).body).toMatchObject({ committed: true, toAdd: 700 });
  }, 180_000);

  test('a seat taken by hand while the file is being imported is not given away twice', async () => {
    await t.db.section.update({ where: { id: s.a }, data: { capacity: 3 } });
    const walkIn = ok(await s.admin.post('/students').send({ firstName: 'Walkin', admittedOn: today })).id as string;
    let importing!: Promise<{ body: { committed: boolean; problems: { column: string }[] } }>;
    await t.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM sections WHERE id = ${s.a}::uuid FOR UPDATE`;
      await tx.enrollment.create({ data: { studentId: walkIn, sectionId: s.a, academicYearId: s.yearId, joinedOn: new Date(today) } });
      importing = run([row()], true).then((res) => res);
      await new Promise((r) => setTimeout(r, 3000));
    }, { timeout: 20_000 });
    expect((await importing).body).toMatchObject({ committed: false, problems: [expect.objectContaining({ column: 'section' })] });
    expect(await t.db.enrollment.count({ where: { sectionId: s.a, status: 'ACTIVE' } })).toBe(3);
  }, 60_000);

  describe('who may send a large request', () => {
    const big = { academicYearId: '00000000-0000-7000-8000-000000000000', commit: false, rows: [{ row: 2, values: { firstName: 'x'.repeat(400) } }], padding: 'x'.repeat(300_000) };

    test('not somebody who is not signed in', async () => {
      expect((await t.http().post('/api/v1/imports/students').send(big)).status).toBe(413);
    });

    test('not somebody signed in without permission to import', async () => {
      expect((await s.meera.post('/imports/students').send(big)).status).toBe(413);
    });

    test('not even the administrator, to any other address under /imports', async () => {
      expect((await s.admin.post('/imports/students/anything').send(big)).status).toBe(413);
    });
  });

  test.each(['principal', 'vp', 'meera'] as const)('%s cannot import', async (who) => {
    expect((await run([row()], false, s[who])).status).toBe(403);
  });
});

describe('staff', () => {
  const row = (over: Record<string, string> = {}, n = 2) => ({
    row: n,
    values: { employeeCode: 'T-07', firstName: 'Ramesh', lastName: 'Joshi', department: 'Academics', designation: 'PGT Physics', category: 'Teaching', employment: 'Permanent', joinedOn: '01/06/2019', phone: '9823456789', email: 'ramesh@example.test', ...over },
  });
  const run = (rows: object[], commit: boolean, c = s.admin) => c.post('/imports/staff').send({ commit, rows });
  const problems = async (over: Record<string, string>) => ok(await run([row(over)], false)).problems;

  test('a good row is checked without being saved', async () => {
    expect((await run([row()], false)).body).toEqual({ committed: false, toAdd: 1, alreadyHere: 0, problems: [] });
    expect(await t.db.employee.count({ where: { employeeCode: 'T-07' } })).toBe(0);
  });

  test.each<[string, Record<string, string>, string, RegExp]>([
    ['no staff code', { employeeCode: '' }, 'employeeCode', /required/i],
    ['a department that does not exist', { department: 'Alchemy' }, 'department', /no department called Alchemy/i],
    ['no designation', { designation: '' }, 'designation', /required/i],
    ['a category we do not have', { category: 'Astronaut' }, 'category', /Teaching, Non-teaching, Support/],
    ['an employment type we do not have', { employment: 'Forever' }, 'employment', /Permanent, Probation, Contract, Part time/],
    ['an unreadable joining date', { joinedOn: 'last June' }, 'joinedOn', /not a date/i],
    ['a bad phone number', { phone: 'call me' }, 'phone', /phone/i],
  ])('%s', async (_name, over, column, message) => {
    expect(await problems(over)).toEqual([{ row: 2, column, message: expect.stringMatching(message) }]);
  });

  test('creates the staff record with the school\'s own code, and no login', async () => {
    const users = await t.db.user.count();
    expect((await run([row()], true)).body).toMatchObject({ committed: true, toAdd: 1 });
    expect(await t.db.employee.findUniqueOrThrow({ where: { employeeCode: 'T-07' }, include: { person: true } })).toMatchObject({ designation: 'PGT Physics', category: 'TEACHING', employment: 'PERMANENT', joinedOn: new Date('2019-06-01'), person: { firstName: 'Ramesh', primaryPhone: '+919823456789', email: 'ramesh@example.test' } });
    expect(await t.db.user.count()).toBe(users);
  });

  test('uploading it again adds nobody', async () => {
    ok(await run([row()], true));
    expect((await run([row()], true)).body).toEqual({ committed: true, toAdd: 0, alreadyHere: 1, problems: [] });
  });

  test('a code that belongs to somebody else is a problem', async () => {
    ok(await run([row()], true));
    expect(await problems({ firstName: 'Suresh' })).toEqual([{ row: 2, column: 'employeeCode', message: expect.stringContaining('Ramesh Joshi') }]);
  });

  test('the next person added by hand gets a code after the imported ones', async () => {
    ok(await run([row({ employeeCode: 'EMP-00090' })], true));
    const departmentId = (await t.db.department.findFirstOrThrow()).id;
    expect(ok(await s.admin.post('/employees').send({ firstName: 'New', departmentId, designation: 'x', category: 'SUPPORT', employment: 'CONTRACT', joinedOn: day(-1) })).employeeCode).toBe('EMP-00091');
  });

  test('a teacher cannot import staff', async () => {
    expect((await run([row()], false, s.meera)).status).toBe(403);
  });
});
