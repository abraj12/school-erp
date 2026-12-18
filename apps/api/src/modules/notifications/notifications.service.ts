import { Inject, Injectable } from '@nestjs/common';
import type { Audience, DeliveryLogRow, NotificationList, NotificationPreferences } from '@erp/contracts';
import { CLOCK, type Clock } from '../../common/clock.js';
import { sha256 } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Prisma, type NotificationChannel, type SuppressionReason } from '../../generated/prisma/client.js';
import { MESSENGER, ChannelNotConfiguredError, type Messenger } from '../iam/infra/messenger.js';
import { resolveAudience } from '../announcements/audience.js';
import { emit } from '../platform/events/outbox.js';

export interface NotificationDraft {
  eventKey: string;
  personId: string;
  /** One in-app notification per logical event and recipient: a repeat with the same key does nothing. */
  dedupeKey: string;
  title: string;
  body: string;
  /** When set, the recipient must still be a contactable guardian of this student at send time. */
  studentId?: string;
  /** When set, the message is dropped if this invoice is no longer owed by the time it would be sent. */
  unlessSettledInvoiceId?: string;
  channels: readonly Extract<NotificationChannel, 'EMAIL' | 'SMS'>[];
}

interface StoredData {
  title: string;
  body: string;
  studentId?: string;
  unlessSettledInvoiceId?: string;
}

