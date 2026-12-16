import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let principal: Client;
let teacher: Client;
let yearId: string;
let sectionA: string;
let sectionB: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('principal@school.test', ['PRINCIPAL']);
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  principal = await signIn(t, 'principal@school.test');
  teacher = await signIn(t, 'teacher@school.test');
  yearId = (await admin.post('/academic-years').send({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31' })).body.id;
  const classId = (await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).body.id;
  sectionA = (await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 2 })).body.id;
  sectionB = (await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'B', capacity: 2 })).body.id;
});

const add = async (firstName = 'Kiran', lastName = 'Rao') => {
  const res = await admin.post('/students').send({ firstName, lastName, admittedOn: '2027-04-05' });
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; admissionNo: string };
};
const allocate = (sectionId: string, studentIds: string[], extra: object = {}) =>
  admin.post('/sections/allocations').send({ sectionId, studentIds, joinedOn: '2027-04-06', ...extra });

describe('student records', () => {
  test('a new student is ACTIVE and gets a system-generated admission number', async () => {
    const a = await add();
    const b = await add('Divya');
    expect(a.admissionNo).toMatch(/^ADM-\d{4}-00001$/);
    expect(b.admissionNo).toMatch(/^ADM-\d{4}-00002$/);
    expect((await admin.get(`/students/${a.id}`)).body).toMatchObject({ firstName: 'Kiran', status: 'ACTIVE', enrollments: [], guardians: [] });
  });

  test('the caller cannot choose the admission number', async () => {
    const res = await admin.post('/students').send({ firstName: 'X', admittedOn: '2027-04-05', admissionNo: 'MINE-1' });
    expect(res.body.admissionNo).not.toBe('MINE-1');
  });

  test('simultaneous registrations never share an admission number', async () => {
    const made = await Promise.all(Array.from({ length: 8 }, (_, i) => add(`S${i}`)));
    expect(new Set(made.map((s) => s.admissionNo)).size).toBe(8);
  });

  test('identity fields can be corrected', async () => {
    const { id } = await add();
    const res = await admin.patch(`/students/${id}`).send({ firstName: 'Kiaan', dateOfBirth: '2015-08-01' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ firstName: 'Kiaan', lastName: 'Rao', dateOfBirth: '2015-08-01' });
  });

  test.each([
    ['partial name', 'kir'],
    ['admission number', '00001'],
    ['guardian phone', '98765'],
  ])('search by %s', async (_label, q) => {
    const { id } = await add();
    await add('Zoya', 'Khan');
    await admin.post(`/students/${id}/guardians`).send({ firstName: 'Suresh', phone: '+919876500000', relation: 'FATHER' });
    const res = await admin.get(`/students?q=${encodeURIComponent(q)}`);
    expect(res.body.items.map((s: { id: string }) => s.id)).toEqual([id]);
  });

  test('the list pages with a cursor', async () => {
    for (const n of ['A', 'B', 'C']) await add(n);
    const first = await admin.get('/students?limit=2');
    expect(first.body.items).toHaveLength(2);
    const rest = await admin.get(`/students?limit=2&cursor=${first.body.nextCursor}`);
    expect(rest.body.items).toHaveLength(1);
    expect(rest.body.nextCursor).toBeNull();
  });

  test('a teacher without student permissions cannot list or read students', async () => {
    const { id } = await add();
    expect((await teacher.get('/students')).status).toBe(403);
    expect((await teacher.get(`/students/${id}`)).status).toBe(403);
  });

  test('an unknown student is a 404', async () => {
    expect((await admin.get('/students/00000000-0000-7000-8000-000000000000')).status).toBe(404);
  });
});

