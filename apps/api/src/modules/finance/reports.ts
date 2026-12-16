import { Controller, Get, Header, Inject, Injectable } from '@nestjs/common';
import type { AdminDashboard, DefaulterRow } from '@erp/contracts';
import { randomUUID } from 'node:crypto';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { audit } from '../audit/index.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import { day, istDate } from '../calendar/working-days.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { Approvals } from './approvals.js';

/** One CSV cell. Text a spreadsheet would treat as a formula is prefixed so it stays text. */
function cell(value: string | number): string {
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

@Injectable()
export class Reports {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
    private readonly attendance: AttendanceService,
  ) {}

  async defaulters(): Promise<DefaulterRow[]> {
    const today = istDate(this.clock.now());
    const rows = await this.db.$queryRaw<{ id: string; admission_no: string; first_name: string; last_name: string | null; outstanding: bigint; oldest: Date }[]>`
      SELECT s.id, s.admission_no, p.first_name, p.last_name,
             sum(i.total - i.paid)::bigint AS outstanding, min(i.due_date) AS oldest
      FROM invoices i
      JOIN students s ON s.id = i.student_id
      JOIN persons p ON p.id = s.person_id
      WHERE i.status IN ('ISSUED', 'PARTIALLY_PAID') AND i.due_date < ${today}::date
      GROUP BY s.id, s.admission_no, p.first_name, p.last_name
      ORDER BY min(i.due_date), s.admission_no`;
    return rows.map((r) => ({
      studentId: r.id, admissionNo: r.admission_no, student: [r.first_name, r.last_name].filter(Boolean).join(' '),
      outstanding: Number(r.outstanding), oldestDue: day(r.oldest), daysOverdue: Math.round((Date.parse(today) - Date.parse(day(r.oldest))) / 86_400_000),
    }));
  }

  async defaultersCsv(actor: Actor): Promise<string> {
    const rows = await this.defaulters();
    // An export of personal data is itself recorded.
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'report.exported', entityType: 'report', entityId: randomUUID(), after: { report: 'defaulters', rows: rows.length } }));
    const head = ['Admission number', 'Student', 'Outstanding (Rs)', 'Oldest due date', 'Days overdue'];
    const lines = rows.map((r) => [r.admissionNo, r.student, (r.outstanding / 100).toFixed(2), r.oldestDue, r.daysOverdue].map(cell).join(','));
    return [head.join(','), ...lines].join('\r\n') + '\r\n';
  }

  async dashboard(auth: AuthContext): Promise<AdminDashboard> {
    const today = istDate(this.clock.now());
    const out: AdminDashboard = { asOf: this.clock.now().toISOString(), approvals: (await this.approvals.inbox(auth)).length };
    if (auth.permissions.has('attendance.read')) {
      const board = (await this.attendance.board(today)).filter((s) => s.enrolled > 0 && s.state !== 'NOT_A_SCHOOL_DAY');
      out.attendance = {
        sections: board.length,
        submitted: board.filter((s) => s.state === 'SUBMITTED' || s.state === 'LOCKED').length,
        absent: board.reduce((n, s) => n + s.absent, 0),
      };
    }
    if (auth.permissions.has('payments.read') && auth.permissions.has('invoices.read')) {
      const captured = (from: string) => this.db.payment.aggregate({
        where: { status: 'CAPTURED', receivedOn: { gte: new Date(from), lte: new Date(today) } },
        _sum: { amount: true },
      });
      const open = await this.db.invoice.aggregate({ where: { status: { in: ['ISSUED', 'PARTIALLY_PAID'] } }, _sum: { total: true, paid: true } });
      out.money = {
        collectedToday: Number((await captured(today))._sum.amount ?? 0n),
        collectedThisMonth: Number((await captured(`${today.slice(0, 7)}-01`))._sum.amount ?? 0n),
        outstanding: Number((open._sum.total ?? 0n) - (open._sum.paid ?? 0n)),
      };
    }
    if (auth.permissions.has('enquiries.read') && auth.permissions.has('applications.read')) {
      out.admissions = {
        newEnquiries: await this.db.enquiry.count({ where: { status: 'NEW' } }),
        openApplications: await this.db.application.count({ where: { status: { in: ['SUBMITTED', 'UNDER_REVIEW', 'TEST_SCHEDULED', 'WAITLISTED', 'OFFERED', 'ACCEPTED'] } } }),
      };
    }
    return out;
  }
}

@Controller()
export class ReportsController {
  constructor(private readonly reports: Reports) {}

  @RequirePermission('invoices.read')
  @Get('reports/defaulters')
  async defaulters() {
    return { items: await this.reports.defaulters(), nextCursor: null };
  }

  @RequirePermission('invoices.read')
  @Get('reports/defaulters.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="defaulters.csv"')
  csv(@CurrentActor() actor: Actor) {
    return this.reports.defaultersCsv(actor);
  }

  /** Each figure is included only if the caller holds the permission behind it. */
  @Authenticated()
  @Get('dashboards/admin')
  dashboard(@Auth() ctx: AuthContext) {
    return this.reports.dashboard(ctx);
  }
}
