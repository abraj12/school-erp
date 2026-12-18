import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';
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

describe('students signing in', () => {
  const give = (c: Client, studentId: string, email = 'kiran.student@school.test') => c.post(`/students/${studentId}/account`).send({ email });
  const accept = async (email: string): Promise<Client> => {
    const mail = t.mail.sent.filter((m) => m.to === email).at(-1)!;
    const token = /#token=([\w-]+)/.exec(mail.text)![1]!;
    await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
    return signIn(t, email);
  };

  test('the office gives a student a sign-in, and the student accepts the invitation', async () => {
    t.mail.sent.length = 0;
    expect(ok(await give(s.admin, s.kiran))).toEqual({ invited: true });
    const kiran = await accept('kiran.student@school.test');
    const me = ok(await kiran.get('/me/children')).items as { id: string; firstName: string }[];
    expect(me).toEqual([expect.objectContaining({ id: s.kiran, firstName: 'Kiran' })]);
  });

  test('a teacher cannot give a student a sign-in', async () => {
    expect((await give(s.meera, s.kiran)).status).toBe(403);
  });

  test('an email that already signs in elsewhere is refused', async () => {
    const res = await give(s.admin, s.kiran, 'admin@school.test');
    expect(res.status).toBe(409);
  });

  describe('once signed in', () => {
    let kiran: Client;
    beforeEach(async () => {
      t.mail.sent.length = 0;
      ok(await give(s.admin, s.kiran));
      kiran = await accept('kiran.student@school.test');
    });

    test('a student sees their own attendance, timetable and homework', async () => {
      expect((await kiran.get(`/me/home`).query({ student: s.kiran })).status).toBe(200);
      expect((await kiran.get(`/me/children/${s.kiran}/timetable`)).status).toBe(200);
      expect((await kiran.get('/me/homework').query({ student: s.kiran })).status).toBe(200);
      expect((await kiran.get('/me/study-materials').query({ student: s.kiran })).status).toBe(200);
    });

    test('a student cannot see another student\'s records', async () => {
      expect((await kiran.get('/me/home').query({ student: s.divya })).status).toBe(404);
      expect((await kiran.get('/me/homework').query({ student: s.divya })).status).toBe(404);
      expect((await kiran.get(`/me/children/${s.divya}/timetable`)).status).toBe(404);
    });

    test('fees, hostel, bus and leave remain with the parents', async () => {
      expect((await kiran.get('/me/fees').query({ student: s.kiran })).status).toBe(404);
      expect((await kiran.get(`/me/children/${s.kiran}/hostel`)).status).toBe(404);
      expect((await kiran.post(`/me/children/${s.kiran}/leave-requests`).send({ from: day(1), to: day(1), reason: 'Unwell' })).status).toBe(404);
    });

    test('a student gets no staff screens', async () => {
      expect((await kiran.get('/students')).status).toBe(403);
    });
  });
});
