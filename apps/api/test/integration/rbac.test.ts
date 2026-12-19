import { RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DiscoveryModule } from '@nestjs/core';
import { AppModule } from '../../src/app.module.js';
import { ROUTE_ACCESS, type RouteAccess } from '../../src/modules/iam/http/decorators.js';
import { startApp, signIn, PASSWORD, ORIGIN, type Ctx, type Client } from '../support/app.js';

let t: Ctx;
beforeAll(async () => {
  t = await startApp();
}, 120_000);
afterAll(() => t?.close());
beforeEach(() => t.reset());

/** Sign in as a user whose role needs MFA, with the second factor already satisfied. */
async function asVerified(identifier: string): Promise<Client> {
  const user = await t.db.user.findUniqueOrThrow({ where: { loginIdentifier: identifier } });
  const roles = await t.db.userRole.findMany({ where: { userId: user.id }, include: { role: true } });
  const needs = roles.some((r) => r.role.mfaRequired);
  if (needs) await t.db.role.updateMany({ data: { mfaRequired: false } });
  const c = await signIn(t, identifier);
  if (needs) {
    await t.db.session.updateMany({ where: { userId: user.id }, data: { mfaVerifiedAt: new Date() } });
    await t.db.role.updateMany({
      where: { key: { in: ['SCHOOL_ADMIN', 'PRINCIPAL', 'ACCOUNTANT'] } },
      data: { mfaRequired: true },
    });
  }
  return c;
}

describe('every route declares who may call it', () => {
  test('no handler is missing an access decorator, and the public list is exactly this', async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule, DiscoveryModule] }).compile();
    const discovery = mod.get(DiscoveryService);
    const scanner = new MetadataScanner();
    const undeclared: string[] = [];
    const open: string[] = [];
    for (const wrapper of discovery.getControllers()) {
      const cls = wrapper.metatype as { name: string; prototype: Record<string, object> };
      const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '');
      for (const name of scanner.getAllMethodNames(cls.prototype)) {
        const fn = cls.prototype[name]!;
        const method = Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod | undefined;
        if (method === undefined) continue;
        const path = [base, String(Reflect.getMetadata(PATH_METADATA, fn) ?? '')]
          .join('/')
          .replace(/^\/+|\/+$/g, '')
          .replace(/\/{2,}/g, '/');
        const id = `${RequestMethod[method]} ${path}`;
        const access = (Reflect.getMetadata(ROUTE_ACCESS, fn) ?? Reflect.getMetadata(ROUTE_ACCESS, cls)) as
          | RouteAccess
          | undefined;
        if (!access) undeclared.push(id);
        else if (access.kind === 'public') open.push(id);
      }
    }
    await mod.close();
    expect(undeclared).toEqual([]);
    // Adding an unauthenticated route is a security decision: it has to be added here on purpose.
    expect(open.sort()).toEqual(
      [
        'GET health/live',
        'GET health/ready',
        'GET public/enquiry-options',
        'GET public/news',
        'GET public/site-image/:slug',
        'GET public/site-menu',
        'GET public/admission-options',
        'GET public/calendar-feed/:token',
        'GET mobile/min-version',
        'GET public/site/:slug',
        'GET public/verify/:code',
        'POST ingest/device-events',
        'POST public/enquiries',
        'POST public/applications',
        'POST public/applications/track',
        'POST auth/invite/accept',
        'POST auth/login',
        'POST auth/mfa/verify',
        'POST auth/otp/request',
        'POST auth/otp/verify',
        'POST auth/password/forgot',
        'POST auth/password/reset',
        'POST ingest/backup-runs',
        'POST webhooks/razorpay',
        'POST webhooks/resend',
      ].sort(),
    );
  });
});

describe('permission checks', () => {
  test.each(['/users', '/roles', '/permissions', '/audit-events', '/audit/integrity'])(
    'GET %s is 401 anonymously and 403 for a teacher',
    async (path) => {
      expect((await t.http().get(`/api/v1${path}`)).status).toBe(401);
      await t.createUser('teacher@school.test', ['TEACHER']);
      const c = await signIn(t, 'teacher@school.test');
      expect((await c.get(path)).status).toBe(403);
    },
  );

  test('a role that has expired grants nothing', async () => {
    const u = await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    const c = await asVerified('admin@school.test');
    expect((await c.get('/users')).status).toBe(200);
    await t.db.userRole.updateMany({ where: { userId: u.id }, data: { validUntil: new Date('2021-01-01') } });
    expect((await c.get('/users')).status).toBe(403);
  });
});

