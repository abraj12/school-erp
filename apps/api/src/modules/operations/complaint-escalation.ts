import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { NotificationsService } from '../notifications/notifications.service.js';

/**
 * A complaint that is still open after its deadline is escalated to the people who handle complaints, once.
 * The notice carries the ticket number only: a complaint can be about a child or about a member of staff.
 */
@Injectable()
export class ComplaintEscalation {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  private async handlers(confidential: boolean): Promise<string[]> {
    const today = new Date(istDate(this.clock.now()));
    const keys = confidential ? ['complaints.confidential'] : ['complaints.confidential', 'complaints.handle'];
    const users = await this.db.user.findMany({
      where: {
        status: 'ACTIVE',
        roles: { some: { status: 'ACTIVE', validFrom: { lte: today }, OR: [{ validUntil: null }, { validUntil: { gte: today } }], role: { permissions: { some: { permission: { key: { in: keys } } } } } } },
      },
      select: { personId: true },
    });
    return [...new Set(users.map((u) => u.personId))];
  }

  /** Returns how many complaints were escalated. Safe to run at any time. */
  async run(): Promise<number> {
    const now = this.clock.now();
    const due = await this.db.complaint.findMany({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] }, dueAt: { lt: now }, escalatedAt: null }, take: 100 });
    let escalated = 0;
    for (const c of due) {
      const claimed = await this.db.$transaction(async (tx) => {
        // The condition on escalatedAt is the claim: whoever sets it sends the notices.
        const r = await tx.complaint.updateMany({ where: { id: c.id, escalatedAt: null, status: { in: ['OPEN', 'IN_PROGRESS'] } }, data: { escalatedAt: now } });
        if (r.count === 0) return false;
        await tx.complaintMessage.create({ data: { complaintId: c.id, body: 'Escalated: this complaint was still open after its deadline.', internal: true, fromStaff: true } });
        await audit(tx, { userId: null, requestId: randomUUID(), ip: null }, { action: 'complaint.escalated', entityType: 'complaint', entityId: c.id });
        return true;
      });
      if (!claimed) continue;
      for (const personId of await this.handlers(c.confidential)) {
        await this.notifications.notify({
          eventKey: 'complaint.escalated', personId, dedupeKey: `complaint.escalated:${c.id}:${personId}`, channels: ['EMAIL'],
          title: `Overdue complaint ${c.ticketNo}`, body: `Complaint ${c.ticketNo} (${c.category.toLowerCase().replace('_', ' ')}) is past its deadline and still open. Please look at it in Complaints.`,
        });
      }
      escalated++;
    }
    return escalated;
  }
}
