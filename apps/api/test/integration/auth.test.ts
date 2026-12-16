import { generate } from 'otplib';
import { startApp, signIn, client, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(() => t.reset());

const login = (identifier: string, password = PASSWORD) =>
  t.http().post('/api/v1/auth/login').set('Origin', ORIGIN).send({ identifier, password, client: 'web' });
const code = (secret: string) => generate({ secret, epoch: Math.floor(t.clock.now().getTime() / 1000) });

describe('password sign-in', () => {
  test('sets an HttpOnly SameSite=Lax cookie and never returns the token to a web client', async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    const res = await login('teacher@school.test');
    expect(res.status).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/erp_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(res.body.token).toBeUndefined();
    const me = await client(t, res).get('/me');
    expect(me.status).toBe(200);
    expect(me.body.loginIdentifier).toBe('teacher@school.test');
    expect(me.body.roles).toEqual(['TEACHER']);
    expect(JSON.stringify(me.body)).not.toMatch(/argon2|passwordHash/);
  });

  test('stores only a hash of the session token', async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    const res = await login('teacher@school.test');
    const raw = /erp_session=([^;]+)/.exec(String(res.headers['set-cookie']))![1]!;
    expect(await t.db.session.count({ where: { tokenHash: raw } })).toBe(0);
    expect(await t.db.session.count()).toBe(1);
  });

  test.each([
    ['wrong password', 'teacher@school.test', 'not the password'],
    ['unknown identifier', 'nobody@school.test', PASSWORD],
    ['disabled account', 'gone@school.test', PASSWORD],
  ])('%s gets the same generic 401', async (_name, id, pw) => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    await t.createUser('gone@school.test', ['TEACHER'], { status: 'DISABLED' });
    const res = await login(id, pw);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.error.requestId).toEqual(expect.any(String));
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('the sixth attempt in 15 minutes is refused even with the right password', async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    for (let i = 0; i < 5; i++) expect((await login('teacher@school.test', 'bad')).status).toBe(401);
    expect((await login('teacher@school.test')).status).toBe(429);
    t.clock.advanceMinutes(16);
    expect((await login('teacher@school.test')).status).toBe(200);
  });

  test('ten consecutive failures lock the account for 15 minutes', async () => {
    const u = await t.createUser('teacher@school.test', ['TEACHER']);
    for (let i = 0; i < 5; i++) await login('teacher@school.test', 'bad');
    t.clock.advanceMinutes(16);
    for (let i = 0; i < 5; i++) await login('teacher@school.test', 'bad');
    const row = await t.db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.lockedUntil!.getTime()).toBeGreaterThan(t.clock.now().getTime() + 14 * 60_000);
  });

  test('a locked account is refused with the right password', async () => {
    const u = await t.createUser('teacher@school.test', ['TEACHER']);
    await t.db.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() + 600_000) } });
    expect((await login('teacher@school.test')).status).toBe(401);
  });

  test('parallel guesses cannot get past the per-identifier limit', async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    const results = await Promise.all(Array.from({ length: 12 }, () => login('teacher@school.test', 'bad')));
    expect(results.filter((r) => r.status === 401)).toHaveLength(5);
    expect(results.filter((r) => r.status === 429)).toHaveLength(7);
  });

  test('successes and failures are recorded without the raw identifier', async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    await login('teacher@school.test', 'bad');
    await login('teacher@school.test');
    const events = await t.db.loginEvent.findMany({ orderBy: { occurredAt: 'asc' } });
    expect(events.map((e) => e.outcome).sort()).toEqual(['BAD_PASSWORD', 'SUCCESS']);
    expect(JSON.stringify(events)).not.toContain('teacher@school.test');
  });

  test('a malformed body is a 400 in the standard error shape', async () => {
    const res = await t.http().post('/api/v1/auth/login').set('Origin', ORIGIN).send({ identifier: 5 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  test('a browser on another origin cannot sign a user in', async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    const res = await t.http().post('/api/v1/auth/login').set('Origin', 'https://evil.test')
      .send({ identifier: 'teacher@school.test', password: PASSWORD, client: 'web' });
    expect(res.status).toBe(403);
  });
});

describe('sessions', () => {
  let c: Client;
  beforeEach(async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    c = await signIn(t, 'teacher@school.test');
  });

  test('no credentials means 401', async () => {
    expect((await t.http().get('/api/v1/me')).status).toBe(401);
  });

  test('logout ends the session immediately', async () => {
    expect((await c.get('/me')).status).toBe(200);
    expect((await c.post('/auth/logout')).status).toBe(204);
    expect((await c.get('/me')).status).toBe(401);
  });

  test('an idle staff session expires after 60 minutes', async () => {
    t.clock.advanceMinutes(61);
    expect((await c.get('/me')).status).toBe(401);
  });

  test('activity extends the idle window but not the 12 hour limit', async () => {
    for (let i = 0; i < 14; i++) {
      t.clock.advanceMinutes(50);
      expect((await c.get('/me')).status).toBe(200);
    }
    t.clock.advanceMinutes(30);
    expect((await c.get('/me')).status).toBe(401);
  });

  test('disabling the user ends existing sessions on the next request', async () => {
    await c.get('/me');
    await t.db.user.updateMany({ data: { status: 'DISABLED' } });
    expect((await c.get('/me')).status).toBe(401);
  });

  test('an unsafe request without the CSRF token is refused', async () => {
    const res = await t.http().post('/api/v1/auth/logout').set('Cookie', c.cookie).set('Origin', ORIGIN);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_FAILED');
  });

  test('an unsafe request from another origin is refused even with the token', async () => {
    const res = await t.http().post('/api/v1/auth/logout')
      .set('Cookie', c.cookie).set('Origin', 'https://evil.test').set('X-CSRF-Token', c.csrf);
    expect(res.status).toBe(403);
  });

  test('a mobile client receives a bearer token and needs no CSRF token', async () => {
    const res = await t.http().post('/api/v1/auth/login')
      .send({ identifier: 'teacher@school.test', password: PASSWORD, client: 'mobile' });
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    const out = await t.http().post('/api/v1/auth/logout').set('Authorization', `Bearer ${res.body.token}`);
    expect(out.status).toBe(204);
  });

  test('a user can list their sessions and revoke another of their own', async () => {
    const other = await signIn(t, 'teacher@school.test');
    const list = await c.get('/auth/sessions');
    expect(list.body.items).toHaveLength(2);
    const target = list.body.items.find((s: { current: boolean }) => !s.current);
    expect((await c.delete(`/auth/sessions/${target.id}`)).status).toBe(204);
    expect((await other.get('/me')).status).toBe(401);
    expect((await c.get('/me')).status).toBe(200);
  });

  test('somebody else’s session id is a 404', async () => {
    await t.createUser('other@school.test', ['TEACHER']);
    const other = await signIn(t, 'other@school.test');
    const theirs = (await other.get('/auth/sessions')).body.items[0].id;
    expect((await c.delete(`/auth/sessions/${theirs}`)).status).toBe(404);
    expect((await other.get('/me')).status).toBe(200);
  });
});

