import { createHmac } from 'node:crypto';
import { sha256 } from '../../src/common/crypto.js';
import { nextNumber } from '../../src/modules/platform/index.js';
import { startApp, signIn, type Ctx, type Client } from '../support/app.js';

const WEBHOOK_KEY = Buffer.from('a-test-only-webhook-signing-key!');
let t: Ctx;
let admin: Client;
beforeAll(async () => {
  process.env.RESEND_WEBHOOK_SECRET = `whsec_${WEBHOOK_KEY.toString('base64')}`;
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(async () => {
  await t.reset();
  const u = await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
  await t.db.role.update({ where: { key: 'SCHOOL_ADMIN' }, data: { mfaRequired: false } });
  admin = await signIn(t, 'admin@school.test');
  expect(u.id).toBeTruthy();
});

describe('health', () => {
  test('ready reports the database and cache', async () => {
    const res = await t.http().get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', cache: 'ok' } });
  });
});

describe('school profile (M092)', () => {
  const profile = {
    name: 'Example Public School',
    legalName: 'Example Education Trust',
    board: 'CBSE',
    address: { line1: '1 School Road', city: 'Pune', state: 'Maharashtra', postalCode: '411001' },
    phone: '+912012345678',
    email: 'office@example.test',
  };

  test('is empty until first set', async () => {
    const res = await admin.get('/school-profile');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ profile: null });
  });

  test('can be created, read back and is audited', async () => {
    expect((await admin.put('/school-profile').send(profile)).status).toBe(200);
    expect((await admin.get('/school-profile')).body.profile.name).toBe(profile.name);
    expect(await t.db.auditEvent.count({ where: { action: 'school_profile.created' } })).toBe(1);
  });

  test('a save based on an outdated copy is refused', async () => {
    const first = (await admin.put('/school-profile').send(profile)).body.profile;
    const second = await admin.put('/school-profile').send({ ...profile, name: 'New name', updatedAt: first.updatedAt });
    expect(second.status).toBe(200);
    const stale = await admin.put('/school-profile').send({ ...profile, name: 'Lost update', updatedAt: first.updatedAt });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_RECORD');
  });

  test('a teacher can read it and cannot change it', async () => {
    await t.createUser('teacher@school.test', ['TEACHER']);
    const teacher = await signIn(t, 'teacher@school.test');
    expect((await teacher.get('/school-profile')).status).toBe(200);
    expect((await teacher.put('/school-profile').send(profile)).status).toBe(403);
  });
});

describe('settings (M100)', () => {
  test('unset settings report their defaults', async () => {
    const res = await admin.get('/settings');
    expect(res.status).toBe(200);
    const s = res.body.items.find((x: { key: string }) => x.key === 'attendance.minimumPercent');
    expect(s).toMatchObject({ value: 75, isDefault: true });
  });

  test('a valid change is stored and audited with before and after', async () => {
    expect((await admin.put('/settings/attendance.minimumPercent').send({ value: 80 })).status).toBe(200);
    const ev = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'setting.changed' } });
    expect(ev.before).toMatchObject({ value: 75 });
    expect(ev.after).toMatchObject({ value: 80 });
  });

  test.each([
    ['attendance.minimumPercent', 140],
    ['hostel.missingEscalationMinutes', 120],
    ['fees.lateFeeGraceDays', -1],
    ['attendance.minimumPercent', 'lots'],
  ])('%s refuses %p', async (key, value) => {
    const res = await admin.put(`/settings/${key}`).send({ value });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SETTING_OUT_OF_RANGE');
  });

  test('a key the code does not know is a 404', async () => {
    expect((await admin.put('/settings/security.disableEverything').send({ value: true })).status).toBe(404);
  });
});

