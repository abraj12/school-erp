import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { generateSecret, generateURI, verify } from 'otplib';
import { CLOCK, type Clock } from '../../../common/clock.js';
import { FieldCrypto, sha256 } from '../../../common/crypto.js';
import type { Db } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';
import type { Actor, AuthContext } from '../../../common/request-context.js';
import { DB } from '../../../common/tokens.js';
import { audit } from '../../audit/index.js';
import { SessionsService } from './sessions.service.js';

const normaliseRecovery = (code: string) => code.replace(/[^a-z0-9]/gi, '').toLowerCase();

@Injectable()
export class MfaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly crypto: FieldCrypto,
    private readonly sessions: SessionsService,
  ) {}

  async isEnrolled(userId: string): Promise<boolean> {
    return (await this.db.userMfaFactor.count({ where: { userId, confirmedAt: { not: null } } })) > 0;
  }

  async setup(userId: string, label: string) {
    if (await this.isEnrolled(userId)) {
      throw errors.conflict('MFA_ALREADY_ENABLED', 'Two-step sign-in is already set up for this account.');
    }
    const secret = generateSecret();
    const secretEncrypted = this.crypto.encrypt(secret);
    await this.db.userMfaFactor.upsert({
      where: { userId_type: { userId, type: 'TOTP' } },
      create: { userId, secretEncrypted, recoveryCodesHash: [] },
      update: { secretEncrypted },
    });
    return { secret, uri: generateURI({ issuer: 'School ERP', label, secret }) };
  }

  private async matchStep(sealed: Uint8Array, code: string): Promise<number | null> {
    if (!/^\d{6}$/.test(code)) return null;
    const r = await verify({
      secret: this.crypto.decrypt(sealed),
      token: code,
      epoch: Math.floor(this.clock.now().getTime() / 1000),
      epochTolerance: 30,
    });
    return r.valid && 'timeStep' in r ? Number(r.timeStep) : null;
  }

  async confirm(auth: AuthContext, actor: Actor, code: string): Promise<string[]> {
    const factor = await this.db.userMfaFactor.findUnique({
      where: { userId_type: { userId: auth.userId, type: 'TOTP' } },
    });
    if (!factor || factor.confirmedAt) throw errors.conflict('MFA_SETUP_NOT_PENDING', 'Start two-step set-up again.');
    const step = await this.matchStep(factor.secretEncrypted, code);
    if (step === null) {
      throw errors.rule('MFA_CODE_INVALID', 'That code is not right. Check the time on your phone and try the next one.');
    }
    const codes = Array.from({ length: 10 }, () => randomBytes(8).toString('hex').replace(/(.{4})(?=.)/g, '$1-'));
    await this.db.$transaction(async (tx) => {
      const r = await tx.userMfaFactor.updateMany({
        where: { id: factor.id, confirmedAt: null, secretEncrypted: factor.secretEncrypted },
        data: {
          confirmedAt: this.clock.now(),
          lastUsedStep: BigInt(step),
          recoveryCodesHash: codes.map((c) => sha256(normaliseRecovery(c))),
        },
      });
      if (r.count === 0) throw errors.conflict('MFA_SETUP_NOT_PENDING', 'Start two-step set-up again.');
      await tx.session.update({ where: { id: auth.sessionId }, data: { mfaVerifiedAt: this.clock.now() } });
      await this.sessions.revokeAll(tx, auth.userId, 'mfa_enabled', auth.sessionId);
      await audit(tx, actor, { action: 'auth.mfa.enabled', entityType: 'user', entityId: auth.userId });
    });
    return codes;
  }

  /** True if the code is valid and its time-step has not been used before. */
  async useTotp(userId: string, code: string): Promise<boolean> {
    const factor = await this.db.userMfaFactor.findFirst({ where: { userId, confirmedAt: { not: null } } });
    if (!factor) return false;
    const step = await this.matchStep(factor.secretEncrypted, code);
    if (step === null) return false;
    const r = await this.db.userMfaFactor.updateMany({
      where: { id: factor.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: BigInt(step) } }] },
      data: { lastUsedStep: BigInt(step) },
    });
    return r.count === 1;
  }

  async useRecoveryCode(userId: string, code: string): Promise<boolean> {
    const h = sha256(normaliseRecovery(code));
    const removed = await this.db.$executeRaw`
      UPDATE user_mfa_factors SET recovery_codes_hash = array_remove(recovery_codes_hash, ${h}), updated_at = now()
      WHERE user_id = ${userId}::uuid AND confirmed_at IS NOT NULL AND ${h} = ANY(recovery_codes_hash)`;
    return removed === 1;
  }
}