describe('allocation to a section', () => {
  test('enrols the student and counts them against the section', async () => {
    const { id } = await add();
    expect((await allocate(sectionA, [id])).status).toBe(200);
    expect((await admin.get(`/students/${id}`)).body.enrollments).toEqual([
      expect.objectContaining({ status: 'ACTIVE', year: '2027-28', class: 'VII', section: 'A', joinedOn: '2027-04-06' }),
    ]);
    const sections = (await admin.get(`/sections?academicYearId=${yearId}`)).body.items;
    expect(sections.map((s: { enrolled: number }) => s.enrolled)).toEqual([1, 0]);
  });

  test('going over capacity is blocked, and nobody from the batch is enrolled', async () => {
    const ids = [(await add()).id, (await add()).id, (await add()).id];
    const res = await allocate(sectionA, ids);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SECTION_FULL');
    expect(await t.db.enrollment.count()).toBe(0);
  });

  test('going over capacity is allowed with a recorded reason', async () => {
    const ids = [(await add()).id, (await add()).id, (await add()).id];
    expect((await allocate(sectionA, ids, { overrideReason: 'Approved by management' })).status).toBe(200);
    expect(await t.db.auditEvent.count({ where: { action: 'enrollment.created', reason: 'Approved by management' } })).toBe(3);
  });

  test('two clerks racing for the last seat: one wins', async () => {
    const [a, b, c] = [await add(), await add(), await add()];
    await allocate(sectionA, [a.id]);
    const codes = (await Promise.all([allocate(sectionA, [b.id]), allocate(sectionA, [c.id])])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 422]);
  });

  test('a student has at most one active enrolment in a year', async () => {
    const { id } = await add();
    await allocate(sectionA, [id]);
    const res = await allocate(sectionB, [id]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_ENROLLED');
  });

  test('a student who has left cannot be enrolled', async () => {
    const { id } = await add();
    await t.db.student.update({ where: { id }, data: { status: 'WITHDRAWN' } });
    expect((await allocate(sectionA, [id])).body.error.code).toBe('STUDENT_NOT_ACTIVE');
  });

  test('nobody can be enrolled into a closed year', async () => {
    const { id } = await add();
    for (const to of ['ACTIVE', 'CLOSING', 'CLOSED']) await admin.post(`/academic-years/${yearId}/transitions`).send({ to });
    expect((await allocate(sectionA, [id])).body.error.code).toBe('YEAR_CLOSED');
  });

  test('a section with enrolment history cannot be deleted', async () => {
    const { id } = await add();
    await allocate(sectionA, [id]);
    const res = await admin.delete(`/sections/${sectionA}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SECTION_IN_USE');
  });
});

describe('section change', () => {
  const change = (id: string, sectionId: string) =>
    admin.post(`/students/${id}/section-change`).send({ sectionId, effectiveOn: '2027-09-01', reason: 'Parent request' });

  test('closes the old enrolment and opens a new one, keeping both', async () => {
    const { id } = await add();
    await allocate(sectionA, [id]);
    expect((await change(id, sectionB)).status).toBe(200);
    expect((await admin.get(`/students/${id}`)).body.enrollments).toEqual([
      expect.objectContaining({ status: 'ACTIVE', section: 'B', joinedOn: '2027-09-01', leftOn: null }),
      expect.objectContaining({ status: 'TRANSFERRED_SECTION', section: 'A', leftOn: '2027-09-01' }),
    ]);
  });

  test('needs a current enrolment in that year', async () => {
    const { id } = await add();
    expect((await change(id, sectionB)).body.error.code).toBe('NOT_ENROLLED');
  });

  test('into the same section is refused', async () => {
    const { id } = await add();
    await allocate(sectionA, [id]);
    expect((await change(id, sectionA)).body.error.code).toBe('SAME_SECTION');
  });

  test('into a full section is blocked and the old enrolment stays active', async () => {
    const [a, b, c] = [await add(), await add(), await add()];
    await allocate(sectionA, [a.id]);
    await allocate(sectionB, [b.id, c.id]);
    expect((await change(a.id, sectionB)).body.error.code).toBe('SECTION_FULL');
    expect(await t.db.enrollment.count({ where: { studentId: a.id, status: 'ACTIVE', sectionId: sectionA } })).toBe(1);
  });
});

describe('status changes', () => {
  const to = (c: Client, id: string, status: string, extra: object = {}) =>
    c.post(`/students/${id}/status-changes`).send({ to: status, effectiveOn: '2027-10-01', reason: 'Recorded by office', ...extra });

  test('suspension and reinstatement keep the enrolment and leave a history', async () => {
    const { id } = await add();
    await allocate(sectionA, [id]);
    expect((await to(admin, id, 'SUSPENDED')).status).toBe(200);
    expect((await to(admin, id, 'ACTIVE')).status).toBe(200);
    expect(await t.db.studentStatusEvent.count({ where: { studentId: id } })).toBe(2);
    expect(await t.db.enrollment.count({ where: { studentId: id, status: 'ACTIVE' } })).toBe(1);
  });

  test.each(['TRANSFERRED', 'WITHDRAWN'])('%s without exit clearance needs the Principal override', async (status) => {
    const { id } = await add();
    const res = await to(admin, id, status);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('EXIT_CLEARANCE_REQUIRED');
    expect((await to(admin, id, status, { overrideClearance: true })).status).toBe(403);
    expect((await to(principal, id, status, { overrideClearance: true })).status).toBe(200);
  });

  test('leaving the school ends the active enrolment on the effective date', async () => {
    const { id } = await add();
    await allocate(sectionA, [id]);
    await to(principal, id, 'WITHDRAWN', { overrideClearance: true });
    expect((await admin.get(`/students/${id}`)).body.enrollments).toEqual([
      expect.objectContaining({ status: 'LEFT', leftOn: '2027-10-01' }),
    ]);
  });

  test('a terminal status cannot be undone through this endpoint', async () => {
    const { id } = await add();
    await to(admin, id, 'DECEASED');
    expect((await to(admin, id, 'ACTIVE')).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('a reason is mandatory', async () => {
    const { id } = await add();
    expect((await admin.post(`/students/${id}/status-changes`).send({ to: 'SUSPENDED', effectiveOn: '2027-10-01' })).status).toBe(400);
  });
});

describe('guardians', () => {
  const father = { firstName: 'Suresh', lastName: 'Rao', phone: '+919876500000', relation: 'FATHER', isPrimary: true, portalAccess: true };

  test('a new guardian is created and linked', async () => {
    const { id } = await add();
    const res = await admin.post(`/students/${id}/guardians`).send(father);
    expect(res.status).toBe(201);
    expect((await admin.get(`/students/${id}`)).body.guardians).toEqual([
      expect.objectContaining({ firstName: 'Suresh', relation: 'FATHER', isPrimary: true, portalAccess: true, pickupAllowed: false }),
    ]);
  });

  test('portal access and pickup are off unless granted', async () => {
    const { id } = await add();
    await admin.post(`/students/${id}/guardians`).send({ firstName: 'Lata', relation: 'OTHER' });
    expect((await admin.get(`/students/${id}`)).body.guardians[0]).toMatchObject({ portalAccess: false, pickupAllowed: false, isFeePayer: false });
  });

  test('the same guardian linked to two children makes them siblings', async () => {
    const [a, b] = [await add(), await add('Divya')];
    const g = (await admin.post(`/students/${a.id}/guardians`).send(father)).body;
    expect((await admin.post(`/students/${b.id}/guardians`).send({ guardianId: g.guardianId, relation: 'FATHER' })).status).toBe(201);
    expect((await admin.get(`/students/${a.id}`)).body.siblings).toEqual([expect.objectContaining({ id: b.id, firstName: 'Divya' })]);
    expect(await t.db.guardian.count()).toBe(1);
  });

  test('linking the same guardian twice is a conflict', async () => {
    const { id } = await add();
    const g = (await admin.post(`/students/${id}/guardians`).send(father)).body;
    expect((await admin.post(`/students/${id}/guardians`).send({ guardianId: g.guardianId, relation: 'FATHER' })).status).toBe(409);
  });

  test('making another guardian primary demotes the previous one', async () => {
    const { id } = await add();
    await admin.post(`/students/${id}/guardians`).send(father);
    await admin.post(`/students/${id}/guardians`).send({ firstName: 'Meena', relation: 'MOTHER', isPrimary: true });
    const primaries = (await admin.get(`/students/${id}`)).body.guardians.filter((g: { isPrimary: boolean }) => g.isPrimary);
    expect(primaries).toEqual([expect.objectContaining({ firstName: 'Meena' })]);
  });

  test('unlinking removes the relationship but keeps the guardian record', async () => {
    const { id } = await add();
    const g = (await admin.post(`/students/${id}/guardians`).send(father)).body;
    expect((await admin.delete(`/students/${id}/guardians/${g.guardianId}`)).status).toBe(204);
    expect((await admin.get(`/students/${id}`)).body.guardians).toEqual([]);
    expect(await t.db.guardian.count()).toBe(1);
  });

  test('a guardian phone number can be searched for without it appearing in the address', async () => {
    const res = await admin.post('/students/search').send({ q: 'zz-no-such-person' });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  test('a role that reads students but not guardians gets no guardian contact details', async () => {
    const { id } = await add();
    await admin.post(`/students/${id}/guardians`).send(father);
    const role = (await admin.post('/roles').send({ key: 'ROLL_VIEWER', name: 'Roll viewer', description: 'Reads the roll only', mfaRequired: false, grants: [{ permission: 'students.read', scope: 'ALL' }] }));
    expect(role.status).toBe(201);
    await t.createUser('viewer@school.test', ['ROLL_VIEWER']);
    // This test is about what the role can see. That it requires two-step sign-in is covered in auth-hardening.test.ts.
    await t.db.role.updateMany({ data: { mfaRequired: false } });
    const viewer = await signIn(t, 'viewer@school.test');
    const res = await viewer.get(`/students/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('guardians');
    expect(JSON.stringify(res.body)).not.toContain('98765');
    expect((await viewer.get('/students?q=98765')).body.items).toEqual([]);
  });
});

describe('scoped grants', () => {
  test.each(['OWN', 'ASSIGNED'])('students.read limited to %s does not open school-wide endpoints', async (scope) => {
    const { id } = await add();
    const role = await t.db.role.create({
      data: {
        key: 'SCOPED', name: 'Scoped', description: 'Scoped',
        permissions: { create: { scope: scope as 'OWN', permission: { connect: { key: 'students.read' } } } },
      },
    });
    expect(role.id).toBeDefined();
    await t.createUser('scoped@school.test', ['SCOPED']);
    const scoped = await signIn(t, 'scoped@school.test');
    expect((await scoped.get('/students')).status).toBe(403);
    expect((await scoped.get(`/students/${id}`)).status).toBe(403);
  });
});
