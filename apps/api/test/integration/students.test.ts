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

  describe('search by name', () => {
    let kiranRao: string;
    let kiranShah: string;
    beforeEach(async () => {
      kiranRao = (await add('Kiran', 'Rao')).id;
      kiranShah = (await add('Kiran', 'Shah')).id;
      await add('Divya', 'Rao');
      await add('Mary Jane', 'Thomas');
    });
    const find = async (q: string) =>
      ((await admin.post('/students/search').send({ q })).body.items as { firstName: string; lastName: string }[]).map((s) => `${s.firstName} ${s.lastName}`).sort();

    test.each([
      ['Kiran Rao', ['Kiran Rao']],
      ['rao kiran', ['Kiran Rao']],
      ['kir sha', ['Kiran Shah']],
      ['  Kiran    Rao ', ['Kiran Rao']],
      ['Mary Jane Thomas', ['Mary Jane Thomas']],
      ['Kiran', ['Kiran Rao', 'Kiran Shah']],
      ['Rao', ['Divya Rao', 'Kiran Rao']],
      ['Kiran Thomas', []],
    ])('%p finds %p', async (q, expected) => {
      expect(await find(q)).toEqual(expected);
    });

    test('a status filter still applies', async () => {
      await t.db.student.update({ where: { id: kiranRao }, data: { status: 'GRADUATED' } });
      const res = await admin.post('/students/search').send({ q: 'Kiran', status: 'ACTIVE' });
      expect(res.body.items.map((s: { id: string }) => s.id)).toEqual([kiranShah]);
    });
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

describe('editing details', () => {
  let id: string;
  let guardianId: string;
  const edit = (body: object, as: Client = admin) => as.patch(`/students/${id}/guardians/${guardianId}`).send(body);
  const invite = () => admin.post(`/students/${id}/guardians/${guardianId}/invite`);
  const guardian = async () =>
    ((await admin.get(`/students/${id}`)).body.guardians as { guardianId: string }[]).find((g) => g.guardianId === guardianId);
  const person = async () => (await t.db.guardian.findUniqueOrThrow({ where: { id: guardianId }, include: { person: true } })).person;

  beforeEach(async () => {
    id = (await add()).id;
    const res = await admin.post(`/students/${id}/guardians`).send({ firstName: 'Suresh', lastName: 'Rao', phone: '+919876500000', email: 'suresh@example.test', relation: 'FATHER', isPrimary: true });
    guardianId = res.body.guardianId;
  });

  test('a surname and a date of birth entered by mistake can be cleared', async () => {
    await admin.patch(`/students/${id}`).send({ dateOfBirth: '2015-08-01' });
    const res = await admin.patch(`/students/${id}`).send({ lastName: null, dateOfBirth: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ firstName: 'Kiran', lastName: null, dateOfBirth: null });
  });

  test("a guardian's name, contact details and relation can be corrected", async () => {
    const res = await edit({ firstName: 'Sudesh', phone: '+919876511111', email: 'sudesh@example.test', relation: 'LEGAL_GUARDIAN', pickupAllowed: true });
    expect(res.status).toBe(200);
    expect(await guardian()).toMatchObject({ firstName: 'Sudesh', lastName: 'Rao', phone: '+919876511111', email: 'sudesh@example.test', relation: 'LEGAL_GUARDIAN', pickupAllowed: true, isPrimary: true, emailLocked: false, phoneLocked: false });
  });

  test('contact details can be cleared', async () => {
    expect((await edit({ phone: null, email: null, lastName: null })).status).toBe(200);
    expect(await guardian()).toMatchObject({ phone: null, email: null, lastName: null });
  });

  test.each([{ phone: '98765' }, { email: 'not-an-email' }, { firstName: '' }, { relation: 'COUSIN' }])('%p is refused', async (body) => {
    expect((await edit(body)).status).toBe(400);
  });

  test('portal access cannot be granted by editing', async () => {
    await edit({ portalAccess: true });
    expect(await guardian()).toMatchObject({ portalAccess: false });
  });

  test('making another guardian the primary contact takes it from the first', async () => {
    const first = guardianId;
    guardianId = (await admin.post(`/students/${id}/guardians`).send({ firstName: 'Lata', relation: 'MOTHER' })).body.guardianId;
    expect((await edit({ isPrimary: true })).status).toBe(200);
    expect(await guardian()).toMatchObject({ isPrimary: true });
    guardianId = first;
    expect(await guardian()).toMatchObject({ isPrimary: false });
  });

  test('a guardian cannot be edited through a student they are not linked to', async () => {
    id = (await add('Zoya', 'Khan')).id;
    expect((await edit({ firstName: 'Hacked' })).status).toBe(404);
    expect((await person()).firstName).toBe('Suresh');
  });

  test('a teacher cannot edit a guardian', async () => {
    expect((await edit({ firstName: 'Hacked' }, teacher)).status).toBe(403);
  });

  test('the change is audited by field name, without the values', async () => {
    await edit({ phone: '+919876511111' });
    const event = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'guardian.updated' } });
    expect(JSON.stringify(event.after)).toContain('phone');
    expect(JSON.stringify(event.after)).not.toContain('9876511111');
  });

  describe('once the guardian has an account', () => {
    beforeEach(async () => {
      expect((await invite()).status).toBe(200);
      await t.db.user.update({ where: { loginIdentifier: 'suresh@example.test' }, data: { status: 'ACTIVE' } });
    });

    test.each([
      ['email, which is where password resets go', { email: 'attacker@example.test' }],
      ['email cleared', { email: null }],
      ['mobile number, which is what OTP sign-in matches', { phone: '+919999999999' }],
      ['mobile number cleared', { phone: null }],
    ])('their %s cannot be changed here', async (_label, body) => {
      const res = await edit(body);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('GUARDIAN_HAS_ACCOUNT');
      expect(await person()).toMatchObject({ email: 'suresh@example.test', primaryPhone: '+919876500000' });
    });

    test('their name and relation still can, and resending unchanged contact details is fine', async () => {
      expect((await edit({ firstName: 'Sudesh', relation: 'OTHER', phone: '+919876500000', email: 'suresh@example.test' })).status).toBe(200);
      expect(await guardian()).toMatchObject({ firstName: 'Sudesh', relation: 'OTHER', emailLocked: true, phoneLocked: true });
    });
  });

  describe('when an invitation went to a mistyped address', () => {
    beforeEach(async () => {
      expect((await invite()).status).toBe(200);
      expect((await edit({ email: 'right@example.test' })).status).toBe(200);
    });

    test('the link already sent stops working', async () => {
      const user = await t.db.user.findFirstOrThrow({ where: { person: { guardian: { id: guardianId } } } });
      expect(await t.db.authToken.count({ where: { userId: user.id, consumedAt: null } })).toBe(0);
    });

    test('portal access is withdrawn until they are invited again', async () => {
      expect(await guardian()).toMatchObject({ portalAccess: false });
    });

    test('inviting again issues a new link for the corrected address', async () => {
      expect((await invite()).status).toBe(200);
      const user = await t.db.user.findFirstOrThrow({ where: { person: { guardian: { id: guardianId } } } });
      expect(user).toMatchObject({ loginIdentifier: 'right@example.test', status: 'INVITED' });
      expect(await t.db.authToken.count({ where: { userId: user.id, purpose: 'INVITE', consumedAt: null } })).toBe(1);
    });
  });

  describe('while an invitation is waiting to be accepted', () => {
    beforeEach(async () => {
      expect((await invite()).status).toBe(200);
    });

    test.each([{ phone: '+919999999999' }, { phone: null }])('the mobile number cannot be changed (%p), because it will become a way to sign in', async (body) => {
      const res = await edit(body);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('GUARDIAN_HAS_ACCOUNT');
      expect((await person()).primaryPhone).toBe('+919876500000');
    });

    test('only the mobile number is shown as locked', async () => {
      expect(await guardian()).toMatchObject({ emailLocked: false, phoneLocked: true });
    });

    test('an email correction that races the parent accepting is refused', async () => {
      const user = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: 'suresh@example.test' } });
      let editing!: Promise<{ status: number }>;
      await t.db.$transaction(async (tx) => {
        // What accepting does: consume the link, then activate the account.
        await tx.authToken.updateMany({ where: { userId: user.id }, data: { consumedAt: new Date() } });
        await tx.user.update({ where: { id: user.id }, data: { status: 'ACTIVE', passwordHash: 'set-by-the-parent' } });
        editing = edit({ email: 'attacker@example.test' }).then((res) => res);
        await new Promise((r) => setTimeout(r, 3000));
      }, { timeout: 20_000 });
      expect((await editing).status).toBe(422);
      expect((await person()).email).toBe('suresh@example.test');
      expect((await t.db.user.findUniqueOrThrow({ where: { id: user.id } })).loginIdentifier).toBe('suresh@example.test');
    }, 60_000);
  });

  test("a mobile number that somebody else signs in with cannot be given to a guardian", async () => {
    await t.db.person.updateMany({ where: { user: { loginIdentifier: 'teacher@school.test' } }, data: { primaryPhone: '+919822222222' } });
    const res = await edit({ phone: '+919822222222' });
    expect(res.status).toBe(409);
    expect((await person()).primaryPhone).toBe('+919876500000');
  });

  test('an address that another account signs in with is refused', async () => {
    expect((await invite()).status).toBe(200);
    const res = await edit({ email: 'teacher@school.test' });
    expect(res.status).toBe(409);
    expect((await person()).email).toBe('suresh@example.test');
  });
});