describe('two-factor authentication', () => {
  async function enrol() {
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    const c = await signIn(t, 'admin@school.test');
    const setup = await c.post('/auth/mfa/setup');
    expect(setup.status).toBe(200);
    const secret = setup.body.secret as string;
    const confirm = await c.post('/auth/mfa/confirm').send({ code: await code(secret) });
    expect(confirm.status).toBe(200);
    t.clock.advanceMinutes(2);
    return { c, secret, recovery: confirm.body.recoveryCodes as string[] };
  }
  const verify = (challengeToken: string, body: object) =>
    t.http().post('/api/v1/auth/mfa/verify').set('Origin', ORIGIN).send({ challengeToken, client: 'web', ...body });

  test('a role that requires MFA can do nothing but enrol until it has', async () => {
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    const c = await signIn(t, 'admin@school.test');
    expect((await c.get('/me')).body.mfaSetupRequired).toBe(true);
    const blocked = await c.get('/auth/sessions');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('MFA_SETUP_REQUIRED');
  });

  test('confirming enrolment unlocks the session and returns ten recovery codes once', async () => {
    const { c, recovery } = await enrol();
    expect(recovery).toHaveLength(10);
    expect((await c.get('/auth/sessions')).status).toBe(200);
  });

  test('the TOTP secret is encrypted at rest', async () => {
    const { secret } = await enrol();
    const f = await t.db.userMfaFactor.findFirstOrThrow();
    expect(Buffer.from(f.secretEncrypted).toString('latin1')).not.toContain(secret);
  });

  test('an enrolled user gets a challenge instead of a session', async () => {
    await enrol();
    const res = await login('admin@school.test');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('MFA_REQUIRED');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('a valid code completes sign-in', async () => {
    const { secret } = await enrol();
    const ch = (await login('admin@school.test')).body.challengeToken;
    const res = await verify(ch, { code: await code(secret) });
    expect(res.status).toBe(200);
    expect((await client(t, res).get('/auth/sessions')).status).toBe(200);
  });

  test('the same code cannot be used twice', async () => {
    const { secret } = await enrol();
    const otp = await code(secret);
    const a = (await login('admin@school.test')).body.challengeToken;
    const b = (await login('admin@school.test')).body.challengeToken;
    expect((await verify(a, { code: otp })).status).toBe(200);
    expect((await verify(b, { code: otp })).status).toBe(401);
  });

  test('a challenge dies after five wrong codes', async () => {
    const { secret } = await enrol();
    const ch = (await login('admin@school.test')).body.challengeToken;
    for (let i = 0; i < 5; i++) expect((await verify(ch, { code: 'abcdef' })).status).toBeGreaterThanOrEqual(400);
    expect((await verify(ch, { code: await code(secret) })).status).toBe(401);
  });

  test('a recovery code works exactly once', async () => {
    const { recovery } = await enrol();
    const a = (await login('admin@school.test')).body.challengeToken;
    expect((await verify(a, { recoveryCode: recovery[0] })).status).toBe(200);
    const b = (await login('admin@school.test')).body.challengeToken;
    expect((await verify(b, { recoveryCode: recovery[0] })).status).toBe(401);
  });

  test('enrolment cannot be restarted to replace a confirmed factor', async () => {
    const { c } = await enrol();
    expect((await c.post('/auth/mfa/setup')).status).toBe(409);
  });
});

describe('passwords', () => {
  const NEW = 'a much newer passphrase';
  let userId: string;
  beforeEach(async () => {
    userId = (await t.createUser('teacher@school.test', ['TEACHER'])).id;
  });

  test('changing the password needs the current one', async () => {
    const c = await signIn(t, 'teacher@school.test');
    const res = await c.post('/auth/password/change').send({ currentPassword: 'wrong', newPassword: NEW });
    expect(res.status).toBe(422);
  });

  test('changing the password revokes other sessions, keeps this one, and is audited', async () => {
    const c = await signIn(t, 'teacher@school.test');
    const other = await signIn(t, 'teacher@school.test');
    expect((await c.post('/auth/password/change').send({ currentPassword: PASSWORD, newPassword: NEW })).status).toBe(204);
    expect((await other.get('/me')).status).toBe(401);
    expect((await c.get('/me')).status).toBe(200);
    expect((await login('teacher@school.test', NEW)).status).toBe(200);
    const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'auth.password.changed' } });
    expect(audit.actorUserId).toBe(userId);
    expect(JSON.stringify([audit.before, audit.after])).not.toContain(NEW);
  });

  test.each([['nine char'.slice(0, 9)], ['password123'], ['qwertyuiop']])('staff cannot choose %s', async (pw) => {
    const c = await signIn(t, 'teacher@school.test');
    const res = await c.post('/auth/password/change').send({ currentPassword: PASSWORD, newPassword: pw });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('WEAK_PASSWORD');
  });

  test('a parent may choose an eight character password', async () => {
    await t.createUser('parent@home.test', ['PARENT']);
    const c = await signIn(t, 'parent@home.test');
    expect((await c.post('/auth/password/change').send({ currentPassword: PASSWORD, newPassword: 'kx7#pQ2m' })).status).toBe(204);
  });

  const forgot = (identifier: string) =>
    t.http().post('/api/v1/auth/password/forgot').set('Origin', ORIGIN).send({ identifier });
  const reset = (token: string) =>
    t.http().post('/api/v1/auth/password/reset').set('Origin', ORIGIN).send({ token, newPassword: NEW });
  const link = () => /#token=([\w-]+)/.exec(t.mail.sent.at(-1)!.text)![1]!;

  test('forgot-password answers identically for known and unknown identifiers', async () => {
    const known = await forgot('teacher@school.test');
    const unknown = await forgot('nobody@school.test');
    expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    expect(t.mail.sent.map((m) => m.to)).toEqual(['teacher@school.test']);
  });

  test('a reset link works once and signs out every session', async () => {
    const c = await signIn(t, 'teacher@school.test');
    await forgot('teacher@school.test');
    const token = link();
    expect((await reset(token)).status).toBe(204);
    expect((await c.get('/me')).status).toBe(401);
    expect((await login('teacher@school.test', NEW)).status).toBe(200);
    expect((await reset(token)).status).toBe(422);
  });

  test('a reset link expires after 30 minutes', async () => {
    await forgot('teacher@school.test');
    t.clock.advanceMinutes(31);
    expect((await reset(link())).status).toBe(422);
  });

  test('the raw reset token is not stored', async () => {
    await forgot('teacher@school.test');
    expect(await t.db.authToken.count({ where: { tokenHash: link() } })).toBe(0);
  });
});

