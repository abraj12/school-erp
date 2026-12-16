import { Logger } from '@nestjs/common';
import { generate } from 'otplib';
import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';
import { loadConfig } from '../../src/common/config.js';
import { buildMessenger } from '../../src/modules/iam/infra/messenger.factory.js';
import { syncSystemRoles } from '../../src/modules/iam/application/roles.seed.js';

let t: Ctx;

beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(() => t.reset());

describe('guessing the two-step code with a stolen password', () => {
  let secret: string;
  const login = () => t.http().post('/api/v1/auth/login').set('Origin', ORIGIN).send({ identifier: 'admin@school.test', password: PASSWORD, client: 'web' });
  const verify = (challengeToken: string, code: string) =>
    t.http().post('/api/v1/auth/mfa/verify').set('Origin', ORIGIN).send({ challengeToken, code, client: 'web' });
  const challenge = async () => (await login()).body.challengeToken as string;
  const wrong = async (times: number) => {
    let ch = await challenge();
    for (let i = 0; i < times; i++) {
      if (i > 0 && i % 5 === 0) ch = await challenge();
      await verify(ch, '000000x'.slice(0, 6).replace(/./g, 'a'));
    }
  };
  const goodCode = () => generate({ secret, epoch: Math.floor(t.clock.now().getTime() / 1000) });

  beforeEach(async () => {
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    const c = await signIn(t, 'admin@school.test');
    secret = (await c.post('/auth/mfa/setup')).body.secret;
    expect((await c.post('/auth/mfa/confirm').send({ code: await generate({ secret }) })).status).toBeLessThan(300);
    t.clock.advanceMinutes(2);
  });

  test('asking for a new challenge does not buy more guesses', async () => {
    await wrong(10);
    const res = await verify(await challenge(), await goodCode());
    expect(res.status).toBe(429);
  });

  test('the right person can still get in after a few typos', async () => {
    await wrong(4);
    expect((await verify(await challenge(), await goodCode())).status).toBe(200);
  });

  test('a successful sign-in resets the count', async () => {
    await wrong(8);
    expect((await verify(await challenge(), await goodCode())).status).toBe(200);
    t.clock.advanceMinutes(1.1);
    await wrong(8);
    expect((await verify(await challenge(), await goodCode())).status).toBe(200);
  });

  test('the block lifts after the window', async () => {
    await wrong(10);
    t.clock.advanceMinutes(16);
    expect((await verify(await challenge(), await goodCode())).status).toBe(200);
  });
});

describe('message bodies in logs', () => {
  const printed = async (env: string) => {
    const calls: unknown[][] = [];
    const original = Logger.prototype.log;
    Logger.prototype.log = (...args: unknown[]) => void calls.push(args);
    try {
      const config = { ...loadConfig(), NODE_ENV: env, RESEND_API_KEY: undefined } as unknown as Parameters<typeof buildMessenger>[0];
      await buildMessenger(config).send({ channel: 'EMAIL', to: 'someone@example.test', text: 'reset-link-token-12345' });
      return JSON.stringify(calls);
    } finally {
      Logger.prototype.log = original;
    }
  };

  test('are printed on a developer machine, where that is how you get your invite link', async () => {
    expect(await printed('development')).toContain('reset-link-token-12345');
  });

  test('are never printed on staging', async () => {
    expect(await printed('staging')).not.toContain('reset-link-token-12345');
  });
});

describe('custom roles', () => {
  let admin: Client;
  const make = async (key: string, grants: { permission: string; scope: string }[]) => {
    const res = await admin.post('/roles').send({ key, name: key, description: key, grants });
    expect(res.status).toBe(201);
    return res.body as { id: string; mfaRequired: boolean };
  };
  const grantTo = async (roleKey: string) => {
    const user = await t.createUser(`${roleKey.toLowerCase()}@school.test`, []);
    return admin.post(`/users/${user.id}/roles`).send({ roleKey });
  };

  beforeEach(async () => {
    await t.db.role.updateMany({ data: { mfaRequired: false } });
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    admin = await signIn(t, 'admin@school.test');
  });

  test('one that can read the audit log requires two-step sign-in', async () => {
    expect((await make('AUDIT_HELPER', [{ permission: 'audit.read', scope: 'ALL' }])).mfaRequired).toBe(true);
  });

  test('one that only holds what any member of staff holds does not', async () => {
    expect((await make('ROOM_HELPER', [{ permission: 'rooms.read', scope: 'ALL' }])).mfaRequired).toBe(false);
  });

  test('widening a teacher permission to the whole school requires it', async () => {
    expect((await make('ALL_ATTENDANCE', [{ permission: 'student_leave.manage', scope: 'ALL' }])).mfaRequired).toBe(true);
  });

  test('adding a privileged permission to an existing role turns it on', async () => {
    const role = await make('GROWING', [{ permission: 'rooms.read', scope: 'ALL' }]);
    const res = await admin.put(`/roles/${role.id}`).send({ name: 'GROWING', description: 'GROWING', grants: [{ permission: 'audit.read', scope: 'ALL' }] });
    expect(res.body.mfaRequired).toBe(true);
  });

  test.each(['roles.assign', 'roles.manage', 'users.manage'])('one holding %s waits for a second person before it takes effect', async (permission) => {
    await make('POWERFUL', [{ permission, scope: 'ALL' }]);
    expect((await grantTo('POWERFUL')).body.status).toBe('PENDING');
  });

  test('an ordinary one takes effect at once', async () => {
    await make('ROOM_HELPER', [{ permission: 'rooms.read', scope: 'ALL' }]);
    expect((await grantTo('ROOM_HELPER')).body.status).toBe('ACTIVE');
  });
});

describe('built-in roles that can grant access', () => {
  const grant = async (granterRole: string, roleKey: string) => {
    await t.db.role.updateMany({ data: { mfaRequired: false } });
    await t.createUser('granter@school.test', [granterRole]);
    const c = await signIn(t, 'granter@school.test');
    const user = await t.createUser('newcomer@school.test', []);
    const res = await c.post(`/users/${user.id}/roles`).send({ roleKey });
    expect(res.status).toBe(201);
    return res.body.status as string;
  };

  test('a Principal cannot make another Principal on their own', async () => {
    expect(await grant('PRINCIPAL', 'PRINCIPAL')).toBe('PENDING');
  });

  test('an administrator can appoint the Principal of a new school', async () => {
    expect(await grant('SCHOOL_ADMIN', 'PRINCIPAL')).toBe('ACTIVE');
  });
});

describe('custom roles made before the MFA rule', () => {
  test('are reclassified when roles are synced', async () => {
    const permission = await t.db.permission.findFirstOrThrow({ where: { key: 'audit.read' } });
    const role = await t.db.role.create({ data: { key: 'OLD_AUDITOR', name: 'Old', description: 'Old', mfaRequired: false, permissions: { create: { permissionId: permission.id, scope: 'ALL' } } } });
    await syncSystemRoles(t.db);
    expect((await t.db.role.findUniqueOrThrow({ where: { id: role.id } })).mfaRequired).toBe(true);
  });
});