describe('user accounts', () => {
  let admin: Client;
  let adminId: string;
  beforeEach(async () => {
    adminId = (await t.createUser('admin@school.test', ['SCHOOL_ADMIN'])).id;
    admin = await asVerified('admin@school.test');
  });

  test('an invited person sets a password from the emailed link and can then sign in', async () => {
    const res = await admin.post('/users').send({ email: 'new@school.test', firstName: 'Meera', lastName: 'Iyer' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('INVITED');
    expect(JSON.stringify(res.body)).not.toMatch(/token/i);
    const token = /#token=([\w-]+)/.exec(t.mail.sent.at(-1)!.text)![1]!;
    const accept = await t.http().post('/api/v1/auth/invite/accept').set('Origin', ORIGIN)
      .send({ token, newPassword: PASSWORD });
    expect(accept.status).toBe(204);
    await signIn(t, 'new@school.test');
  });

  test('the same email cannot be invited twice', async () => {
    const body = { email: 'new@school.test', firstName: 'Meera' };
    expect((await admin.post('/users').send(body)).status).toBe(201);
    expect((await admin.post('/users').send(body)).status).toBe(409);
  });

  test('the list is cursor paginated and never exposes password hashes', async () => {
    for (let i = 0; i < 3; i++) await t.createUser(`t${i}@school.test`);
    const first = await admin.get('/users?limit=3');
    expect(first.body.items).toHaveLength(3);
    const second = await admin.get(`/users?limit=3&cursor=${first.body.nextCursor}`);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    expect(JSON.stringify(first.body)).not.toMatch(/argon2|passwordHash/);
  });

  test('disabling an account signs it out, records the reason, and can be undone', async () => {
    const u = await t.createUser('teacher@school.test', ['TEACHER']);
    const teacher = await signIn(t, 'teacher@school.test');
    const res = await admin.post(`/users/${u.id}/transitions`).send({ to: 'DISABLED', reason: 'Left the school' });
    expect(res.status).toBe(200);
    expect((await teacher.get('/me')).status).toBe(401);
    expect(await t.db.session.count({ where: { userId: u.id, revokedAt: null } })).toBe(0);
    const ev = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'user.disabled' } });
    expect(ev.reason).toBe('Left the school');
    expect((await admin.post(`/users/${u.id}/transitions`).send({ to: 'ACTIVE', reason: 'Rejoined' })).status).toBe(200);
  });

  test('the last active administrator cannot be disabled', async () => {
    const res = await admin.post(`/users/${adminId}/transitions`).send({ to: 'DISABLED', reason: 'oops' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('LAST_ADMIN');
  });
});

describe('roles', () => {
  let admin: Client;
  let adminId: string;
  let teacherId: string;
  beforeEach(async () => {
    adminId = (await t.createUser('admin@school.test', ['SCHOOL_ADMIN'])).id;
    teacherId = (await t.createUser('teacher@school.test', ['TEACHER'])).id;
    admin = await asVerified('admin@school.test');
  });

  test('a granted role takes effect on the next request and a revoked one stops on the next', async () => {
    const teacher = await signIn(t, 'teacher@school.test');
    expect((await teacher.get('/roles')).status).toBe(403);
    const role = await admin.post('/roles').send({
      key: 'ROLE_VIEWER', name: 'Role viewer', description: 'Can see roles',
      grants: [{ permission: 'roles.read', scope: 'ALL' }],
    });
    expect(role.status).toBe(201);
    // This test is about timing. That such a role requires two-step sign-in is covered in auth-hardening.test.ts.
    await t.db.role.update({ where: { key: 'ROLE_VIEWER' }, data: { mfaRequired: false } });
    const grant = await admin.post(`/users/${teacherId}/roles`).send({ roleKey: 'ROLE_VIEWER' });
    expect(grant.status).toBe(201);
    expect((await teacher.get('/roles')).status).toBe(200);
    expect((await admin.delete(`/user-roles/${grant.body.id}`)).status).toBe(204);
    expect((await teacher.get('/roles')).status).toBe(403);
  });

  test('a system role cannot be edited', async () => {
    const r = await t.db.role.findUniqueOrThrow({ where: { key: 'TEACHER' } });
    const res = await admin.put(`/roles/${r.id}`).send({ name: 'x', description: 'x', grants: [] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SYSTEM_ROLE');
  });

  test('nobody can put a permission they do not hold into a role', async () => {
    const manager = await t.db.role.create({ data: { key: 'ROLE_EDITOR', name: 'e', description: 'e' } });
    const perm = await t.db.permission.findUniqueOrThrow({ where: { key: 'roles.manage' } });
    await t.db.rolePermission.create({ data: { roleId: manager.id, permissionId: perm.id, scope: 'ALL' } });
    const u = await t.createUser('editor@school.test', ['ROLE_EDITOR']);
    expect(u.id).toBeTruthy();
    const editor = await signIn(t, 'editor@school.test');
    const res = await editor.post('/roles').send({
      key: 'SNEAKY', name: 's', description: 's', grants: [{ permission: 'audit.read', scope: 'ALL' }],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PERMISSION_NOT_HELD');
  });

  test('nobody can grant a role to themselves', async () => {
    const res = await admin.post(`/users/${adminId}/roles`).send({ roleKey: 'PRINCIPAL' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SELF_GRANT');
  });

  test('a non-administrator cannot grant a role carrying more than they hold', async () => {
    await t.createUser('principal@school.test', ['PRINCIPAL']);
    const c = await asVerified('principal@school.test');
    const role = await admin.post('/roles').send({
      key: 'SETTINGS_EDITOR', name: 's', description: 's', grants: [{ permission: 'settings.manage', scope: 'ALL' }],
    });
    expect(role.status).toBe(201);
    const res = await c.post(`/users/${teacherId}/roles`).send({ roleKey: 'SETTINGS_EDITOR' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PERMISSION_NOT_HELD');
  });

  describe('making someone a School Administrator', () => {
    let grantId: string;
    beforeEach(async () => {
      const res = await admin.post(`/users/${teacherId}/roles`).send({ roleKey: 'SCHOOL_ADMIN' });
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('PENDING');
      grantId = res.body.id;
    });

    test('grants nothing until a second person approves', async () => {
      const teacher = await signIn(t, 'teacher@school.test');
      expect((await teacher.get('/me')).body.roles).toEqual(['TEACHER']);
    });

    test('cannot be approved by the person who requested it', async () => {
      const res = await admin.post(`/user-roles/${grantId}/approve`);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('SELF_APPROVAL');
    });

    test('can be approved by the Principal', async () => {
      await t.createUser('principal@school.test', ['PRINCIPAL']);
      const c = await asVerified('principal@school.test');
      expect((await c.post(`/user-roles/${grantId}/approve`)).status).toBe(200);
      const row = await t.db.userRole.findUniqueOrThrow({ where: { id: grantId } });
      expect(row.status).toBe('ACTIVE');
    });

    test('cannot be approved by someone who merely holds roles.assign', async () => {
      const role = await admin.post('/roles').send({
        key: 'ASSIGNER', name: 'a', description: 'a', grants: [{ permission: 'roles.assign', scope: 'ALL' }],
      });
      expect(role.status).toBe(201);
      await t.createUser('assigner@school.test', ['ASSIGNER']);
      const c = await signIn(t, 'assigner@school.test');
      expect((await c.post(`/user-roles/${grantId}/approve`)).status).toBe(403);
    });
  });

  test('the last administrator role grant cannot be revoked', async () => {
    const g = await t.db.userRole.findFirstOrThrow({ where: { userId: adminId } });
    const res = await admin.delete(`/user-roles/${g.id}`);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('LAST_ADMIN');
  });
});

describe('audit explorer', () => {
  test('lists events newest first and reports an intact chain', async () => {
    await t.createUser('admin@school.test', ['SCHOOL_ADMIN']);
    const admin = await asVerified('admin@school.test');
    await admin.post('/users').send({ email: 'a@school.test', firstName: 'A' });
    await admin.post('/users').send({ email: 'b@school.test', firstName: 'B' });
    const res = await admin.get('/audit-events?action=user.invited');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(Number(res.body.items[0].seq)).toBeGreaterThan(Number(res.body.items[1].seq));
    expect((await admin.get('/audit/integrity')).body).toEqual({ intact: true, firstBrokenSeq: null });
  });
});