describe('one-time code sign-in for parents', () => {
  const phone = '+919876543210';
  beforeEach(async () => {
    await t.createUser(phone, ['PARENT'], { phone });
  });
  const ask = (p = phone) => t.http().post('/api/v1/auth/otp/request').set('Origin', ORIGIN).send({ phone: p });
  const verify = (c: string) => t.http().post('/api/v1/auth/otp/verify').set('Origin', ORIGIN).send({ phone, code: c, client: 'web' });
  const sent = () => /\b(\d{6})\b/.exec(t.mail.sent.at(-1)!.text)![1]!;
  const wrong = () => (sent() === '000000' ? '111111' : '000000');

  test('the texted code signs the parent in', async () => {
    expect((await ask()).status).toBe(202);
    expect(t.mail.sent.at(-1)).toMatchObject({ channel: 'SMS', to: phone });
    const res = await verify(sent());
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('SIGNED_IN');
  });

  test('a code works once', async () => {
    await ask();
    const c = sent();
    expect((await verify(c)).status).toBe(200);
    expect((await verify(c)).status).toBe(401);
  });

  test('five wrong tries burn the code', async () => {
    await ask();
    for (let i = 0; i < 5; i++) expect((await verify(wrong())).status).toBe(401);
    expect((await verify(sent())).status).toBe(401);
  });

  test('a code expires after five minutes', async () => {
    await ask();
    t.clock.advanceMinutes(6);
    expect((await verify(sent())).status).toBe(401);
  });

  test('a fourth request within 15 minutes is refused', async () => {
    for (let i = 0; i < 3; i++) expect((await ask()).status).toBe(202);
    expect((await ask()).status).toBe(429);
  });

  test('an unknown number gets the same answer and no text', async () => {
    const res = await ask('+919000000000');
    expect(res.status).toBe(202);
    expect(t.mail.sent).toHaveLength(0);
  });

  test('staff whose role requires MFA cannot use a text message to get in', async () => {
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN'], { phone: '+919111111111' });
    await ask('+919111111111');
    expect(t.mail.sent).toHaveLength(0);
  });
});
