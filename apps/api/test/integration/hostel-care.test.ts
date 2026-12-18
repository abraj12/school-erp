/** Batch 7: hostel complaints reach the warden, and hostels are inspected. */
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;
let warden: { id: string; client: Client };
let outsider: Client;
let hostel: string;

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
const titles = async (c: Client) => ((await c.get('/me/notifications')).body.items as { title: string }[]).map((n) => n.title);

beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'latha@example.test');
  warden = await employeeWithRole('warden@school.test', 'Anand', 'HOSTEL_WARDEN');
  hostel = ok(await s.vp.post('/hostels').send({ name: 'Tagore House' })).id;
  ok(await s.vp.post(`/hostels/${hostel}/wardens`).send({ employeeId: warden.id }));
  // A member of staff who runs a hostel elsewhere, and so has the permission but is no warden of this one.
  const other = await employeeWithRole('warden2@school.test', 'Farah', 'HOSTEL_WARDEN');
  const second = ok(await s.vp.post('/hostels').send({ name: 'Gandhi House' })).id;
  ok(await s.vp.post(`/hostels/${second}/wardens`).send({ employeeId: other.id }));
  outsider = other.client;
});

const raise = (over: object = {}) => parent.post('/me/complaints').send({ category: 'HOSTEL', subject: 'Cold water in the mornings', description: 'There has been no hot water for a week.', ...over });

describe('hostel complaints', () => {
  test('a parent can raise one, and the wardens are told', async () => {
    ok(await raise());
    expect(await titles(warden.client)).toEqual(expect.arrayContaining([expect.stringContaining('New hostel complaint')]));
  });

  test('the warden sees it, replies and moves it along without any other complaints', async () => {
    const { id } = ok(await raise());
    ok(await parent.post('/me/complaints').send({ category: 'FEES', subject: 'Fee query', description: 'Why is there a late fee?' }));
    const list = (await warden.client.get('/hostel-complaints')).body.items as { id: string; category: string }[];
    expect(list).toEqual([expect.objectContaining({ id, category: 'HOSTEL' })]);
    ok(await warden.client.post(`/hostel-complaints/${id}/messages`).send({ body: 'Plumber called for tomorrow.', internal: false }));
    ok(await warden.client.post(`/hostel-complaints/${id}/status`).send({ to: 'IN_PROGRESS' }));
    const mine = (await parent.get(`/me/complaints/${id}`)).body;
    expect(mine.status).toBe('IN_PROGRESS');
    expect(mine.messages).toEqual([expect.objectContaining({ body: 'Plumber called for tomorrow.' })]);
  });

  test('a warden cannot open a complaint of another kind, or a confidential one', async () => {
    const fees = ok(await parent.post('/me/complaints').send({ category: 'FEES', subject: 'Fee query', description: 'Why is there a late fee?' }));
    expect((await warden.client.get(`/hostel-complaints/${fees.id}`)).status).toBe(404);
    const secret = ok(await raise({ confidential: true, subject: 'About a member of staff' }));
    expect((await warden.client.get(`/hostel-complaints/${secret.id}`)).status).toBe(404);
    expect((await warden.client.post(`/hostel-complaints/${secret.id}/messages`).send({ body: 'Looking into it.', internal: false })).status).toBe(404);
  });

  test('somebody who is no warden of any hostel sees nothing', async () => {
    const nurse = await t.createUser('n@school.test', ['NURSE']);
    void nurse;
    expect((await (await signIn(t, 'n@school.test')).get('/hostel-complaints')).status).toBe(403);
  });
});

describe('inspections', () => {
  const inspect = (c: Client = warden.client, over: object = {}) => c.post(`/hostels/${hostel}/inspections`).send({ date: day(0), area: 'Block B, first floor', cleanliness: 4, safety: 5, maintenance: 2, notes: 'Two broken window latches.', ...over });

  test('a warden records one, and one with a poor score is marked as needing attention', async () => {
    ok(await inspect());
    ok(await inspect(warden.client, { area: 'Block A', maintenance: 4 }));
    const rows = (await warden.client.get(`/hostels/${hostel}/inspections`)).body.items as { area: string; needsAttention: boolean; inspector: string }[];
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.area === 'Block B, first floor')).toMatchObject({ needsAttention: true, inspector: 'Anand' });
    expect(rows.find((r) => r.area === 'Block A')!.needsAttention).toBe(false);
  });

  test('a poor score tells whoever runs the hostels', async () => {
    ok(await inspect());
    expect(await titles(s.vp)).toEqual(expect.arrayContaining([expect.stringContaining('Tagore House inspection needs attention')]));
  });

  test('scores run from one to five', async () => {
    expect((await inspect(warden.client, { safety: 0 })).status).toBe(400);
    expect((await inspect(warden.client, { cleanliness: 6 })).status).toBe(400);
  });

  test('only that hostel\'s warden (or whoever manages hostels) can inspect or read', async () => {
    expect((await inspect(outsider)).status).toBe(404);
    expect((await outsider.get(`/hostels/${hostel}/inspections`)).status).toBe(404);
    expect((await s.vp.get(`/hostels/${hostel}/inspections`)).status).toBe(200);
  });
});
