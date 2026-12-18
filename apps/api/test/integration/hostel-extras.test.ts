/** Batch 7: moving a child to another bed, and hostel outings and home leave. */
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;
let warden: { id: string; client: Client };
let other: { id: string; client: Client };
let hostel: string;
let bed1: string;
let bed2: string;
let admission: string;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());

async function employeeWithRole(email: string, firstName: string, role: string) {
  const user = await t.createUser(email, [role]);
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  const id = ok(await s.admin.post('/employees').send({ userId: user.id, firstName, departmentId, designation: role, category: 'SUPPORT', employment: 'PERMANENT', joinedOn: day(-300) })).id as string;
  return { id, client: await signIn(t, email) };
}

beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'latha@example.test');
  warden = await employeeWithRole('warden@school.test', 'Anand', 'HOSTEL_WARDEN');
  other = await employeeWithRole('warden2@school.test', 'Farah', 'HOSTEL_WARDEN');
  hostel = ok(await s.vp.post('/hostels').send({ name: 'Tagore House' })).id;
  const second = ok(await s.vp.post('/hostels').send({ name: 'Gandhi House' })).id;
  ok(await s.vp.post(`/hostels/${hostel}/wardens`).send({ employeeId: warden.id }));
  ok(await s.vp.post(`/hostels/${second}/wardens`).send({ employeeId: other.id }));
  bed1 = ok(await warden.client.post(`/hostels/${hostel}/beds`).send({ room: 'B-204', code: '1' })).id;
  bed2 = ok(await warden.client.post(`/hostels/${hostel}/beds`).send({ room: 'B-205', code: '1' })).id;
  admission = ok(await warden.client.post('/hostel-admissions').send({ hostelId: hostel, studentId: s.kiran, academicYearId: s.yearId })).id;
  ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
  ok(await parent.post(`/me/hostel-admissions/${admission}/consent`));
  ok(await warden.client.post(`/hostel-admissions/${admission}/bed`).send({ bedId: bed1, from: today }));
  ok(await warden.client.post(`/hostel-admissions/${admission}/check-in`));
});

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const residentsOf = async () => (await warden.client.get(`/hostels/${hostel}/residents`)).body.items as { bed: string | null }[];

describe('moving to another bed', () => {
  test('the child keeps one bed, and the old one is free', async () => {
    ok(await warden.client.post(`/hostel-admissions/${admission}/transfer`).send({ bedId: bed2, from: today }));
    expect((await residentsOf())[0]!.bed).toBe('B-205 / 1');
    const beds = (await warden.client.get(`/hostels/${hostel}/beds`)).body.items as { label: string; free: boolean }[];
    expect(beds.find((b) => b.label === 'B-204 / 1')!.free).toBe(true);
  });

  test('not into a bed somebody else has', async () => {
    const mate = ok(await warden.client.post('/hostel-admissions').send({ hostelId: hostel, studentId: s.divya, academicYearId: s.yearId })).id;
    ok(await s.principal.post(`/hostel-admissions/${mate}/decision`).send({ approve: true }));
    ok(await warden.client.post(`/hostel-admissions/${mate}/bed`).send({ bedId: bed2, from: today }));
    expect((await warden.client.post(`/hostel-admissions/${admission}/transfer`).send({ bedId: bed2, from: today })).body.error.code).toBe('BED_TAKEN');
    expect((await residentsOf()).map((r) => r.bed)).toContain('B-204 / 1');
  });

  test('not into a bed of another hostel, nor by another hostel\'s warden', async () => {
    expect((await other.client.post(`/hostel-admissions/${admission}/transfer`).send({ bedId: bed2, from: today })).status).toBe(404);
    const elsewhere = ok(await s.vp.post('/hostels').send({ name: 'Nehru House' })).id;
    const far = ok(await s.vp.post(`/hostels/${elsewhere}/beds`).send({ room: 'N-1', code: '1' })).id;
    expect((await warden.client.post(`/hostel-admissions/${admission}/transfer`).send({ bedId: far, from: today })).status).toBe(404);
  });

  test('only a child who lives there can be moved, and every move is recorded', async () => {
    ok(await warden.client.post(`/hostel-admissions/${admission}/transfer`).send({ bedId: bed2, from: today }));
    expect(await t.db.auditEvent.count({ where: { action: 'hostel_admission.bed_changed', entityId: admission } })).toBe(1);
    ok(await warden.client.post(`/hostel-admissions/${admission}/check-out`));
    expect((await warden.client.post(`/hostel-admissions/${admission}/transfer`).send({ bedId: bed1, from: today })).body.error.code).toBe('INVALID_TRANSITION');
  });
});

