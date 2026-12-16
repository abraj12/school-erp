import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { aiDecisionSchema, aiDraftRequestSchema, type AiDraftView, type AttendancePatternRow, type FeeForecast } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { teachingNow } from '../engagement/shared.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { fullName, list } from '../operations/shared.js';
import { AI_PROVIDER, type AiProvider } from './ai.js';

type In<S extends z.ZodType> = z.output<S>;
const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const WINDOW_DAYS = 42;
const RUN_LENGTH = 5;
const SAME_DAY = 3;
const AI_MONTHLY_LIMIT = 200;

@Injectable()
export class Insights {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AI_PROVIDER) private readonly ai: AiProvider,
  ) {}

  /** Plain counting, no model: the same registers always give the same answer, and a teacher can check it by hand. */
  async attendancePatterns(auth: AuthContext): Promise<AttendancePatternRow[]> {
    const since = new Date(Date.parse(istDate(this.clock.now())) - WINDOW_DAYS * 86_400_000);
    const enrollments = await this.db.enrollment.findMany({
      where: { status: 'ACTIVE', student: { status: 'ACTIVE' }, ...(auth.permissions.has('analytics.academic.read') ? {} : { section: { assignments: { some: teachingNow(this.clock, auth.personId) } } }) },
      include: {
        student: { include: { person: true } },
        section: { include: { class: true } },
        attendance: { where: { register: { date: { gte: since }, submittedAt: { not: null }, voidedAt: null } }, include: { register: { select: { date: true } } } },
      },
    });
    const out: AttendancePatternRow[] = [];
    for (const e of enrollments) {
      const days = e.attendance.map((r) => ({ date: r.register.date, absent: r.status === 'ABSENT' })).sort((a, b) => a.date.getTime() - b.date.getTime());
      const patterns: string[] = [];
      let run = 0;
      let longest = 0;
      const byWeekday = new Array<number>(7).fill(0);
      for (const d of days) {
        run = d.absent ? run + 1 : 0;
        longest = Math.max(longest, run);
        if (d.absent) byWeekday[d.date.getUTCDay()]!++;
      }
      if (longest >= RUN_LENGTH) patterns.push(`Absent ${longest} school days in a row.`);
      const total = byWeekday.reduce((a, b) => a + b, 0);
      const worst = byWeekday.indexOf(Math.max(...byWeekday));
      if (byWeekday[worst]! >= SAME_DAY && byWeekday[worst]! >= total * 0.6) patterns.push(`Absent on ${byWeekday[worst]} ${DAYS[worst]} in the last 6 weeks.`);
      if (patterns.length) out.push({ studentId: e.studentId, student: fullName(e.student.person), class: e.section.class.name, section: e.section.name, patterns });
    }
    return out.sort((a, b) => a.student.localeCompare(b.student));
  }

  async feeForecast(): Promise<FeeForecast> {
    const thisMonth = istDate(this.clock.now()).slice(0, 7);
    const start = new Date(`${thisMonth}-01T00:00:00Z`);
    const from = new Date(start);
    from.setUTCMonth(from.getUTCMonth() - 6);
    const payments = await this.db.payment.findMany({ where: { status: 'CAPTURED', receivedOn: { gte: from, lt: start } }, select: { amount: true, receivedOn: true } });
    const months = new Map<string, number>();
    for (const p of payments) {
      const key = p.receivedOn!.toISOString().slice(0, 7);
      months.set(key, (months.get(key) ?? 0) + Number(p.amount));
    }
    const owed = await this.db.invoice.aggregate({ where: { status: { in: ['ISSUED', 'PARTIALLY_PAID'] } }, _sum: { total: true, paid: true } });
    const outstanding = Number((owed._sum.total ?? 0n) - (owed._sum.paid ?? 0n));
    const sums = [...months.values()].sort((a, b) => a - b);
    if (sums.length < 3) return { monthlyEstimate: null, basedOnMonths: sums.length, outstanding };
    const mid = Math.floor(sums.length / 2);
    const median = sums.length % 2 ? sums[mid]! : Math.round((sums[mid - 1]! + sums[mid]!) / 2);
    return { monthlyEstimate: median, basedOnMonths: sums.length, outstanding };
  }

  // ---- AI drafts

  async drafts(): Promise<AiDraftView[]> {
    const rows = await this.db.aiDraft.findMany({ orderBy: { id: 'desc' }, take: 100 });
    return rows.map((d) => ({ id: d.id, text: d.text, status: d.status }));
  }

  async draft(input: In<typeof aiDraftRequestSchema>, actor: Actor) {
    if (!this.ai.configured) throw errors.unavailable('AI_NOT_CONFIGURED', 'AI summaries are switched off. They need the school to choose a provider and approve what may be sent to it.');
    if (!(await this.db.section.count({ where: { id: input.sectionId } }))) throw errors.notFound();
    const monthStart = new Date(`${istDate(this.clock.now()).slice(0, 7)}-01T00:00:00+05:30`);
    if ((await this.db.aiDraft.count({ where: { createdAt: { gte: monthStart } } })) >= AI_MONTHLY_LIMIT) throw errors.rule('AI_BUDGET_REACHED', `The limit of ${AI_MONTHLY_LIMIT} AI summaries this month has been reached.`);
    const since = new Date(Date.parse(istDate(this.clock.now())) - 28 * 86_400_000);
    const groups = await this.db.attendanceRecord.groupBy({ by: ['status'], where: { register: { sectionId: input.sectionId, date: { gte: since }, submittedAt: { not: null }, voidedAt: null } }, _count: true });
    // Only totals leave this function: no names, ids, class labels or dates of birth.
    const counts = groups.map((g) => `${g.status}: ${g._count}`).join(', ') || 'no registers were submitted';
    const text = await this.ai.complete(`Write two plain sentences for a school principal summarising one class's attendance over the last four weeks. Counts of daily marks: ${counts}. Do not speculate about causes.`);
    return this.db.aiDraft.create({ data: { kind: input.kind, text: text.slice(0, 5000), createdBy: actor.userId }, select: { id: true } });
  }

  async decide(id: string, approve: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const status = approve ? 'APPROVED' as const : 'REJECTED' as const;
      const r = await tx.aiDraft.updateMany({ where: { id, status: 'PENDING' }, data: { status, decidedBy: actor.userId, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('ALREADY_DECIDED', 'This draft has already been dealt with.');
      await audit(tx, actor, { action: `ai_draft.${status.toLowerCase()}`, entityType: 'ai_draft', entityId: id });
      return { id, status };
    });
  }
}

@Controller()
export class InsightsController {
  constructor(private readonly insights: Insights) {}

  /** ASSIGNED callers are limited by the service to the classes they teach. */
  @RequirePermission('analytics.academic.read', { scopes: ['ALL', 'ASSIGNED'] })
  @Get('insights/attendance-patterns')
  async patterns(@Auth() ctx: AuthContext) {
    return list(await this.insights.attendancePatterns(ctx));
  }

  @RequirePermission('invoices.read')
  @Get('insights/fee-forecast')
  forecast() {
    return this.insights.feeForecast();
  }

  @RequirePermission('ai.use')
  @Get('ai/drafts')
  async drafts() {
    return list(await this.insights.drafts());
  }

  @RequirePermission('ai.use')
  @Post('ai/drafts')
  draft(@Body(new Valid(aiDraftRequestSchema)) b: In<typeof aiDraftRequestSchema>, @CurrentActor() actor: Actor) {
    return this.insights.draft(b, actor);
  }

  @RequirePermission('ai.use')
  @Post('ai/drafts/:id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(aiDecisionSchema)) b: In<typeof aiDecisionSchema>, @CurrentActor() actor: Actor) {
    return this.insights.decide(id, b.approve, actor);
  }
}
