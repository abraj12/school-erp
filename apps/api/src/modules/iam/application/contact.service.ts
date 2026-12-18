import { Inject, Injectable, Logger } from '@nestjs/common';
import type { contactCodeSchema } from '@erp/contracts';
import { randomInt } from 'node:crypto';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../../common/clock.js';
import { FieldCrypto, safeEqual } from '../../../common/crypto.js';
import type { Db } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';
import type { Actor, AuthContext } from '../../../common/request-context.js';
import { DB } from '../../../common/tokens.js';
import { audit } from '../../audit/index.js';
import { MESSENGER, type Messenger } from '../infra/messenger.js';
import { RateLimiter } from '../infra/rate-limiter.js';

type Change = z.output<typeof contactCodeSchema>;
const WINDOW_MIN = 15;

/**
 * A parent changing their own email address or mobile number. A code goes to the new one and has to be
 * entered, and the old address is told afterwards. Staff keep theirs with HR.
 */
@Injectable()
export class ContactService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MESSENGER) private readonly messenger: Messenger,
    private readonly crypto: FieldCrypto,
    private readonly limiter: RateLimiter,
  ) {}

  private normal(c: Change) {
    return c.kind === 'EMAIL' ? c.value.trim().toLowerCase() : c.value;
  }

  private mac(personId: string, value: string, code: string) {
    return this.crypto.mac('otp', `contact:${personId}:${value}:${code}`);
  }

  /** Only a guardian who is not also a member of staff. */
  private async assertAllowed(personId: string) {
    const [guardian, employee] = [await this.db.guardian.count({ where: { personId } }), await this.db.employee.count({ where: { personId } })];
    if (!guardian || employee) throw errors.forbidden();
  }

  async requestCode(auth: AuthContext, change: Change): Promise<{ sent: true }> {
    await this.assertAllowed(auth.personId);
    await this.limiter.hit(`contact:${auth.personId}`, 3, WINDOW_MIN);
    const value = this.normal(change);
    const taken = change.kind === 'EMAIL'
      ? (await this.db.person.count({ where: { email: value, id: { not: auth.personId } } })) + (await this.db.user.count({ where: { loginIdentifier: value, personId: { not: auth.personId } } }))
      : await this.db.person.count({ where: { primaryPhone: value, id: { not: auth.personId } } });
    // The answer is the same either way, so this cannot be used to find out who is registered.
    if (taken > 0) return { sent: true };
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const purpose = change.kind === 'EMAIL' ? 'VERIFY_EMAIL' : 'VERIFY_PHONE';
    await this.db.$transaction([
      this.db.otpChallenge.updateMany({ where: { destination: value, purpose, consumedAt: null }, data: { consumedAt: this.clock.now() } }),
      this.db.otpChallenge.create({ data: { destination: value, purpose, codeHash: this.mac(auth.personId, value, code), expiresAt: new Date(this.clock.now().getTime() + 5 * 60_000) } }),
    ]);
    try {
      await this.messenger.send({
        channel: change.kind === 'EMAIL' ? 'EMAIL' : 'SMS', to: value, subject: 'Confirm your new contact details',
        text: `${code} is your code to confirm this ${change.kind === 'EMAIL' ? 'email address' : 'mobile number'} with the school. It expires in 5 minutes. If you did not ask for it, ignore this message.`,
      });
    } catch (e) {
      new Logger('ContactService').error(`Contact code was not sent: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { sent: true };
  }

  async verify(auth: AuthContext, change: Change & { code: string }, actor: Actor): Promise<{ changed: true }> {
    await this.assertAllowed(auth.personId);
    const value = this.normal(change);
    const purpose = change.kind === 'EMAIL' ? 'VERIFY_EMAIL' : 'VERIFY_PHONE';
    const bad = () => errors.rule('CODE_INVALID', 'That code is not right, or it has expired. Ask for a new one.');
    const challenge = await this.db.otpChallenge.findFirst({ where: { destination: value, purpose, consumedAt: null, expiresAt: { gt: this.clock.now() } } });
    if (!challenge) throw bad();
    const counted = await this.db.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null, attempts: { lt: 5 } }, data: { attempts: { increment: 1 } } });
    if (counted.count === 0 || !safeEqual(challenge.codeHash, this.mac(auth.personId, value, change.code))) throw bad();
    const oldEmail = await this.db.$transaction(async (tx) => {
      const used = await tx.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: this.clock.now() } });
      if (used.count === 0) throw bad();
      const person = await tx.person.findUniqueOrThrow({ where: { id: auth.personId }, include: { user: true } });
      if (change.kind === 'EMAIL') {
        if ((await tx.person.count({ where: { email: value, id: { not: person.id } } })) + (await tx.user.count({ where: { loginIdentifier: value, personId: { not: person.id } } })) > 0) {
          throw errors.conflict('IN_USE', 'That address is already in use.');
        }
        await tx.person.update({ where: { id: person.id }, data: { email: value, updatedBy: actor.userId } });
        // The email is the sign-in name unless the person signs in some other way.
        if (person.user && person.user.loginIdentifier.toLowerCase() === (person.email ?? '').toLowerCase()) {
          await tx.user.update({ where: { id: person.user.id }, data: { loginIdentifier: value } });
        }
      } else {
        if ((await tx.person.count({ where: { primaryPhone: value, id: { not: person.id } } })) > 0) throw errors.conflict('IN_USE', 'That number is already in use.');
        await tx.person.update({ where: { id: person.id }, data: { primaryPhone: value, updatedBy: actor.userId } });
      }
      // What changed is recorded, not the values: they are personal details.
      await audit(tx, actor, { action: 'person.contact_changed', entityType: 'person', entityId: person.id, after: { kind: change.kind } });
      return change.kind === 'EMAIL' ? person.email : null;
    });
    if (oldEmail && oldEmail.toLowerCase() !== value) {
      await this.messenger.send({
        channel: 'EMAIL', to: oldEmail, subject: 'Your school email address was changed',
        text: 'The email address for your school account was changed. If this was not you, contact the school office straight away.',
      }).catch((e: unknown) => new Logger('ContactService').error(`Notice to the old address was not sent: ${e instanceof Error ? e.message : String(e)}`));
    }
    return { changed: true };
  }
}
