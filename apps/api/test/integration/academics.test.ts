import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
let admin: Client;
let teacher: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  // MFA is covered elsewhere; these tests are about academic structure.
  await t.db.role.updateMany({ data: { mfaRequired: false } });
  await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.createUser('teacher@school.test', ['TEACHER']);
  admin = await signIn(t, 'admin@school.test');
  teacher = await signIn(t, 'teacher@school.test');
});

const newYear = (name = '2027-28') =>
  admin.post('/academic-years').send({ name, startsOn: '2027-04-01', endsOn: '2028-03-31' });
const move = (id: string, to: string) => admin.post(`/academic-years/${id}/transitions`).send({ to });

describe('academic years', () => {
  test('a new year starts as PLANNED and is audited', async () => {
    const res = await newYear();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: '2027-28', startsOn: '2027-04-01', endsOn: '2028-03-31', status: 'PLANNED' });
    expect(await t.db.auditEvent.count({ where: { action: 'academic_year.created' } })).toBe(1);
  });

  test('the end date must be after the start date', async () => {
    const res = await admin.post('/academic-years').send({ name: 'bad', startsOn: '2027-04-01', endsOn: '2027-04-01' });
    expect(res.status).toBe(400);
  });

  test('a name can be used once', async () => {
    await newYear();
    const res = await newYear();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NAME_TAKEN');
  });

  test('activating a second year while one is active is rejected', async () => {
    const a = (await newYear()).body;
    const b = (await newYear('2028-29')).body;
    expect((await move(a.id, 'ACTIVE')).status).toBe(200);
    const res = await move(b.id, 'ACTIVE');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACTIVE_YEAR_EXISTS');
  });

  test('two simultaneous activations leave exactly one active year', async () => {
    const a = (await newYear()).body;
    const b = (await newYear('2028-29')).body;
    const codes = (await Promise.all([move(a.id, 'ACTIVE'), move(b.id, 'ACTIVE')])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 409]);
    expect(await t.db.academicYear.count({ where: { status: 'ACTIVE' } })).toBe(1);
  });

  test.each(['CLOSING', 'CLOSED'])('a planned year cannot jump to %s', async (to) => {
    const a = (await newYear()).body;
    const res = await move(a.id, to);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INVALID_TRANSITION');
  });

  test('the full lifecycle is PLANNED, ACTIVE, CLOSING, CLOSED, and CLOSED is final', async () => {
    const a = (await newYear()).body;
    for (const to of ['ACTIVE', 'CLOSING', 'CLOSED']) expect((await move(a.id, to)).body.status).toBe(to);
    expect((await move(a.id, 'ACTIVE')).status).toBe(422);
  });

  test('a teacher can read years but not create or move them', async () => {
    const a = (await newYear()).body;
    expect((await teacher.get('/academic-years')).body.items).toHaveLength(1);
    expect((await teacher.post('/academic-years').send({ name: 'x', startsOn: '2027-04-01', endsOn: '2028-03-31' })).status).toBe(403);
    expect((await teacher.post(`/academic-years/${a.id}/transitions`).send({ to: 'ACTIVE' })).status).toBe(403);
  });
});

describe('classes', () => {
  test('classes are listed in level order', async () => {
    await admin.post('/classes').send({ name: 'VIII', level: 8, stage: 'MIDDLE' });
    await admin.post('/classes').send({ name: 'I', level: 1, stage: 'PRIMARY' });
    expect((await teacher.get('/classes')).body.items.map((c: { name: string }) => c.name)).toEqual(['I', 'VIII']);
  });

  test('a class can be renamed', async () => {
    const c = (await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).body;
    const res = await admin.patch(`/classes/${c.id}`).send({ name: 'Grade 7' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Grade 7');
  });

  test('a duplicate name is refused', async () => {
    await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' });
    const res = await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' });
    expect(res.status).toBe(409);
  });

  test('a teacher cannot create a class', async () => {
    expect((await teacher.post('/classes').send({ name: 'IX', level: 9, stage: 'SECONDARY' })).status).toBe(403);
  });
});

describe('sections', () => {
  let yearId: string;
  let classId: string;
  beforeEach(async () => {
    yearId = (await newYear()).body.id;
    classId = (await admin.post('/classes').send({ name: 'VII', level: 7, stage: 'MIDDLE' })).body.id;
  });
  const newSection = (name = 'A') =>
    admin.post('/sections').send({ academicYearId: yearId, classId, name, capacity: 40 });

  test('a section belongs to a year and a class and reports how many are enrolled', async () => {
    const res = await newSection();
    expect(res.status).toBe(201);
    const list = await teacher.get(`/sections?academicYearId=${yearId}`);
    expect(list.body.items).toEqual([
      expect.objectContaining({ name: 'A', capacity: 40, enrolled: 0, class: { id: classId, name: 'VII' } }),
    ]);
  });

  test('the name is unique within a year and class', async () => {
    await newSection();
    expect((await newSection()).status).toBe(409);
  });

  test('capacity must be a positive whole number', async () => {
    const res = await admin.post('/sections').send({ academicYearId: yearId, classId, name: 'A', capacity: 0 });
    expect(res.status).toBe(400);
  });

  test('an unknown year or class is a 404', async () => {
    const res = await admin.post('/sections').send({ academicYearId: '00000000-0000-7000-8000-000000000000', classId, name: 'A', capacity: 40 });
    expect(res.status).toBe(404);
  });

  test('sections of a closed year are read-only', async () => {
    const s = (await newSection()).body;
    for (const to of ['ACTIVE', 'CLOSING', 'CLOSED']) await move(yearId, to);
    for (const res of [
      await newSection('B'),
      await admin.patch(`/sections/${s.id}`).send({ capacity: 45 }),
      await admin.delete(`/sections/${s.id}`),
    ]) {
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('YEAR_CLOSED');
    }
  });

  test('an empty section can be deleted', async () => {
    const s = (await newSection()).body;
    expect((await admin.delete(`/sections/${s.id}`)).status).toBe(204);
  });
});
