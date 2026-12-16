import { Inject, Injectable } from '@nestjs/common';
import type { ClientKind } from '@erp/contracts';
import { CLOCK, type Clock } from '../../../common/clock.js';
import { FieldCrypto, randomToken, sha256 } from '../../../common/crypto.js';
import type { Db, Tx } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';
import type { AuthContext } from '../../../common/request-context.js';
import { DB } from '../../../common/tokens.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function lifetime(kind: ClientKind, roles: string[]): { absolute: number; idle: number } {
  if (roles.length > 0 && roles.every((r) => r === 'PARENT')) return { absolute: 90 * DAY, idle: 90 * DAY };
  if (roles.length > 0 && roles.every((r) => r === 'STUDENT' || r === 'PARENT')) return { absolute: 30 * DAY, idle: 30 * DAY };
  if (kind === 'mobile') return { absolute: 30 * DAY, idle: 30 * DAY };
  if (roles.includes('SCHOOL_ADMIN') || roles.includes('ACCOUNTANT')) return { absolute: 8 * HOUR, idle: 30 * MIN };
  return { absolute: 12 * HOUR, idle: 60 * MIN };
}

export interface ResolvedSession {
  auth: AuthContext;
  mfaVerified: boolean;
}

@Injectable()
export class SessionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly crypto: FieldCrypto,
  ) {}

  csrfToken(tokenHash: string): string {
    return this.crypto.mac('csrf', tokenHash);
  }

  async create(userId: string, roles: string[], o: { client: ClientKind; ip: string; userAgent: string; mfaVerified: boolean }) {
    const token = randomToken();
    const now = this.clock.now();
    const life = lifetime(o.client, roles);
    await this.db.session.create({
      data: {
        userId,
        tokenHash: sha256(token),
        kind: o.client === 'web' ? 'WEB' : 'MOBILE',
        ip: o.ip,
        userAgent: o.userAgent.slice(0, 400),
        expiresAt: new Date(now.getTime() + life.absolute),
        idleExpiresAt: new Date(now.getTime() + life.idle),
        mfaVerifiedAt: o.mfaVerified ? now : null,
      },
    });
    await this.db.user.update({ where: { id: userId }, data: { lastLoginAt: now } });
    return { token, csrfToken: this.csrfToken(sha256(token)) };
  }

  async resolve(token: string): Promise<ResolvedSession> {
    const now = this.clock.now();
    const s = await this.db.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: { select: { status: true, personId: true } } },
    });
    if (!s || s.revokedAt || s.expiresAt <= now || s.idleExpiresAt <= now || s.user.status !== 'ACTIVE') {
      throw errors.unauthenticated();
    }
    // Slide the idle window, at most once a minute to keep reads cheap.
    if (now.getTime() - s.updatedAt.getTime() > MIN || s.updatedAt > now) {
      const idle = s.idleExpiresAt.getTime() - s.updatedAt.getTime();
      await this.db.session.update({
        where: { id: s.id },
        data: { updatedAt: now, idleExpiresAt: new Date(now.getTime() + idle) },
      });
    }
    return {
      auth: { userId: s.userId, personId: s.user.personId, sessionId: s.id, permissions: new Set<string>(), tokenHash: s.tokenHash },
      mfaVerified: s.mfaVerifiedAt !== null,
    };
  }

  async list(userId: string, currentId: string) {
    const now = this.clock.now();
    const rows = await this.db.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now }, idleExpiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((s) => ({ id: s.id, kind: s.kind, userAgent: s.userAgent, createdAt: s.createdAt, current: s.id === currentId }));
  }

  async revokeOwn(userId: string, sessionId: string, reason: string): Promise<void> {
    const r = await this.db.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: this.clock.now(), revokeReason: reason },
    });
    if (r.count === 0) throw errors.notFound();
  }

  async revokeAll(tx: Tx, userId: string, reason: string, exceptId?: string): Promise<void> {
    await tx.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
      data: { revokedAt: this.clock.now(), revokeReason: reason },
    });
  }
}
