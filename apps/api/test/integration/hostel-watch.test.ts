/** Batch 7: a warden is reminded when a roll call has not been submitted by its deadline. */
import { HostelWatch } from '../../src/modules/residential/hostel-watch.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, today, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let warden: { id: string; client: Client };
let hostel: string;
let admission: string;
let watch: HostelWatch;

beforeAll(async () => {
  t = await startApp();
  watch = t.app.get(HostelWatch);
}, 120_000);
afterAll(() => t?.close());

const hhmm = (minutes: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date(t.clock.now().getTime() + minutes * 60_000));
const titles = async (c: Client) => ((await c.get('/me/notifications')).body.items as { title: string }[]).map((n) => n.title);

beforeEach(async () => {
  s = await buildSchool(t);
  const parent = await s.parentOf(s.kiran, 'latha@example.test');
  const user = await t.createUser('warden@school.test', ['HOSTEL_WARDEN']);
  const departmentId = (await t.db.department.findFirstOrThrow()).id;
  const id = ok(await s.admin.post('/employees').send({ userId: user.id, firstName: 'Anand', departmentId, designation: 'Warden', category: 'SUPPORT', employment: 'PERMANENT', joinedOn: day(-300) })).id as string;
  warden = { id, client: await signIn(t, 'warden@school.test') };
  hostel = ok(await s.vp.post('/hostels').send({ name: 'Tagore House' })).id;
  ok(await s.vp.post(`/hostels/${hostel}/wardens`).send({ employeeId: warden.id }));
  const bed = ok(await warden.client.post(`/hostels/${hostel}/beds`).send({ room: 'B-204', code: '1' })).id;
  admission = ok(await warden.client.post('/hostel-admissions').send({ hostelId: hostel, studentId: s.kiran, academicYearId: s.yearId })).id;
  ok(await s.principal.post(`/hostel-admissions/${admission}/decision`).send({ approve: true }));
  ok(await parent.post(`/me/hostel-admissions/${admission}/consent`));
  ok(await warden.client.post(`/hostel-admissions/${admission}/bed`).send({ bedId: bed, from: today }));
  ok(await warden.client.post(`/hostel-admissions/${admission}/check-in`));
});

describe('roll call deadlines', () => {
  test('a roll call not submitted by its deadline is flagged to the warden and the Principal, once', async () => {
    const deadlines = { MORNING: hhmm(-10), EVENING: '23:58', NIGHT: '23:59' };
    expect(await watch.rollCalls(deadlines)).toBe(1);
    expect(await watch.rollCalls(deadlines)).toBe(0);
    expect(await titles(warden.client)).toContain('Tagore House morning roll call is overdue');
    expect(await titles(s.principal)).toContain('Tagore House morning roll call is overdue');
  });

  test('one that is open but not submitted is flagged too', async () => {
    ok(await warden.client.post(`/hostels/${hostel}/roll-calls`).send({ date: today, slot: 'MORNING' }));
    expect(await watch.rollCalls({ MORNING: hhmm(-10), EVENING: '23:58', NIGHT: '23:59' })).toBe(1);
  });

  test('a submitted one is not', async () => {
    const rc = ok(await warden.client.post(`/hostels/${hostel}/roll-calls`).send({ date: today, slot: 'MORNING' }));
    ok(await warden.client.post(`/roll-calls/${rc.id}/submit`).send({ records: [{ admissionId: admission, status: 'PRESENT' }] }));
    expect(await watch.rollCalls({ MORNING: hhmm(-10), EVENING: '23:58', NIGHT: '23:59' })).toBe(0);
  });

  test('before the deadline nothing is flagged', async () => {
    expect(await watch.rollCalls({ MORNING: hhmm(30), EVENING: '23:58', NIGHT: '23:59' })).toBe(0);
  });

  test('a hostel with nobody living in it has nothing to call', async () => {
    await warden.client.post(`/hostel-admissions/${admission}/check-out`);
    expect(await watch.rollCalls({ MORNING: hhmm(-10), EVENING: '23:58', NIGHT: '23:59' })).toBe(0);
  });
});
