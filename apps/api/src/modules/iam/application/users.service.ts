import { Inject, Injectable } from '@nestjs/common';
import type { Page } from '@erp/contracts';
import { CLOCK, type Clock } from '../../../common/clock.js';
import type { Config } from '../../../common/config.js';
import { randomToken, sha256 } from '../../../common/crypto.js';
import type { Db, Tx } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';
import type { Actor } from '../../../common/request-context.js';
import { CONFIG, DB } from '../../../common/tokens.js';
import { audit } from '../../audit/index.js';
import { MESSENGER, type Messenger } from '../infra/messenger.js';
import { assertAnotherAdminRemains } from './last-admin.js';
import { today } from './access.service.js';
import { SessionsService } from './sessions.service.js';

const view = {
  id: true,
  loginIdentifier: true,
  status: true,
  lastLoginAt: true,
  person: { select: { firstName: true, lastName: true } },
  roles: { select: { id: true, status: true, validUntil: true, role: { select: { key: true, name: true } } } },
} as const;

@Injectable()
export class UsersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MESSENGER) private readonly messenger: Messenger,
    private readonly sessions: SessionsService,
  ) {}

  async list(limit: number, cursor?: string): Promise<Page<unknown>> {
    const rows = await this.db.user.findMany({
      select: view,
      orderBy: { id: 'asc' },
      take: limit + 1,
      ...(cursor ? { where: { id: { gt: cursor } } } : {}),
    });
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
  }

  async invite(input: { email: string; firstName: string; lastName?: string | undefined }, actor: Actor) {
    const token = randomToken();
    const user = await this.db.$transaction(async (tx) => {
      if (await tx.user.count({ where: { loginIdentifier: input.email } })) {
        throw errors.conflict('USER_EXISTS', 'Someone with this email already has an account.');
      }
      const person = await tx.person.create({
        data: { firstName: input.firstName, lastName: input.lastName ?? null, email: input.email, createdBy: actor.userId },
      });
      const created = await tx.user.create({
        data: { personId: person.id, loginIdentifier: input.email },
        select: view,
      });
      await tx.authToken.create({
        data: {
          userId: created.id,
          purpose: 'INVITE',
          tokenHash: sha256(token),
          expiresAt: new Date(this.clock.now().getTime() + 7 * 86_400_000),
        },
      });
      await audit(tx, actor, { action: 'user.invited', entityType: 'user', entityId: created.id });
      return created;
    });
    await this.messenger.send({
      channel: 'EMAIL',
      to: input.email,
      subject: 'Your school account',
      text: `An account has been created for you. Choose a password within 7 days:\n${this.config.APP_ORIGIN}/accept-invite#token=${token}`,
    });
    return user;
  }

  async transition(userId: string, to: 'ACTIVE' | 'DISABLED', reason: string, actor: Actor) {
    return this.db.$transaction(async (tx: Tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) throw errors.notFound();
      const allowed = to === 'DISABLED' ? user.status !== 'DISABLED' : user.status === 'DISABLED' && user.passwordHash !== null;
      if (!allowed) throw errors.rule('INVALID_TRANSITION', `This account cannot be changed from ${user.status} to ${to}.`);
      if (to === 'DISABLED') {
        await assertAnotherAdminRemains(tx, today(this.clock), { userId });
        await this.sessions.revokeAll(tx, userId, 'account_disabled');
        await tx.authToken.updateMany({ where: { userId, consumedAt: null }, data: { consumedAt: this.clock.now() } });
      }
      const updated = await tx.user.update({ where: { id: userId }, data: { status: to }, select: view });
      await audit(tx, actor, {
        action: to === 'DISABLED' ? 'user.disabled' : 'user.enabled',
        entityType: 'user',
        entityId: userId,
        before: { status: user.status },
        after: { status: to },
        reason,
      });
      return updated;
    });
  }
}
