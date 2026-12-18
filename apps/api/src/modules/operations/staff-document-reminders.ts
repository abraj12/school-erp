import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { istDate } from '../calendar/working-days.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { isoDay } from './shared.js';

/** Tells a staff member when one of their documents is about to run out, and again in the last week and once it has. */
@Injectable()
export class StaffDocumentReminders {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  /** Returns how many new reminders were raised. Safe to run at any time: each stage is raised once per document. */
  async run(): Promise<number> {
    const today = Date.parse(istDate(this.clock.now()));
    const docs = await this.db.staffDocument.findMany({
      where: { status: { not: 'REJECTED' }, expiresOn: { not: null, lte: new Date(today + 30 * 86_400_000) }, employee: { status: { in: ['ACTIVE', 'ON_NOTICE'] } } },
      include: { employee: { select: { personId: true } } },
    });
    let raised = 0;
    for (const d of docs) {
      const left = Math.floor((Date.parse(isoDay(d.expiresOn!)) - today) / 86_400_000);
      const stage = left < 0 ? 'expired' : left <= 7 ? 'week' : 'month';
      const dedupeKey = `staff_document.expiring:${d.id}:${stage}`;
      if (await this.db.notification.count({ where: { dedupeKey } })) continue;
      await this.notifications.notify({
        eventKey: 'staff_document.expiring', personId: d.employee.personId, dedupeKey, channels: ['EMAIL'],
        title: left < 0 ? 'A document of yours has run out' : 'A document of yours runs out soon',
        body: left < 0
          ? `Your ${d.kind} ran out on ${isoDay(d.expiresOn!)}. Please give the school office a new one.`
          : `Your ${d.kind} runs out on ${isoDay(d.expiresOn!)}. Please give the school office a renewed copy before then.`,
      });
      raised++;
    }
    return raised;
  }
}
