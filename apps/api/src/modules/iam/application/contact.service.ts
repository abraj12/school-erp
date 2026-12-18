import { Inject, Injectable, Logger } from '@nestjs/common';
import type { contactCodeSchema } from '@erp/contracts';
import * as argon2 from 'argon2';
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
import { SessionsService } from './sessions.service.js';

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
    private readonly sessions: SessionsService,
  ) {}

  private normal(c: Change) {
    return c.kind === 'EMAIL' ? c.value.trim().toLowerCase() : c.value;
  }

  /** Challenges are kept per person, so one parent's request can never cancel or answer another's. */
  private key(personId: string, value: string) {
    return `${personId}:${value}`;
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
      this.db.otpChallenge.updateMany({ where: { destination: this.key(auth.personId, value), purpose, consumedAt: null }, data: { consumedAt: this.clock.now() } }),
      this.db.otpChallenge.create({ data: { destination: this.key(auth.personId, value), purpose, codeHash: this.mac(auth.personId, value, code), expiresAt: new Date(this.clock.now().getTime() + 5 * 60_000) } }),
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

  async verify(auth: AuthContext, change: Change & { code: string; currentPassword: string }, actor: Actor): Promise<{ changed: true }> {
    await this.assertAllowed(auth.personId);
    // Changing the email or number changes how this account can be reached and signed in to, so the password is asked for again.
    const account = await this.db.user.findUnique({ where: { personId: auth.personId }, select: { id: true, passwordHash: true } });
    // The same counter as the change-password screen, so guessing the password here is no easier than there.
    if (account) await this.limiter.hit(`password-change:${account.id}`, 10, WINDOW_MIN);
    if (!account?.passwordHash || !(await argon2.verify(account.passwordHash, change.currentPassword))) {
      throw errors.rule('PASSWORD_WRONG', 'That password is not right.');
    }
    const value = this.normal(change);
    const purpose = change.kind === 'EMAIL' ? 'VERIFY_EMAIL' : 'VERIFY_PHONE';
    const bad = () => errors.rule('CODE_INVALID', 'That code is not right, or it has expired. Ask for a new one.');
    const challenge = await this.db.otpChallenge.findFirst({ where: { destination: this.key(auth.personId, value), purpose, consumedAt: null, expiresAt: { gt: this.clock.now() } } });
    if (!challenge) throw bad();
    const counted = await this.db.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null, attempts: { lt: 5 } }, data: { attempts: { increment: 1 } } });
    if (counted.count === 0 || !safeEqual(challenge.codeHash, this.mac(auth.personId, value, change.code))) throw bad();
    const before = await this.db.person.findUniqueOrThrow({ where: { id: auth.personId }, select: { email: true, primaryPhone: true } });
    await this.db.$transaction(async (tx) => {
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
      // Anything that could be used from the old details stops working, and every other device is signed out.
      await tx.authToken.updateMany({ where: { userId: account.id, consumedAt: null }, data: { consumedAt: this.clock.now() } });
      await this.sessions.revokeAll(tx, account.id, 'CONTACT_CHANGED', auth.sessionId);
    });
    // Both the old and the current contacts are told, so a change nobody asked for is noticed.
    const what = change.kind === 'EMAIL' ? 'email address' : 'mobile number';
    const notice = `The ${what} for your school account was changed. If this was not you, contact the school office straight away.`;
    const told = new Set<string>();
    const tell = async (channel: 'EMAIL' | 'SMS', to: string | null) => {
      if (!to || to.toLowerCase() === value.toLowerCase() || told.has(`${channel}:${to}`)) return;
      told.add(`${channel}:${to}`);
      await this.messenger.send({ channel, to, subject: 'Your school contact details were changed', text: notice })
        .catch((e: unknown) => new Logger('ContactService').error(`Notice of a contact change was not sent: ${e instanceof Error ? e.message : String(e)}`));
    };
    await tell('EMAIL', before.email);
    await tell('SMS', before.primaryPhone);
    return { changed: true };
  }
}
