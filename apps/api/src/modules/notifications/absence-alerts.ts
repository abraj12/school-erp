import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { day, istDate, workingDates } from '../calendar/working-days.js';
import { SETTINGS } from '../platform/application/settings.js';
import { NotificationsService } from './notifications.service.js';

const readable = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

@Injectable()
export class AbsenceAlerts {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  /** How long to wait after a register changes before reading it, so quick corrections send nothing. */
  async holdMs(): Promise<number> {
    const def = SETTINGS['attendance.alertHoldMinutes'];
    const stored = await this.db.setting.findUnique({ where: { key: 'attendance.alertHoldMinutes' } });
    const parsed = def.schema.safeParse(stored?.value);
    return (parsed.success ? parsed.data : def.default) * 60_000;
  }

  /**
   * Reads the register as it is now and tells guardians what they need to know: that a student is
   * absent or late, or that an earlier alert was wrong. Idempotent.
   */
  async run(registerId: string): Promise<void> {
    const r = await this.db.attendanceRegister.findUnique({
      where: { id: registerId },
      include: {
        section: { include: { class: true } },
        records: {
          include: {
            enrollment: {
              include: {
                student: {
                  include: {
                    person: true,
                    guardians: {
                      where: { OR: [{ isPrimary: true }, { portalAccess: true }] },
                      include: { guardian: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!r || !r.submittedAt || r.voidedAt) return;
    const date = day(r.date);
    const now = this.clock.now();
    // Backfilling old registers must not text parents about last month.
    if (date < istDate(new Date(now.getTime() - 86_400_000))) return;
    const school = await workingDates(this.db, { academicYearId: r.section.academicYearId, stage: r.section.class.stage, from: date, to: date });
    if (school.length === 0) return;

    const when = readable.format(r.date);
    for (const rec of r.records) {
      const student = rec.enrollment.student;
      const name = student.person.firstName;
      for (const link of student.guardians) {
        const personId = link.guardian.personId;
        const alertKey = `attendance.alert:${student.id}:${date}:${personId}`;
        if (rec.status === 'ABSENT' || rec.status === 'LATE') {
          await this.notifications.notify({
            eventKey: 'attendance.absent', personId, dedupeKey: alertKey, studentId: student.id, channels: ['SMS'],
            title: rec.status === 'ABSENT' ? `${name} was marked absent` : `${name} was marked late`,
            body: `${name} was marked ${rec.status === 'ABSENT' ? 'absent' : 'late'} at school on ${when}. If this is unexpected, please call the school office.`,
          });
        } else if (await this.db.notification.count({ where: { dedupeKey: alertKey } })) {
          await this.notifications.notify({
            eventKey: 'attendance.correction', personId, dedupeKey: `attendance.correction:${student.id}:${date}:${personId}`, studentId: student.id, channels: ['SMS'],
            title: `Attendance for ${name} was corrected`,
            body: `The earlier message about ${name} on ${when} has been corrected by the school. We are sorry for any worry it caused.`,
          });
        }
      }
    }
  }
}
