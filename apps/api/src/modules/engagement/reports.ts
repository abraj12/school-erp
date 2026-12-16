import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { reportScheduleSchema, type ReportScheduleView } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { ReportKind } from '../../generated/prisma/client.js';
import { istDate } from '../calendar/working-days.js';
import { AccessService } from '../iam/application/access.service.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { isUniqueViolation, list } from '../operations/shared.js';

type In<S extends z.ZodType> = z.output<S>;

/** What a person must hold, at the moment a report is sent, to receive it. */
const NEEDS: Record<ReportKind, string> = { FEES_OUTSTANDING: 'invoices.read', ATTENDANCE_TODAY: 'attendance.read' };

@Injectable()
export class ScheduledReports {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly access: AccessService,
    private readonly notifications: NotificationsService,
  ) {}

  private async allowed(userId: string, report: ReportKind) {
    // These are whole-school figures, so holding the permission for one's own classes is not enough.
    return (await this.access.forUser(userId)).permissions.get(NEEDS[report])?.has('ALL') === true;
  }

  async mine(userId: string): Promise<ReportScheduleView[]> {
    const rows = await this.db.reportSchedule.findMany({ where: { userId }, orderBy: { id: 'asc' } });
    return rows.map((r) => ({ id: r.id, report: r.report, weekday: r.weekday }));
  }

  async create(input: In<typeof reportScheduleSchema>, auth: AuthContext) {
    if (!(await this.allowed(auth.userId, input.report))) throw errors.forbidden();
    try {
      return await this.db.reportSchedule.create({ data: { ...input, userId: auth.userId, createdBy: auth.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('ALREADY_SCHEDULED', 'You already receive this report. Remove it first to change the day.');
      throw e;
    }
  }

  async remove(id: string, userId: string) {
    const r = await this.db.reportSchedule.deleteMany({ where: { id, userId } });
    if (r.count === 0) throw errors.notFound();
  }

  private async summary(report: ReportKind, today: string): Promise<string> {
    if (report === 'FEES_OUTSTANDING') {
      const sum = await this.db.invoice.aggregate({ where: { status: { in: ['ISSUED', 'PARTIALLY_PAID'] } }, _sum: { total: true, paid: true }, _count: true });
      const due = Number((sum._sum.total ?? 0n) - (sum._sum.paid ?? 0n));
      return `₹${(due / 100).toLocaleString('en-IN')} is outstanding on ${sum._count} ${sum._count === 1 ? 'invoice' : 'invoices'}.`;
    }
    const registers = await this.db.attendanceRegister.count({ where: { date: new Date(today), submittedAt: { not: null }, voidedAt: null } });
    const absent = await this.db.attendanceRecord.count({ where: { status: 'ABSENT', register: { date: new Date(today), submittedAt: { not: null }, voidedAt: null } } });
    return `${registers} ${registers === 1 ? 'register is' : 'registers are'} in today, with ${absent} ${absent === 1 ? 'child' : 'children'} marked absent.`;
  }

  /** Sends whatever is due today. Safe to call as often as the worker likes: each report goes once per day. */
  async runDue(): Promise<void> {
    const today = istDate(this.clock.now());
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    for (const schedule of await this.db.reportSchedule.findMany({ where: { weekday } })) {
      const user = await this.db.user.findFirst({ where: { id: schedule.userId, status: 'ACTIVE' }, select: { personId: true } });
      if (!user || !(await this.allowed(schedule.userId, schedule.report))) continue;
      await this.notifications.notify({
        eventKey: 'report.scheduled', personId: user.personId, dedupeKey: `report:${schedule.id}:${today}`, channels: [],
        title: `Weekly report: ${schedule.report === 'FEES_OUTSTANDING' ? 'fees outstanding' : 'attendance'}`,
        body: await this.summary(schedule.report, today),
      });
    }
  }
}

@Controller('report-schedules')
export class ReportSchedulesController {
  constructor(private readonly reports: ScheduledReports) {}

  /** Each person manages their own schedules; whether they may have a given report is checked per report. */
  @RequirePermission('reports.schedule')
  @Get()
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.reports.mine(ctx.userId));
  }

  @RequirePermission('reports.schedule')
  @Post()
  create(@Body(new Valid(reportScheduleSchema)) b: In<typeof reportScheduleSchema>, @Auth() ctx: AuthContext) {
    return this.reports.create(b, ctx);
  }

  @RequirePermission('reports.schedule')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    await this.reports.remove(id, ctx.userId);
  }
}