const rupees = (paise: bigint) => `₹${(Number(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const readableDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Safety messages are never held back or switched off by a person's preferences. */
export const EMERGENCY_EVENT = 'emergency';
export const ALWAYS_SEND: ReadonlySet<string> = new Set([EMERGENCY_EVENT, 'hostel.resident_missing', 'gate_pass.used']);

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
/** Quiet hours may run past midnight, such as 21:00 to 07:00. */
export function inQuietHours(from: string | null, until: string | null, now: Date): boolean {
  if (!from || !until || from === until) return false;
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(now);
  const at = minutesOf(parts);
  const [a, b] = [minutesOf(from), minutesOf(until)];
  return a < b ? at >= a && at < b : at >= a || at < b;
}

const hashOf = (destination: string) => sha256(destination.trim().toLowerCase());

@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MESSENGER) private readonly messenger: Messenger,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Records the in-app notification and queues its external deliveries. Safe to call again. */
  async notify(draft: NotificationDraft): Promise<void> {
    try {
      await this.db.$transaction(async (tx) => {
        const user = await tx.user.findUnique({ where: { personId: draft.personId }, select: { id: true } });
        const data: StoredData = {
          title: draft.title, body: draft.body,
          ...(draft.studentId ? { studentId: draft.studentId } : {}),
          ...(draft.unlessSettledInvoiceId ? { unlessSettledInvoiceId: draft.unlessSettledInvoiceId } : {}),
        };
        const n = await tx.notification.create({
          data: {
            eventKey: draft.eventKey, dedupeKey: draft.dedupeKey, recipientPersonId: draft.personId,
            recipientUserId: user?.id ?? null, data: data as unknown as Prisma.InputJsonObject,
          },
        });
        // Anyone with a registered phone also gets a push; nobody has to remember to ask for it.
        const hasPhone = user ? (await tx.device.count({ where: { ownerUserId: user.id, revokedAt: null, pushToken: { not: null } } })) > 0 : false;
        for (const channel of hasPhone ? [...draft.channels, 'PUSH' as const] : draft.channels) {
          const d = await tx.notificationDelivery.create({ data: { notificationId: n.id, channel } });
          await emit(tx, { type: 'notification.delivery.queued', aggregateType: 'notification_delivery', aggregateId: d.id, payload: {} });
        }
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return;
      throw e;
    }
  }

  /** Sends one queued delivery. Throws on a provider failure so the job is retried. */
  async send(deliveryId: string): Promise<void> {
    const d = await this.db.notificationDelivery.findUnique({
      where: { id: deliveryId },
      include: { notification: { include: { recipientPerson: true } } },
    });
    if (!d || d.status !== 'QUEUED' || (d.channel !== 'EMAIL' && d.channel !== 'SMS' && d.channel !== 'PUSH')) return;
    const data = d.notification.data as unknown as StoredData;
    const person = d.notification.recipientPerson;

    if (data.studentId) {
      const eligible = await this.db.studentGuardian.count({
        where: { studentId: data.studentId, guardian: { personId: person.id }, OR: [{ isPrimary: true }, { portalAccess: true }, { isFeePayer: true }] },
      });
      if (!eligible) return this.settle(d.id, 'SUPPRESSED', 'NOT_ELIGIBLE');
    }
    if (data.unlessSettledInvoiceId) {
      const owed = await this.db.invoice.count({ where: { id: data.unlessSettledInvoiceId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } } });
      if (!owed) return this.settle(d.id, 'SUPPRESSED', 'RESOLVED');
    }
    if (!ALWAYS_SEND.has(d.notification.eventKey)) {
      const p = await this.db.notificationPreference.findUnique({ where: { personId: person.id } });
      const on = d.channel === 'EMAIL' ? p?.emailOn : d.channel === 'SMS' ? p?.smsOn : p?.pushOn;
      if (on === false) return this.settle(d.id, 'SUPPRESSED', 'OPTED_OUT');
      // Email can wait in an inbox; texts and push alerts would wake someone.
      if (d.channel !== 'EMAIL' && inQuietHours(p?.quietFrom ?? null, p?.quietUntil ?? null, this.clock.now())) {
        await this.db.notificationDelivery.update({ where: { id: d.id }, data: { status: 'HELD' } });
        return;
      }
    }
    if (d.channel === 'PUSH') return this.push(d.id, person.id);
    const to = d.channel === 'EMAIL' ? person.email : person.primaryPhone;
    if (!to) return this.settle(d.id, 'SUPPRESSED', 'NO_DESTINATION');
    if (await this.isSuppressed(d.channel, to)) return this.settle(d.id, 'SUPPRESSED', 'SUPPRESSED_CONTACT');

    await this.db.notificationDelivery.update({ where: { id: d.id }, data: { attempts: { increment: 1 } } });
    try {
      const sent = await this.messenger.send({ channel: d.channel, to, subject: data.title, text: data.body, idempotencyKey: d.id });
      await this.db.notificationDelivery.update({ where: { id: d.id }, data: { status: 'SENT', providerMessageId: sent.id, error: null } });
    } catch (e) {
      if (e instanceof ChannelNotConfiguredError) return this.settle(d.id, 'SUPPRESSED', 'CHANNEL_NOT_CONFIGURED');
      throw e;
    }
  }

  /** A push appears on a locked phone, so it says only that something is waiting. The content stays behind sign-in. */
  private async push(deliveryId: string, personId: string): Promise<void> {
    const devices = await this.db.device.findMany({
      where: { revokedAt: null, pushToken: { not: null }, owner: { personId, status: 'ACTIVE' } },
      select: { pushToken: true },
    });
    if (devices.length === 0) return this.settle(deliveryId, 'SUPPRESSED', 'NO_DESTINATION');
    await this.db.notificationDelivery.update({ where: { id: deliveryId }, data: { attempts: { increment: 1 } } });
    try {
      for (const device of devices) {
        await this.messenger.send({ channel: 'PUSH', to: device.pushToken!, subject: 'New message from school', text: 'Open the app to read it.', idempotencyKey: `${deliveryId}:${sha256(device.pushToken!)}` });
      }
      await this.db.notificationDelivery.update({ where: { id: deliveryId }, data: { status: 'SENT', error: null } });
    } catch (e) {
      if (e instanceof ChannelNotConfiguredError) return this.settle(deliveryId, 'SUPPRESSED', 'CHANNEL_NOT_CONFIGURED');
      throw e;
    }
  }

  /** Called when a send job has used up its retries. */
  async giveUp(deliveryId: string): Promise<void> {
    await this.db.notificationDelivery.updateMany({ where: { id: deliveryId, status: 'QUEUED' }, data: { status: 'FAILED', error: 'RETRIES_EXHAUSTED' } });
  }

  async suppress(channel: NotificationChannel, destination: string, reason: SuppressionReason): Promise<void> {
    const destinationHash = hashOf(destination);
    await this.db.contactSuppression.upsert({
      where: { channel_destinationHash: { channel, destinationHash } },
      create: { channel, destinationHash, reason },
      update: {},
    });
  }

  async isSuppressed(channel: NotificationChannel, destination: string): Promise<boolean> {
    return (await this.db.contactSuppression.count({ where: { channel, destinationHash: hashOf(destination) } })) > 0;
  }

  async processWebhook(webhookEventId: string): Promise<void> {
    const e = await this.db.webhookEvent.findUnique({ where: { id: webhookEventId } });
    if (!e || e.provider !== 'RESEND') return;
    const p = e.payload as { type?: string; data?: { to?: unknown; bounce?: { type?: string } } };
    const reason = p.type === 'email.complained' ? 'COMPLAINT' : p.type === 'email.bounced' && p.data?.bounce?.type !== 'Transient' ? 'BOUNCE' : null;
    if (reason && Array.isArray(p.data?.to)) {
      for (const to of p.data.to) if (typeof to === 'string') await this.suppress('EMAIL', to, reason);
    }
  }

  async teachingAssignmentCreated(assignmentId: string): Promise<void> {
    const a = await this.db.teachingAssignment.findUnique({
      where: { id: assignmentId },
      include: { employee: true, subject: true, section: { include: { class: true } } },
    });
    if (!a) return;
    await this.notify({
      eventKey: 'teaching_assignment.created',
      personId: a.employee.personId,
      dedupeKey: `teaching_assignment.created:${a.id}`,
      title: 'You have a new class',
      body: `${a.subject.name} for ${a.section.class.name} ${a.section.name}.`,
      channels: [],
    });
  }

  /** Guardians who should hear about a student's fees: marked fee payers, or the primary contact if nobody is. */
  private async feeContacts(studentId: string): Promise<string[]> {
    const links = await this.db.studentGuardian.findMany({
      where: { studentId, OR: [{ isFeePayer: true }, { isPrimary: true }] },
      select: { isFeePayer: true, guardian: { select: { personId: true } } },
    });
    const payers = links.filter((l) => l.isFeePayer);
    return (payers.length ? payers : links).map((l) => l.guardian.personId);
  }

  async invoiceIssued(invoiceId: string): Promise<void> {
    const i = await this.db.invoice.findFirst({
      where: { id: invoiceId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
      include: { student: { include: { person: true } } },
    });
    if (!i) return;
    for (const personId of await this.feeContacts(i.studentId)) {
      await this.notify({
        eventKey: 'invoice.issued', personId, dedupeKey: `invoice.issued:${i.id}:${personId}`, studentId: i.studentId, unlessSettledInvoiceId: i.id, channels: ['EMAIL'],
        title: `School fees for ${i.student.person.firstName}`,
        body: `Invoice ${i.invoiceNo} for ${i.student.person.firstName} has been issued. ${rupees(i.total - i.paid)} is payable by ${readableDate.format(i.dueDate)}.`,
      });
    }
  }

  async paymentCaptured(paymentId: string): Promise<void> {
    const p = await this.db.payment.findFirst({
      where: { id: paymentId, status: 'CAPTURED' },
      include: { student: { include: { person: true } } },
    });
    if (!p) return;
    for (const personId of await this.feeContacts(p.studentId)) {
      await this.notify({
        eventKey: 'payment.captured', personId, dedupeKey: `payment.captured:${p.id}:${personId}`, studentId: p.studentId, channels: ['EMAIL', 'SMS'],
        title: `Payment received for ${p.student.person.firstName}`,
        body: `The school has received ${rupees(p.amount)} for ${p.student.person.firstName}. Receipt ${p.receiptNo}.`,
      });
    }
  }

  async feeReminder(invoiceId: string, kind: 'due_soon' | 'overdue', occurrence: string): Promise<void> {
    const i = await this.db.invoice.findUnique({ where: { id: invoiceId }, include: { student: { include: { person: true } } } });
    if (!i) return;
    const name = i.student.person.firstName;
    for (const personId of await this.feeContacts(i.studentId)) {
      await this.notify({
        eventKey: `invoice.${kind}`, personId, dedupeKey: `invoice.${kind}:${i.id}:${occurrence}:${personId}`, studentId: i.studentId, unlessSettledInvoiceId: i.id, channels: ['EMAIL', 'SMS'],
        title: kind === 'due_soon' ? `School fees for ${name} are due soon` : `School fees for ${name} are overdue`,
        body: kind === 'due_soon'
          ? `${rupees(i.total - i.paid)} for ${name} is due on ${readableDate.format(i.dueDate)} (invoice ${i.invoiceNo}).`
          : `${rupees(i.total - i.paid)} for ${name} is overdue since ${readableDate.format(i.dueDate)} (invoice ${i.invoiceNo}). If you have already paid, please tell the school office.`,
      });
    }
  }

  async reportCardPublished(reportCardId: string): Promise<void> {
    const card = await this.db.reportCard.findFirst({
      where: { id: reportCardId, status: 'PUBLISHED' },
      include: { enrollment: { include: { student: { include: { person: true, guardians: { where: { OR: [{ isPrimary: true }, { portalAccess: true }] }, include: { guardian: true } } } } } } },
    });
    if (!card) return;
    const student = card.enrollment.student;
    const name = student.person.firstName;
    for (const link of student.guardians) {
      const personId = link.guardian.personId;
      await this.notify({
        eventKey: 'report_card.published', personId, dedupeKey: `report_card.published:${card.id}:${personId}`, studentId: student.id, channels: ['EMAIL'],
        title: `Report card for ${name} is ready`,
        body: card.version > 1 ? `The school has published a revised report card for ${name}. You can see it in the parent portal.` : `The school has published a report card for ${name}. You can see it in the parent portal.`,
      });
    }
  }

  /** Tells an event's audience that it has been published or cancelled. */
  async eventChanged(eventId: string): Promise<void> {
    const e = await this.db.calendarEvent.findFirst({ where: { id: eventId, kind: 'EVENT', status: { in: ['PUBLISHED', 'CANCELLED'] } } });
    if (!e) return;
    const cancelled = e.status === 'CANCELLED';
    const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(e.startsAt);
    for (const personId of await resolveAudience(this.db, e.audience as unknown as Audience)) {
      await this.notify({
        eventKey: cancelled ? 'event.cancelled' : 'event.published', personId, dedupeKey: `event:${e.status}:${e.id}:${personId}`,
        title: cancelled ? `Cancelled: ${e.title}` : `School event: ${e.title}`,
        body: cancelled ? `${e.title}, planned for ${when}, will not take place.` : `${e.title} is on ${when}.`,
        channels: [],
      });
    }
  }

  /** Tells a child's guardians that the child has left school on an early-exit pass. */
  async gatePassUsed(gatePassId: string): Promise<void> {
    const g = await this.db.gatePass.findFirst({
      where: { id: gatePassId, status: 'USED_OUT', studentId: { not: null } },
      include: { student: { include: { person: true, guardians: { where: { OR: [{ isPrimary: true }, { portalAccess: true }] }, include: { guardian: true } } } }, escort: { include: { person: true } } },
    });
    if (!g?.student) return;
    const name = g.student.person.firstName;
    const at = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(g.outAt ?? new Date());
    for (const link of g.student.guardians) {
      const personId = link.guardian.personId;
      await this.notify({
        eventKey: 'gate_pass.used', personId, dedupeKey: `gate_pass.used:${g.id}:${personId}`, studentId: g.student.id, channels: ['EMAIL', 'SMS'],
        title: `${name} has left school`,
        body: `${name} left school at ${at}${g.escort ? ` with ${g.escort.person.firstName}` : ''}, on pass ${g.passNo}. If you did not expect this, call the school now.`,
      });
    }
  }

  async emergencyBroadcast(id: string): Promise<void> {
    const b = await this.db.emergencyBroadcast.findUnique({ where: { id } });
    if (!b) return;
    const audience = { ...(b.toStaff ? { staff: true } : {}), ...(b.toGuardians ? { guardians: { all: true } } : {}) };
    for (const personId of await resolveAudience(this.db, audience as unknown as Audience)) {
      await this.notify({ eventKey: EMERGENCY_EVENT, personId, dedupeKey: `emergency:${id}:${personId}`, title: b.title, body: b.body, channels: ['EMAIL', 'SMS'] });
    }
  }

  async boardingRecorded(eventId: string): Promise<void> {
    const e = await this.db.boardingEvent.findUnique({
      where: { id: eventId },
      include: { student: { include: { person: true, guardians: { where: { OR: [{ isPrimary: true }, { portalAccess: true }] }, include: { guardian: true } } } } },
    });
    // News that is half an hour old is worse than none: it sends a parent running to an empty stop.
    if (!e || Date.now() - e.occurredAt.getTime() > 30 * 60_000) return;
    const name = e.student.person.firstName;
    const what = { BOARDED: 'got on the school bus', ALIGHTED: 'got off the school bus', NO_SHOW: 'was not at the school bus' }[e.kind];
    for (const link of e.student.guardians) {
      const personId = link.guardian.personId;
      await this.notify({
        eventKey: 'boarding.recorded', personId, dedupeKey: `boarding:${e.id}:${e.kind}:${personId}`, studentId: e.studentId,
        channels: e.kind === 'NO_SHOW' ? ['SMS'] : [],
        title: `${name} ${what}`, body: `Recorded at ${new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(e.occurredAt)}.`,
      });
    }
  }

  /** A child not found at roll call: every warden of the house and every Principal, at once. */
  async residentsMissing(rollCallId: string): Promise<void> {
    const rc = await this.db.rollCall.findUnique({
      where: { id: rollCallId },
      include: { hostel: { include: { hostelWardenHostel: { include: { employee: true } } } }, rollCallRecordRollCall: { where: { status: 'MISSING' }, include: { admission: { include: { student: { include: { person: true } } } } } } },
    });
    if (!rc || rc.rollCallRecordRollCall.length === 0) return;
    const names = rc.rollCallRecordRollCall.map((r) => r.admission.student.person.firstName).join(', ');
    const principals = await this.db.user.findMany({ where: { status: 'ACTIVE', roles: { some: { status: 'ACTIVE', role: { key: 'PRINCIPAL' } } } }, select: { personId: true } });
    const people = new Set([...principals.map((p) => p.personId), ...rc.hostel.hostelWardenHostel.map((w) => w.employee.personId)]);
    for (const personId of people) {
      await this.notify({
        eventKey: 'hostel.resident_missing', personId, dedupeKey: `hostel.missing:${rc.id}:${personId}`, channels: ['EMAIL', 'SMS'],
        title: 'Child not found at hostel roll call', body: `${names} could not be found at ${rc.hostel.name}. Call the warden now.`,
      });
    }
  }

  async announcementPublished(id: string): Promise<void> {
    const a = await this.db.announcement.findFirst({ where: { id, status: 'PUBLISHED' } });
    if (!a) return;
    for (const personId of await resolveAudience(this.db, a.audience as unknown as Audience)) {
      await this.notify({
        eventKey: 'announcement.published', personId, dedupeKey: `announcement:${id}:${personId}`,
        title: a.title, body: a.body, channels: ['EMAIL'],
      });
    }
  }

  async announcementRetracted(id: string): Promise<void> {
    const a = await this.db.announcement.findFirst({ where: { id, status: 'RETRACTED' } });
    if (!a) return;
    const told = await this.db.notification.findMany({
      where: { eventKey: 'announcement.published', dedupeKey: { startsWith: `announcement:${id}:` } },
      select: { recipientPersonId: true },
    });
    for (const { recipientPersonId: personId } of told) {
      await this.notify({
        eventKey: 'announcement.retracted', personId, dedupeKey: `announcement.retracted:${id}:${personId}`,
        title: `Withdrawn: ${a.title}`, body: 'The school has withdrawn this announcement.', channels: [],
      });
    }
  }

  /** For operators: what was sent and whether it arrived. No message text, no full addresses. */
  async deliveryLog(): Promise<DeliveryLogRow[]> {
    const rows = await this.db.notificationDelivery.findMany({
      orderBy: { id: 'desc' },
      take: 200,
      include: { notification: { include: { recipientPerson: { select: { email: true, primaryPhone: true } } } } },
    });
    return rows.map((d) => {
      const p = d.notification.recipientPerson;
      const destination =
        d.channel === 'EMAIL'
          ? (p.email ? `${p.email[0]}•••@${p.email.split('@')[1]}` : null)
          : (p.primaryPhone ? `••••••${p.primaryPhone.slice(-4)}` : null);
      return { id: d.id, event: d.notification.eventKey, channel: d.channel, status: d.status, error: d.error, destination, createdAt: d.createdAt.toISOString() };
    });
  }

  async listFor(auth: AuthContext): Promise<NotificationList> {
    const where = { recipientPersonId: auth.personId };
    const [rows, unread] = [
      await this.db.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: 50 }),
      await this.db.notification.count({ where: { ...where, readAt: null } }),
    ];
    return {
      unread,
      items: rows.map((n) => {
        const data = n.data as unknown as StoredData;
        return { id: n.id, title: data.title, body: data.body, read: n.readAt !== null, createdAt: n.createdAt.toISOString() };
      }),
    };
  }

  async markRead(id: string, auth: AuthContext): Promise<void> {
    const r = await this.db.notification.updateMany({ where: { id, recipientPersonId: auth.personId }, data: { readAt: new Date() } });
    if (r.count === 0) throw errors.notFound();
  }

  /** Puts held messages back in the queue once their recipient's quiet hours are over. */
  async releaseHeld(): Promise<number> {
    const held = await this.db.notificationDelivery.findMany({
      where: { status: 'HELD' },
      include: { notification: { select: { recipientPersonId: true } } },
      take: 500,
    });
    let released = 0;
    for (const d of held) {
      const p = await this.db.notificationPreference.findUnique({ where: { personId: d.notification.recipientPersonId } });
      if (inQuietHours(p?.quietFrom ?? null, p?.quietUntil ?? null, this.clock.now())) continue;
      await this.db.$transaction(async (tx) => {
        const r = await tx.notificationDelivery.updateMany({ where: { id: d.id, status: 'HELD' }, data: { status: 'QUEUED' } });
        if (r.count === 1) {
          await emit(tx, { type: 'notification.delivery.queued', aggregateType: 'notification_delivery', aggregateId: d.id, payload: {} });
          released++;
        }
      });
    }
    return released;
  }

  async preferencesOf(personId: string): Promise<NotificationPreferences> {
    const p = await this.db.notificationPreference.findUnique({ where: { personId } });
    return { emailOn: p?.emailOn ?? true, smsOn: p?.smsOn ?? true, pushOn: p?.pushOn ?? true, quietFrom: p?.quietFrom ?? null, quietUntil: p?.quietUntil ?? null };
  }

  async setPreferences(personId: string, input: NotificationPreferences, userId: string | null): Promise<NotificationPreferences> {
    await this.db.notificationPreference.upsert({
      where: { personId },
      create: { personId, ...input, createdBy: userId },
      update: { ...input, updatedBy: userId },
    });
    return this.preferencesOf(personId);
  }

  private async settle(id: string, status: 'SUPPRESSED', error: string): Promise<void> {
    await this.db.notificationDelivery.update({ where: { id }, data: { status, error } });
  }
}
