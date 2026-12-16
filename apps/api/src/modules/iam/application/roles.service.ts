import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock.js';
import type { Db, Tx } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';
import type { Actor } from '../../../common/request-context.js';
import { DB } from '../../../common/tokens.js';
import type { Scope } from '../../../generated/prisma/client.js';
import { audit } from '../../audit/index.js';
import { AccessService, today } from './access.service.js';
import { assertAnotherAdminRemains } from './last-admin.js';
import { SYSTEM_ROLES } from './roles.seed.js';

type Grants = { permission: string; scope: Scope }[];

/** What a person can already do with a password alone: the grants of the built-in roles without two-step sign-in. */
const WITHOUT_MFA = new Set(
  SYSTEM_ROLES.filter((r) => !r.mfa).flatMap((r) => [
    ...(r.grants ?? []).map((k) => `${k}:ALL`),
    ...(r.assigned ?? []).map((k) => `${k}:ASSIGNED`),
  ]),
);
const needsMfa = (grants: Grants) => grants.some((g) => !WITHOUT_MFA.has(`${g.permission}:${g.scope}`));
/** Holding any of these lets a person give themselves or others more access, so a second person approves the grant. */
const NEEDS_SECOND_PERSON: ReadonlySet<string> = new Set(['roles.manage', 'roles.assign', 'users.manage']);

const view = {
  id: true,
  key: true,
  name: true,
  description: true,
  isSystem: true,
  mfaRequired: true,
  permissions: { select: { scope: true, permission: { select: { key: true } } } },
} as const;

@Injectable()
export class RolesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly access: AccessService,
  ) {}

  list() {
    return this.db.role.findMany({ select: view, orderBy: { name: 'asc' } });
  }

  permissions() {
    return this.db.permission.findMany({ select: { key: true, description: true, isSensitive: true }, orderBy: { key: 'asc' } });
  }

  private async assertHolds(actor: Actor, keys: string[]) {
    const held = (await this.access.forUser(actor.userId!)).permissions;
    const missing = [...new Set(keys)].filter((k) => !held.has(k));
    if (missing.length > 0) {
      throw errors.rule('PERMISSION_NOT_HELD', 'You can only give out permissions that you hold yourself.', { missing });
    }
  }

  private async writeGrants(tx: Tx, roleId: string, grants: Grants) {
    const ids = new Map((await tx.permission.findMany()).map((p) => [p.key, p.id]));
    await tx.rolePermission.deleteMany({ where: { roleId } });
    await tx.rolePermission.createMany({
      data: grants.map((g) => ({ roleId, permissionId: ids.get(g.permission)!, scope: g.scope })),
      skipDuplicates: true,
    });
  }

  async create(input: { key: string; name: string; description: string; grants: Grants }, actor: Actor) {
    await this.assertHolds(actor, input.grants.map((g) => g.permission));
    return this.db.$transaction(async (tx) => {
      if (await tx.role.count({ where: { key: input.key } })) throw errors.conflict('ROLE_EXISTS', 'A role with this key already exists.');
      const role = await tx.role.create({ data: { key: input.key, name: input.name, description: input.description, mfaRequired: needsMfa(input.grants), createdBy: actor.userId } });
      await this.writeGrants(tx, role.id, input.grants);
      await audit(tx, actor, { action: 'role.created', entityType: 'role', entityId: role.id, after: input });
      return tx.role.findUniqueOrThrow({ where: { id: role.id }, select: view });
    });
  }

  async update(id: string, input: { name: string; description: string; grants: Grants }, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.role.findUnique({ where: { id }, select: view });
      if (!before) throw errors.notFound();
      if (before.isSystem) throw errors.rule('SYSTEM_ROLE', 'Built-in roles cannot be edited. Create a custom role instead.');
      await this.assertHolds(actor, [...input.grants.map((g) => g.permission), ...before.permissions.map((p) => p.permission.key)]);
      await tx.role.update({ where: { id }, data: { name: input.name, description: input.description, mfaRequired: needsMfa(input.grants), updatedBy: actor.userId } });
      await this.writeGrants(tx, id, input.grants);
      await audit(tx, actor, { action: 'role.updated', entityType: 'role', entityId: id, before, after: input });
      return tx.role.findUniqueOrThrow({ where: { id }, select: view });
    });
  }

  async assign(userId: string, input: { roleKey: string; validUntil?: string | undefined }, actor: Actor) {
    if (userId === actor.userId) throw errors.rule('SELF_GRANT', 'You cannot give a role to yourself. Ask another administrator.');
    const role = await this.db.role.findUnique({ where: { key: input.roleKey }, select: view });
    if (!role || !(await this.db.user.count({ where: { id: userId } }))) throw errors.notFound();
    const actorAccess = await this.access.forUser(actor.userId!);
    if (!actorAccess.roles.includes('SCHOOL_ADMIN')) {
      if (role.key === 'SCHOOL_ADMIN') throw errors.forbidden();
      await this.assertHolds(actor, role.permissions.map((p) => p.permission.key));
    }
    const validFrom = today(this.clock);
    const validUntil = input.validUntil ? new Date(`${input.validUntil}T00:00:00Z`) : null;
    if (validUntil && validUntil < validFrom) throw errors.rule('INVALID_DATE', 'The end date cannot be in the past.');
    return this.db.$transaction(async (tx) => {
      const grant = await tx.userRole.create({
        data: { userId, roleId: role.id, validFrom, validUntil, status: role.key === 'SCHOOL_ADMIN' || (!role.isSystem && role.permissions.some((p) => NEEDS_SECOND_PERSON.has(p.permission.key))) ? 'PENDING' : 'ACTIVE', createdBy: actor.userId },
        select: { id: true, status: true },
      });
      await audit(tx, actor, { action: 'role.granted', entityType: 'user', entityId: userId, after: { role: role.key, status: grant.status } });
      return grant;
    });
  }

  async approve(grantId: string, actor: Actor) {
    const roles = (await this.access.forUser(actor.userId!)).roles;
    if (!roles.includes('SCHOOL_ADMIN') && !roles.includes('PRINCIPAL')) throw errors.forbidden();
    return this.db.$transaction(async (tx) => {
      const grant = await tx.userRole.findUnique({ where: { id: grantId }, include: { role: true } });
      if (!grant || grant.status !== 'PENDING') throw errors.notFound();
      if (grant.createdBy === actor.userId || grant.userId === actor.userId) {
        throw errors.rule('SELF_APPROVAL', 'A different person has to approve this.');
      }
      const r = await tx.userRole.updateMany({ where: { id: grantId, status: 'PENDING' }, data: { status: 'ACTIVE', approvedBy: actor.userId, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'role.grant_approved', entityType: 'user', entityId: grant.userId, after: { role: grant.role.key } });
      return { id: grantId, status: 'ACTIVE' as const };
    });
  }

  async revoke(grantId: string, actor: Actor) {
    const grant = await this.db.userRole.findUnique({ where: { id: grantId }, include: { role: { select: view } } });
    if (!grant) throw errors.notFound();
    if (!(await this.access.forUser(actor.userId!)).roles.includes('SCHOOL_ADMIN')) {
      await this.assertHolds(actor, grant.role.permissions.map((p) => p.permission.key));
    }
    await this.db.$transaction(async (tx) => {
      await assertAnotherAdminRemains(tx, today(this.clock), { grantId });
      await tx.userRole.delete({ where: { id: grantId } });
      await audit(tx, actor, { action: 'role.revoked', entityType: 'user', entityId: grant.userId, before: { role: grant.role.key } });
    });
  }
}
