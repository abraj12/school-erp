import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { ClassStage } from '../../generated/prisma/client.js';
import { istDate, workingDates } from '../calendar/working-days.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { isoDay, peopleWith } from '../operations/shared.js';

const LATE_AFTER_MIN = 10;
const QUIET_AFTER_MIN = 5;
const STAGES = Object.values(ClassStage);
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const clockTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });

/**
 * The day's trips, made from the standing runs, and the watch over them. Buses carry children of every stage,
 * so a day counts if any stage has school that day.
 */
@Injectable()
export class TripAutomation {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  private async managers() {
    return peopleWith(this.db, new Date(istDate(this.clock.now())), ['transport.manage']);
  }

  private async isSchoolDay(date: string): Promise<boolean> {
    const year = await this.db.academicYear.findFirst({ where: { startsOn: { lte: new Date(date) }, endsOn: { gte: new Date(date) } } });
    if (!year) return false;
    for (const stage of STAGES) {
      if ((await workingDates(this.db, { academicYearId: year.id, stage, from: date, to: date })).length > 0) return true;
    }
    return false;
  }

  /** Makes today's trips. Returns how many were made; safe to run again. */
  async schedule(): Promise<number> {
    const date = istDate(this.clock.now());
    if (!(await this.isSchoolDay(date))) return 0;
    const templates = await this.db.tripTemplate.findMany({ include: { vehicle: true, route: true } });
    const managers = await this.managers();
    let made = 0;
    for (const x of templates) {
      const v = x.vehicle;
      const fit = v.status === 'ACTIVE' && isoDay(v.insuranceUntil) >= date && isoDay(v.fitnessUntil) >= date;
      if (!fit) {
        for (const personId of managers) {
          await this.notifications.notify({
            eventKey: 'trip.not_scheduled', personId, dedupeKey: `trip.not_scheduled:${v.id}:${date}:${personId}`, channels: ['SMS'],
            title: `${v.registrationNo} cannot run today`, body: `${v.registrationNo} is out of service or its insurance or fitness certificate has run out, so the ${x.route.name} run has no trip today.`,
          });
        }
        continue;
      }
      const row = await this.db.trip.createMany({
        data: [{ tripTemplateId: x.id, date: new Date(date), vehicleId: x.vehicleId, driverId: x.driverId, attendantId: x.attendantId }],
        skipDuplicates: true,
      });
      made += row.count;
    }
    return made;
  }

  /** Tells the managers and the crew once. Returns false when this alert has been sent before. */
  private async tell(trip: { driver: { personId: string; status: string }; attendant: { personId: string; status: string } | null }, eventKey: string, key: string, title: string, body: string, managers: string[]): Promise<boolean> {
    if (await this.db.notification.count({ where: { dedupeKey: { startsWith: `${eventKey}:${key}:` } } })) return false;
    // People who have left the staff are not told.
    const crew = [trip.driver, trip.attendant].filter((e): e is { personId: string; status: string } => e !== null && (e.status === 'ACTIVE' || e.status === 'ON_NOTICE'));
    const who = [...new Set([...managers, ...crew.map((e) => e.personId)])];
    for (const personId of who) {
      await this.notifications.notify({ eventKey, personId, dedupeKey: `${eventKey}:${key}:${personId}`, channels: ['SMS'], title, body });
    }
    return true;
  }

  /** Flags trips that have not started on time and running trips that have gone quiet. Returns how many alerts were raised. */
  async watch(): Promise<number> {
    const now = this.clock.now();
    const date = new Date(istDate(now));
    const nowMin = minutesOf(clockTime.format(now));
    const managers = await this.managers();
    const trips = await this.db.trip.findMany({
      where: { date, status: { in: ['SCHEDULED', 'LIVE'] } },
      include: { tripTemplate: { include: { route: true } }, driver: true, attendant: true },
    });
    let raised = 0;
    for (const trip of trips) {
      const name = `${trip.tripTemplate.route.name} ${trip.tripTemplate.direction.toLowerCase()}`;
      if (trip.status === 'SCHEDULED') {
        if (nowMin < minutesOf(trip.tripTemplate.startsAt) + LATE_AFTER_MIN) continue;
        if (await this.tell(trip, 'trip.late', trip.id, `${name} has not started`, `The ${name} trip was due at ${trip.tripTemplate.startsAt} and has not been started.`, managers)) raised++;
        continue;
      }
      const lastHeard = trip.locatedAt ?? trip.startedAt;
      if (!lastHeard || now.getTime() - lastHeard.getTime() < QUIET_AFTER_MIN * 60_000) continue;
      // The time of the last position is part of the key, so a bus that goes quiet again later is flagged again.
      if (await this.tell(trip, 'trip.quiet', `${trip.id}:${lastHeard.toISOString()}`, `${name} has gone quiet`, `No position has been received from the ${name} bus for over ${QUIET_AFTER_MIN} minutes.`, managers)) raised++;
    }
    return raised;
  }
}
