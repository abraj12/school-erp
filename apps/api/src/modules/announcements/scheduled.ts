import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { audit } from '../audit/index.js';
import { emit } from '../platform/events/outbox.js';

/** Publishes announcements whose time has come. Safe to run at any moment and any number of times. */
@Injectable()
export class ScheduledAnnouncements {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async publishDue(): Promise<number> {
    const due = await this.db.announcement.findMany({ where: { status: 'SCHEDULED', publishAt: { lte: this.clock.now() } }, select: { id: true }, take: 100 });
    let published = 0;
    for (const { id } of due) {
      await this.db.$transaction(async (tx) => {
        // The status in the condition means a second runner, or a manual publish, cannot publish it again.
        const r = await tx.announcement.updateMany({ where: { id, status: 'SCHEDULED' }, data: { status: 'PUBLISHED' } });
        if (r.count === 0) return;
        await emit(tx, { type: 'announcement.published', aggregateType: 'announcement', aggregateId: id, payload: {} });
        await audit(tx, { userId: null, requestId: randomUUID(), ip: null }, { action: 'announcement.published', entityType: 'announcement', entityId: id, reason: 'Scheduled time reached' });
        published++;
      });
    }
    return published;
  }
}