describe('outings and home leave', () => {
  const ask = (over: object = {}) => warden.client.post(`/hostel-admissions/${admission}/leaves`).send({ kind: 'OUTING', fromAt: hours(-1), untilAt: hours(4), destination: 'Market', reason: 'Buying stationery', ...over });
  const decide = (id: string, approve = true) => parent.post(`/me/hostel-leaves/${id}/decision`).send({ approve });

  test('a leave the warden asks for waits for the parent', async () => {
    const { id } = ok(await ask());
    expect((await warden.client.post(`/hostel-leaves/${id}/out`)).body.error.code).toBe('INVALID_TRANSITION');
    ok(await decide(id));
    ok(await warden.client.post(`/hostel-leaves/${id}/out`));
    ok(await warden.client.post(`/hostel-leaves/${id}/back`));
    expect((await warden.client.get(`/hostels/${hostel}/leaves`)).body.items[0]).toMatchObject({ id, status: 'BACK', student: 'Kiran' });
  });

  test('a leave the parent asks for is approved already', async () => {
    const res = ok(await parent.post(`/me/hostel-admissions/${admission}/leaves`).send({ kind: 'HOME_LEAVE', fromAt: hours(1), untilAt: hours(50), destination: 'Home', reason: 'Wedding' }));
    expect((await warden.client.get(`/hostels/${hostel}/leaves`)).body.items[0]).toMatchObject({ id: res.id, status: 'APPROVED', kind: 'HOME_LEAVE' });
  });

  test('a refused leave stays refused', async () => {
    const { id } = ok(await ask());
    ok(await decide(id, false));
    expect((await warden.client.post(`/hostel-leaves/${id}/out`)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('the child does not leave before the leave begins', async () => {
    const { id } = ok(await ask({ fromAt: hours(3), untilAt: hours(6) }));
    ok(await decide(id));
    expect((await warden.client.post(`/hostel-leaves/${id}/out`)).body.error.code).toBe('LEAVE_NOT_STARTED');
  });

  test('somebody else\'s parent cannot decide, and nor can a warden of another hostel act', async () => {
    const { id } = ok(await ask());
    const stranger = await s.parentOf(s.divya, 'stranger@example.test');
    expect((await stranger.post(`/me/hostel-leaves/${id}/decision`).send({ approve: true })).status).toBe(404);
    ok(await decide(id));
    expect((await other.client.post(`/hostel-leaves/${id}/out`)).status).toBe(404);
  });

  test('a child who is still out after the time is shown as overdue', async () => {
    const { id } = ok(await ask({ fromAt: hours(-3), untilAt: hours(-1) }));
    ok(await decide(id));
    ok(await warden.client.post(`/hostel-leaves/${id}/out`));
    expect((await warden.client.get(`/hostels/${hostel}/leaves`)).body.items[0]).toMatchObject({ status: 'OUT', overdue: true });
  });

  test('the roll call says where a child who is out is expected to be', async () => {
    const { id } = ok(await ask({ kind: 'HOME_LEAVE', untilAt: hours(48) }));
    ok(await decide(id));
    ok(await warden.client.post(`/hostel-leaves/${id}/out`));
    const rc = ok(await warden.client.post(`/hostels/${hostel}/roll-calls`).send({ date: today, slot: 'NIGHT' }));
    expect(rc.residents[0]).toMatchObject({ student: 'Kiran', expected: 'ON_LEAVE' });
  });

  test('a parent sees the leaves of their own child only', async () => {
    const { id } = ok(await ask());
    expect((await parent.get(`/me/children/${s.kiran}/hostel-leaves`)).body.items).toEqual([expect.objectContaining({ id, status: 'REQUESTED' })]);
    expect((await parent.get(`/me/children/${s.divya}/hostel-leaves`)).status).toBe(404);
  });

  test('the leave must end after it begins', async () => {
    expect((await ask({ untilAt: hours(-5) })).status).toBe(400);
  });
});