describe('number sequences', () => {
  const take = (key: string) => t.db.$transaction((tx) => nextNumber(tx, key, t.clock.now()), { maxWait: 20_000, timeout: 20_000 });

  test('formats the configured pattern', async () => {
    const value = await take('receipt');
    expect(value).toMatch(/^RCP\/\d{4}-\d{2}\/000001$/);
  });

  test('40 simultaneous callers get 1..40 with no gap and no duplicate', async () => {
    const values = await Promise.all(Array.from({ length: 40 }, () => take('receipt')));
    const nums = values.map((v) => Number(v.split('/').at(-1))).sort((a, b) => a - b);
    expect(nums).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });

  test('a rolled-back transaction does not use up a number', async () => {
    await expect(
      t.db.$transaction(async (tx) => {
        await nextNumber(tx, 'receipt', t.clock.now());
        throw new Error('payment failed');
      }),
    ).rejects.toThrow('payment failed');
    expect(await take('receipt')).toMatch(/000001$/);
  });

  test('a financial-year series starts again on 1 April in India', async () => {
    const at = (iso: string) => t.db.$transaction((tx) => nextNumber(tx, 'receipt', new Date(iso)));
    expect(await at('2027-03-31T23:00:00+05:30')).toBe('RCP/2026-27/000001');
    expect(await at('2027-04-01T00:30:00+05:30')).toBe('RCP/2027-28/000001');
  });

  test('an administrator can raise the next number but not lower it', async () => {
    await take('receipt');
    expect((await admin.put('/number-sequences/receipt').send({ nextValue: 500 })).status).toBe(200);
    expect(await take('receipt')).toMatch(/000500$/);
    const res = await admin.put('/number-sequences/receipt').send({ nextValue: 10 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SEQUENCE_CANNOT_DECREASE');
  });
});

describe('integrations (M096)', () => {
  test('can be configured with non-secret values', async () => {
    const res = await admin.put('/integrations/RESEND').send({
      enabled: true, secretRef: 'erp/staging/resend', config: { fromName: 'School Office' },
    });
    expect(res.status).toBe(200);
    expect((await admin.get('/integrations')).body.items).toHaveLength(1);
  });

  test.each(['apiKey', 'webhookSecret', 'password', 'accessToken'])('refuses to store %s in config', async (k) => {
    const res = await admin.put('/integrations/RESEND').send({ enabled: true, secretRef: 'x', config: { [k]: 'abc' } });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SECRET_IN_CONFIG');
  });
});

describe('Resend webhook intake', () => {
  const body = JSON.stringify({ type: 'email.delivered', data: { email_id: 'e1' } });
  function send(o: { id?: string; signature?: string; payload?: string } = {}) {
    const id = o.id ?? 'msg_1';
    const ts = String(Math.floor(Date.now() / 1000));
    const mac = createHmac('sha256', WEBHOOK_KEY).update(`${id}.${ts}.${body}`).digest('base64');
    return t.http().post('/api/v1/webhooks/resend')
      .set('Content-Type', 'application/json')
      .set('svix-id', id).set('svix-timestamp', ts).set('svix-signature', o.signature ?? `v1,${mac}`)
      .send(o.payload ?? body);
  }

  test('a correctly signed event is stored', async () => {
    expect((await send()).status).toBe(200);
    expect(await t.db.webhookEvent.count({ where: { provider: 'RESEND', externalId: 'msg_1' } })).toBe(1);
  });

  test('a replay is acknowledged and stored once', async () => {
    await send();
    expect((await send()).status).toBe(200);
    expect(await t.db.webhookEvent.count()).toBe(1);
    expect(await t.db.outboxEvent.count({ where: { type: 'webhook.received' } })).toBe(1);
  });

  test('a bad signature is refused and nothing is stored', async () => {
    expect((await send({ signature: 'v1,AAAA' })).status).toBe(400);
    expect(await t.db.webhookEvent.count()).toBe(0);
  });

  test('a body altered after signing is refused', async () => {
    expect((await send({ payload: body.replace('delivered', 'bounced') })).status).toBe(400);
  });
});

describe('backup reporting (M097)', () => {
  const key = 'test-only-ingest-key';
  const run = { kind: 'LOGICAL', status: 'SUCCESS', startedAt: '2026-12-16T01:00:00Z', location: 's3://backups/x.dump' };
  const post = (k?: string) => {
    const r = t.http().post('/api/v1/ingest/backup-runs');
    return (k ? r.set('X-Api-Key', k) : r).send(run);
  };
  const client = (scopes: string[], over: object = {}) =>
    t.db.apiClient.create({ data: { name: 'backup job', keyHash: sha256(key), scopes, expiresAt: new Date(Date.now() + 3_600_000), ...over } });

  test('needs an API key', async () => {
    expect((await post()).status).toBe(401);
    expect((await post('wrong')).status).toBe(401);
  });

  test('a key with the right scope records a run that administrators can see', async () => {
    await client(['backups.report']);
    expect((await post(key)).status).toBe(201);
    const list = await admin.get('/system/backups');
    expect(list.body.items).toMatchObject([{ kind: 'LOGICAL', status: 'SUCCESS' }]);
  });

  test.each([
    ['without the scope', ['other'], {}],
    ['that has expired', ['backups.report'], { expiresAt: new Date(Date.now() - 1000) }],
    ['that was revoked', ['backups.report'], { revokedAt: new Date() }],
  ])('a key %s is refused', async (_n, scopes, over) => {
    await client(scopes as string[], over);
    expect((await post(key)).status).toBe(401);
  });
});
