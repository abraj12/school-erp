import { startApp, type Ctx, type Client } from '../support/app.js';
import { buildSchool, day, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;
let other: Client;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, 'kiran.parent@school.test');
  other = await s.parentOf(s.zoya, 'zoya.parent@school.test');
});

describe('leave requests from parents', () => {
  const ask = (c: Client, studentId: string, body: object = { from: day(1), to: day(2), reason: 'Family wedding' }) =>
    c.post(`/me/children/${studentId}/leave-requests`).send(body);

  test('a parent asks for leave for their own child, and the office sees it waiting', async () => {
    const created = ok(await ask(parent, s.kiran));
    expect(created).toMatchObject({ status: 'PENDING', from: day(1), to: day(2) });
    const seen = ok(await s.vp.get(`/students/${s.kiran}/leave-requests`)).items as { id: string; status: string }[];
    expect(seen).toEqual([expect.objectContaining({ id: created.id, status: 'PENDING' })]);
  });

  test('a parent cannot ask for leave for another family\'s child', async () => {
    expect((await ask(parent, s.zoya)).status).toBe(404);
  });

  test('a parent sees only their own child\'s requests', async () => {
    ok(await ask(parent, s.kiran));
    ok(await ask(other, s.zoya, { from: day(3), to: day(3), reason: 'Check-up' }));
    expect(ok(await parent.get(`/me/children/${s.kiran}/leave-requests`)).items).toHaveLength(1);
    expect((await parent.get(`/me/children/${s.zoya}/leave-requests`)).status).toBe(404);
  });

  test('an end date before the start date is refused', async () => {
    expect((await ask(parent, s.kiran, { from: day(3), to: day(1), reason: 'Trip' })).status).toBe(400);
  });

  test('leave that began long ago, or runs for months, is refused', async () => {
    expect((await ask(parent, s.kiran, { from: day(-20), to: day(-19), reason: 'Was ill' })).body.error.code).toBe('LEAVE_TOO_OLD');
    expect((await ask(parent, s.kiran, { from: day(1), to: day(100), reason: 'Long trip' })).body.error.code).toBe('LEAVE_TOO_LONG');
  });

  test('a parent can withdraw a request that is still waiting', async () => {
    const { id } = ok(await ask(parent, s.kiran));
    expect(ok(await parent.post(`/me/leave-requests/${id}/cancel`)).status).toBe('CANCELLED');
  });

  test('once the office has decided, the parent can no longer withdraw it', async () => {
    const { id } = ok(await ask(parent, s.kiran));
    ok(await s.vp.post(`/leave-requests/${id}/decision`).send({ decision: 'APPROVED' }));
    expect((await parent.post(`/me/leave-requests/${id}/cancel`)).body.error.code).toBe('INVALID_TRANSITION');
  });

  test('another family cannot withdraw it', async () => {
    const { id } = ok(await ask(parent, s.kiran));
    expect((await other.post(`/me/leave-requests/${id}/cancel`)).status).toBe(404);
  });
});
