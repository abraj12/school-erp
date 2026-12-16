import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ClientKind, Me } from '@erp/contracts';
import * as argon2 from 'argon2';
import { randomInt } from 'node:crypto';
import { CLOCK, type Clock } from '../../../common/clock.js';
import type { Config } from '../../../common/config.js';
import { FieldCrypto, randomToken, safeEqual, sha256 } from '../../../common/crypto.js';
import type { Db } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';
import type { Actor, AuthContext } from '../../../common/request-context.js';
import { CONFIG, DB } from '../../../common/tokens.js';
import type { LoginOutcome } from '../../../generated/prisma/client.js';
import { audit } from '../../audit/index.js';
import { assertPasswordAllowed } from '../domain/password-policy.js';
import { MESSENGER, type Messenger, type OutgoingMessage } from '../infra/messenger.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import { AccessService } from './access.service.js';
import { MfaService } from './mfa.service.js';
import { SessionsService } from './sessions.service.js';

export interface Origin {
  ip: string;
  userAgent: string;
}

export type SignInOutcome =
  | { status: 'SIGNED_IN'; token: string; csrfToken: string }
  | { status: 'MFA_REQUIRED'; challengeToken: string };

const WINDOW_MIN = 15;
const LOCK_AFTER = 10;
// Verified against when the account does not exist, so both paths cost the same.
const dummyHash = argon2.hash(randomToken());

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MESSENGER) private readonly messenger: Messenger,
    private readonly crypto: FieldCrypto,
    private readonly limiter: RateLimiter,
    private readonly access: AccessService,
    private readonly sessions: SessionsService,
    private readonly mfa: MfaService,
  ) {}

  private after(minutes: number): Date {
    return new Date(this.clock.now().getTime() + minutes * 60_000);
  }

  private idKey(identifier: string): string {
    return this.crypto.mac('identifier', identifier.toLowerCase());
  }

  private ipLimit(): number {
    return this.config.NODE_ENV === 'test' ? 10_000 : this.config.LOGIN_IP_LIMIT;
  }

  private async record(outcome: LoginOutcome, identifier: string, origin: Origin, userId: string | null) {
    await this.db.loginEvent.create({
      data: {
        outcome,
        userId,
        identifierHash: this.idKey(identifier),
        ip: origin.ip,
        userAgent: origin.userAgent.slice(0, 400),
        occurredAt: this.clock.now(),
      },
    });
  }

  async login(identifier: string, password: string, client: ClientKind, origin: Origin): Promise<SignInOutcome> {
    const key = this.idKey(identifier);
    try {
      await this.limiter.hit(`login:ip:${origin.ip}`, this.ipLimit(), WINDOW_MIN);
      await this.limiter.hit(`login:id:${key}`, 5, WINDOW_MIN);
    } catch (e) {
      await this.record('RATE_LIMITED', identifier, origin, null);
      throw e;
    }

    const user = await this.db.user.findUnique({ where: { loginIdentifier: identifier } });
    const ok = await argon2.verify(user?.passwordHash ?? (await dummyHash), password);
    if (!user) {
      await this.record('UNKNOWN_IDENTIFIER', identifier, origin, null);
      throw errors.invalidCredentials();
    }
    if (user.status !== 'ACTIVE') {
      await this.record('DISABLED', identifier, origin, user.id);
      throw errors.invalidCredentials();
    }
    if (user.lockedUntil && user.lockedUntil > this.clock.now()) {
      await this.record('LOCKED', identifier, origin, user.id);
      throw errors.invalidCredentials();
    }
    if (!ok || !user.passwordHash) {
      const { failedAttempts } = await this.db.user.update({
        where: { id: user.id },
        data: { failedAttempts: { increment: 1 } },
      });
      if (failedAttempts >= LOCK_AFTER) {
        await this.db.user.update({
          where: { id: user.id },
          data: { failedAttempts: 0, lockedUntil: this.after(WINDOW_MIN) },
        });
      }
      await this.record('BAD_PASSWORD', identifier, origin, user.id);
      throw errors.invalidCredentials();
    }

    await this.db.user.update({ where: { id: user.id }, data: { failedAttempts: 0, lockedUntil: null } });
    await this.limiter.clear(`login:id:${key}`);
    if (await this.mfa.isEnrolled(user.id)) {
      const challengeToken = randomToken();
      await this.db.authToken.create({
        data: { userId: user.id, purpose: 'MFA_CHALLENGE', tokenHash: sha256(challengeToken), expiresAt: this.after(5) },
      });
      return { status: 'MFA_REQUIRED', challengeToken };
    }
    await this.record('SUCCESS', identifier, origin, user.id);
    return this.startSession(user.id, client, origin, false);
  }

  private async startSession(userId: string, client: ClientKind, origin: Origin, mfaVerified: boolean): Promise<SignInOutcome> {
    const { roles } = await this.access.forUser(userId);
    const s = await this.sessions.create(userId, roles, { client, ...origin, mfaVerified });
    return { status: 'SIGNED_IN', ...s };
  }

  async completeMfa(
    challengeToken: string,
    factor: { code?: string | undefined; recoveryCode?: string | undefined },
    client: ClientKind,
    origin: Origin,
  ) {
    const tokenHash = sha256(challengeToken);
    const live = { tokenHash, purpose: 'MFA_CHALLENGE' as const, consumedAt: null, expiresAt: { gt: this.clock.now() } };
    // Count the attempt before checking the code, so parallel guesses share one budget.
    const counted = await this.db.authToken.updateMany({
      where: { ...live, attempts: { lt: 5 } },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count === 0) throw errors.invalidCredentials();
    const row = await this.db.authToken.findUniqueOrThrow({ where: { tokenHash }, include: { user: true } });
    const u = row.user;
    if (u.status !== 'ACTIVE' || (u.lockedUntil && u.lockedUntil > this.clock.now())) throw errors.invalidCredentials();
    // Per person, not per challenge: whoever knows the password can mint new challenges at will.
    await this.limiter.hit(`mfa:${u.id}`, 10, WINDOW_MIN);
    const ok = factor.code
      ? await this.mfa.useTotp(u.id, factor.code)
      : await this.mfa.useRecoveryCode(u.id, factor.recoveryCode ?? '');
    if (!ok) {
      await this.record('MFA_FAILED', u.loginIdentifier, origin, u.id);
      throw errors.invalidCredentials();
    }
    const consumed = await this.db.authToken.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: this.clock.now() },
    });
    if (consumed.count === 0) throw errors.invalidCredentials();
    await this.limiter.clear(`mfa:${u.id}`);
    await this.record('SUCCESS', u.loginIdentifier, origin, u.id);
    return this.startSession(u.id, client, origin, true);
  }

  async me(auth: AuthContext): Promise<Me> {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: auth.userId }, include: { person: true } });
    const [access, enrolled] = await Promise.all([this.access.forUser(auth.userId), this.mfa.isEnrolled(auth.userId)]);
    return {
      id: user.id,
      loginIdentifier: user.loginIdentifier,
      name: [user.person.firstName, user.person.lastName].filter(Boolean).join(' '),
      roles: access.roles,
      permissions: [...access.permissions.keys()].sort(),
      mfaEnabled: enrolled,
      mfaSetupRequired: access.mfaRequiredByRole && !enrolled,
      mustChangePassword: user.mustChangePassword,
      csrfToken: this.sessions.csrfToken(auth.tokenHash),
    };
  }

  async changePassword(auth: AuthContext, actor: Actor, current: string, next: string): Promise<void> {
    await this.limiter.hit(`password-change:${auth.userId}`, 5, WINDOW_MIN);
    const user = await this.db.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (!user.passwordHash || !(await argon2.verify(user.passwordHash, current))) {
      throw errors.rule('CURRENT_PASSWORD_WRONG', 'Your current password is not right.');
    }
    assertPasswordAllowed(next, (await this.access.forUser(user.id)).roles);
    const passwordHash = await argon2.hash(next);
    await this.db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } });
      await this.sessions.revokeAll(tx, user.id, 'password_changed', auth.sessionId);
      await audit(tx, actor, { action: 'auth.password.changed', entityType: 'user', entityId: user.id });
    });
  }

  /** Always resolves the same way, whether or not the account exists. */
  async forgotPassword(identifier: string): Promise<void> {
    try {
      await this.limiter.hit(`forgot:${this.idKey(identifier)}`, 3, WINDOW_MIN);
    } catch {
      return;
    }
    const user = await this.db.user.findUnique({ where: { loginIdentifier: identifier }, include: { person: true } });
    if (!user || user.status !== 'ACTIVE' || !user.person.email) return;
    const token = randomToken();
    await this.db.authToken.create({
      data: { userId: user.id, purpose: 'PASSWORD_RESET', tokenHash: sha256(token), expiresAt: this.after(30) },
    });
    // The token travels in the URL fragment, which browsers do not send to servers or in Referer.
    void this.messenger
      .send({
        channel: 'EMAIL',
        to: user.person.email,
        subject: 'Reset your password',
        text: `Open this link within 30 minutes to choose a new password:\n${this.config.APP_ORIGIN}/reset-password#token=${token}\n\nIf you did not ask for this, ignore this email.`,
      })
      .catch(() => undefined);
  }

  /** Sets a password from a single-use link: a reset, or the first password of an invited user. */
  async redeemLink(purpose: 'PASSWORD_RESET' | 'INVITE', token: string, next: string, actor: Actor): Promise<void> {
    const invalid = () => errors.rule('LINK_INVALID', 'This link has expired or was already used. Ask for a new one.');
    const row = await this.db.authToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
    const requiredStatus = purpose === 'INVITE' ? 'INVITED' : 'ACTIVE';
    if (!row || row.purpose !== purpose || row.consumedAt || row.expiresAt <= this.clock.now() || row.user.status !== requiredStatus) {
      throw invalid();
    }
    const roles = (await this.access.forUser(row.userId)).roles;
    assertPasswordAllowed(next, roles);
    const passwordHash = await argon2.hash(next);
    await this.db.$transaction(async (tx) => {
      const r = await tx.authToken.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: this.clock.now() } });
      if (r.count === 0) throw invalid();
      await tx.user.update({
        where: { id: row.userId },
        data: { passwordHash, status: 'ACTIVE', failedAttempts: 0, lockedUntil: null, mustChangePassword: false },
      });
      await this.sessions.revokeAll(tx, row.userId, 'password_reset');
      await audit(tx, { ...actor, userId: row.userId }, {
        action: purpose === 'INVITE' ? 'auth.invite.accepted' : 'auth.password.reset',
        entityType: 'user',
        entityId: row.userId,
      });
    });
  }

  private async otpUser(phone: string) {
    const users = await this.db.user.findMany({ where: { status: 'ACTIVE', person: { primaryPhone: phone } }, take: 2 });
    const user = users.length === 1 ? users[0] : undefined;
    if (!user) return null;
    // A text message is never a way around two-step sign-in.
    if ((await this.access.forUser(user.id)).mfaRequiredByRole || (await this.mfa.isEnrolled(user.id))) return null;
    return user;
  }

  async requestOtp(phone: string, origin: Origin): Promise<void> {
    await this.limiter.hit(`otp:ip:${origin.ip}`, this.ipLimit(), WINDOW_MIN);
    await this.limiter.hit(`otp:phone:${this.idKey(phone)}`, 3, WINDOW_MIN);
    if (!(await this.otpUser(phone))) return;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const now = this.clock.now();
    await this.db.$transaction([
      this.db.otpChallenge.updateMany({
        where: { destination: phone, purpose: 'LOGIN', consumedAt: null },
        data: { consumedAt: now },
      }),
      this.db.otpChallenge.create({
        data: { destination: phone, purpose: 'LOGIN', codeHash: this.crypto.mac('otp', `${phone}:${code}`), expiresAt: this.after(5) },
      }),
    ]);
    await this.deliver({
      channel: 'SMS',
      to: phone,
      text: `${code} is your school sign-in code. It expires in 5 minutes. Do not share it.`,
    });
  }

  /**
   * A provider failure must look the same to the caller as an unknown account, or it would reveal
   * which phone numbers and addresses are registered. It is logged for operators instead.
   */
  private async deliver(message: OutgoingMessage): Promise<void> {
    try {
      await this.messenger.send(message);
    } catch (e) {
      new Logger('AuthService').error(`${message.channel} was not sent: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async verifyOtp(phone: string, code: string, client: ClientKind, origin: Origin): Promise<SignInOutcome> {
    const now = this.clock.now();
    const challenge = await this.db.otpChallenge.findFirst({
      where: { destination: phone, purpose: 'LOGIN', consumedAt: null, expiresAt: { gt: now } },
    });
    if (!challenge) throw errors.invalidCredentials();
    const counted = await this.db.otpChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null, attempts: { lt: 5 } },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count === 0) throw errors.invalidCredentials();
    if (!safeEqual(challenge.codeHash, this.crypto.mac('otp', `${phone}:${code}`))) {
      await this.record('OTP_FAILED', phone, origin, null);
      throw errors.invalidCredentials();
    }
    const consumed = await this.db.otpChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null },
      data: { consumedAt: now },
    });
    const user = await this.otpUser(phone);
    if (consumed.count === 0 || !user) throw errors.invalidCredentials();
    await this.record('SUCCESS', phone, origin, user.id);
    return this.startSession(user.id, client, origin, false);
  }
}
