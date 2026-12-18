import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { istDate } from '../calendar/working-days.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { peopleWith } from '../operations/shared.js';

type Slot = 'MORNING' | 'EVENING' | 'NIGHT';
/** The school's times by which each roll call must be in. */
export const ROLL_CALL_DEADLINES: Record<Slot, string> = { MORNING: '07:30', EVENING: '18:30', NIGHT: '21:30' };
const SLOT_NAME: Record<Slot, string> = { MORNING: 'morning', EVENING: 'evening', NIGHT: 'night' };
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const clockTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });

/** A roll call nobody has submitted by its deadline is a child nobody has counted. */
@Injectable()
export class HostelWatch {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  /** Returns how many hostel and slot pairs were flagged. Each is flagged once a day. */
  async rollCalls(deadlines: Record<Slot, string> = ROLL_CALL_DEADLINES): Promise<number> {
    const now = this.clock.now();
    const date = istDate(now);
    const nowMin = minutesOf(clockTime.format(now));
    const due = (Object.keys(deadlines) as Slot[]).filter((slot) => nowMin >= minutesOf(deadlines[slot]));
    if (due.length === 0) return 0;
    const hostels = await this.db.hostel.findMany({
      where: { hostelAdmissionHostel: { some: { status: 'ACTIVE' } } },
      include: { hostelWardenHostel: { where: { employee: { status: { in: ['ACTIVE', 'ON_NOTICE'] } } }, include: { employee: true } }, rollCallHostel: { where: { date: new Date(date) } } },
    });
    const principals = await peopleWith(this.db, new Date(date), ['hostel_admissions.approve']);
    let flagged = 0;
    for (const h of hostels) {
      for (const slot of due) {
        if (h.rollCallHostel.some((r) => r.slot === slot && r.status === 'SUBMITTED')) continue;
        const key = `hostel.roll_call_overdue:${h.id}:${date}:${slot}`;
        if (await this.db.notification.count({ where: { dedupeKey: { startsWith: `${key}:` } } })) continue;
        const who = [...new Set([...principals, ...h.hostelWardenHostel.map((w) => w.employee.personId)])];
        for (const personId of who) {
          await this.notifications.notify({
            eventKey: 'hostel.roll_call_overdue', personId, dedupeKey: `${key}:${personId}`, channels: ['SMS'],
            title: `${h.name} ${SLOT_NAME[slot]} roll call is overdue`, body: `The ${SLOT_NAME[slot]} roll call for ${h.name} was due by ${deadlines[slot]} and has not been submitted.`,
          });
        }
        flagged++;
      }
    }
    return flagged;
  }
}
