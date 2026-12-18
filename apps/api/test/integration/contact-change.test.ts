/** Batch 5: a parent changing their own email address or mobile number, with a code sent to the new one. */
import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';
import { buildSchool, ok, type School } from '../support/school.js';

let t: Ctx;
let s: School;
let parent: Client;
let other: Client;
const OLD = 'kiran.parent@school.test';

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  s = await buildSchool(t);
  parent = await s.parentOf(s.kiran, OLD);
  other = await s.parentOf(s.zoya, 'zoya.parent@school.test');
  t.mail.sent.length = 0;
});

const ask = (c: Client, kind: 'EMAIL' | 'PHONE', value: string) => c.post('/me/contact/code').send({ kind, value });
const verify = (c: Client, kind: 'EMAIL' | 'PHONE', value: string, code: string) => c.post('/me/contact/verify').send({ kind, value, code });
const codeSentTo = (to: string) => /\b(\d{6})\b/.exec(t.mail.sent.filter((m) => m.to === to).at(-1)?.text ?? '')?.[1] ?? '';
const login = (identifier: string) => t.http().post('/api/v1/auth/login').set('Origin', ORIGIN).send({ identifier, password: PASSWORD, client: 'web' });

describe('changing an email address', () => {
  const NEW = 'new.address@example.test';

  test('a code goes to the new address, and entering it moves the sign-in there', async () => {
    ok(await ask(parent, 'EMAIL', NEW));
    const code = codeSentTo(NEW);
    expect(code).toMatch(/^\d{6}$/);
    ok(await verify(parent, 'EMAIL', NEW, code));
    expect((await login(NEW)).status).toBe(200);
    expect((await login(OLD)).status).toBe(401);
    expect((await t.db.person.findFirstOrThrow({ where: { email: NEW } })).email).toBe(NEW);
  });

  test('the old address is told, so a hijacked session cannot change it quietly', async () => {
    ok(await ask(parent, 'EMAIL', NEW));
    ok(await verify(parent, 'EMAIL', NEW, codeSentTo(NEW)));
    expect(t.mail.sent.some((m) => m.to === OLD && m.text.includes('changed'))).toBe(true);
  });

  test('a wrong code changes nothing, and five wrong tries burn the code', async () => {
    ok(await ask(parent, 'EMAIL', NEW));
    const code = codeSentTo(NEW);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await verify(parent, 'EMAIL', NEW, wrong)).status).toBe(422);
    expect((await verify(parent, 'EMAIL', NEW, code)).status).toBe(422);
    expect((await login(OLD)).status).toBe(200);
  });

  test('a code stops working after five minutes', async () => {
    ok(await ask(parent, 'EMAIL', NEW));
    const code = codeSentTo(NEW);
    t.clock.advanceMinutes(6);
    expect((await verify(parent, 'EMAIL', NEW, code)).status).toBe(422);
  });

  test('an address that is already in use gets no code, and the answer does not say so', async () => {
    const res = await ask(parent, 'EMAIL', 'zoya.parent@school.test');
    expect(res.status).toBe(200);
    expect(t.mail.sent.filter((m) => m.to === 'zoya.parent@school.test')).toEqual([]);
  });

  test("somebody else's code cannot be used", async () => {
    ok(await ask(parent, 'EMAIL', NEW));
    const code = codeSentTo(NEW);
    expect((await verify(other, 'EMAIL', NEW, code)).status).toBe(422);
  });

  test('only a few codes can be asked for in a short while', async () => {
    for (let i = 0; i < 3; i++) ok(await ask(parent, 'EMAIL', `try${i}@example.test`));
    expect((await ask(parent, 'EMAIL', 'try4@example.test')).status).toBe(429);
  });

  test('a malformed address is refused', async () => {
    expect((await ask(parent, 'EMAIL', 'not-an-email')).status).toBe(400);
  });
});

describe('changing a mobile number', () => {
  const NEW = '+919876500123';

  test('a code goes to the new number, and entering it saves it', async () => {
    ok(await ask(parent, 'PHONE', NEW));
    const code = codeSentTo(NEW);
    expect(code).toMatch(/^\d{6}$/);
    ok(await verify(parent, 'PHONE', NEW, code));
    expect((await t.db.person.findFirstOrThrow({ where: { email: OLD } })).primaryPhone).toBe(NEW);
  });

  test('a number without a country code is refused', async () => {
    expect((await ask(parent, 'PHONE', '9876500123')).status).toBe(400);
  });
});

describe('who may use it', () => {
  test('staff keep their contact details with HR', async () => {
    expect((await ask(s.meera, 'EMAIL', 'meera.new@example.test')).status).toBe(403);
  });

  test('a signed-out visitor cannot', async () => {
    expect((await t.http().post('/api/v1/me/contact/code').set('Origin', ORIGIN).send({ kind: 'EMAIL', value: 'a@example.test' })).status).toBe(401);
  });

  test('a student account cannot either', async () => {
    t.mail.sent.length = 0;
    ok(await s.admin.post(`/students/${s.divya}/account`).send({ email: 'divya.student@school.test' }));
    const token = /#token=([\w-]+)/.exec(t.mail.sent.at(-1)!.text)![1]!;
    await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN).send({ token, newPassword: PASSWORD });
    const student = await signIn(t, 'divya.student@school.test');
    expect((await ask(student, 'EMAIL', 'x@example.test')).status).toBe(403);
  });
});
