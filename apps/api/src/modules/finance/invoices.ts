import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, type OnModuleInit } from '@nestjs/common';
import {
  cancelInvoiceSchema, createInvoiceSchema, invoiceQuerySchema, invoiceRunSchema, lateFeeRuleSchema,
  type InvoiceListItem, type InvoiceRunView, type InvoiceView, type LateFeeRuleView,
} from '@erp/contracts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { nextNumber } from '../platform/application/numbering.js';
import { emit } from '../platform/events/outbox.js';
import { Approvals } from './approvals.js';
import { idempotent } from './idempotency.js';
import { post, reverseSource } from './ledger.js';

type In<S extends z.ZodType> = z.output<S>;

interface PlannedLine {
  feeHeadId: string;
  kind: 'CHARGE' | 'CONCESSION' | 'LATE_FEE';
  amount: number;
  description: string;
  sourceKey: string;
}
interface PlannedInvoice {
  studentId: string;
  dueDate: string;
  lines: PlannedLine[];
}

const totalOf = (lines: PlannedLine[]) => lines.reduce((s, l) => s + (l.kind === 'CONCESSION' ? -l.amount : l.amount), 0);
export const openStatus = (total: number, paid: number) => (paid >= total ? 'PAID' : paid > 0 ? 'PARTIALLY_PAID' : 'ISSUED') as 'PAID' | 'PARTIALLY_PAID' | 'ISSUED';

/** Takes the student's row lock. Every change to what a student owes or has paid goes through this first. */
export async function lockStudent(tx: Tx, studentId: string): Promise<void> {
  const rows = await tx.$queryRaw<unknown[]>`SELECT 1 FROM students WHERE id = ${studentId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw errors.notFound();
}
export async function advanceBalance(tx: Db | Tx, studentId: string): Promise<number> {
  const r = await tx.advanceMovement.aggregate({ where: { studentId }, _sum: { amount: true } });
  return Number(r._sum.amount ?? 0);
}

const SERVICES = ['TRANSPORT', 'HOSTEL', 'MESS'] as const;
type Service = (typeof SERVICES)[number];
const isService = (kind: string): kind is Service => (SERVICES as readonly string[]).includes(kind);
/** Riders whose stop has no fare of its own, and every hostel resident. */
const GENERAL = 'general';
/** For one student and month: how many days they used a service, by fare, and the fare they started the month on. */
interface Usage {
  first: string;
  days: Map<string, number>;
}

/**
 * Works out who used the bus and the hostel in a month, day by day, counting only days since they joined the class.
 * A child with a morning and an afternoon seat is one rider, charged by the morning stop.
 */
async function serviceUsage(db: Db | Tx, students: { id: string; joined: string }[], period: string, daysInMonth: number) {
  const ids = students.map((s) => s.id);
  const first = new Date(`${period}-01`);
  const last = new Date(`${period}-${daysInMonth}`);
  const [seats, stays, meals, rebates] = await Promise.all([
    db.transportAllocation.findMany({
      where: { studentId: { in: ids }, validFrom: { lte: last }, OR: [{ validUntil: null }, { validUntil: { gte: first } }] },
      include: { stop: true, tripTemplate: { select: { direction: true } } },
      orderBy: { id: 'asc' },
    }),
    db.hostelAdmission.findMany({
      where: {
        studentId: { in: ids }, status: { in: ['ACTIVE', 'CHECKED_OUT'] }, checkedInOn: { lte: last },
        OR: [{ checkedOutOn: null }, { checkedOutOn: { gte: first } }],
      },
    }),
    db.mealSubscription.findMany({
      where: { studentId: { in: ids }, validFrom: { lte: last }, OR: [{ validUntil: null }, { validUntil: { gte: first } }] },
    }),
    db.mealRebate.findMany({ where: { status: 'APPROVED', studentId: { in: ids }, fromDate: { lte: last }, untilDate: { gte: first } } }),
  ]);
  seats.sort((a, b) => (a.tripTemplate.direction === b.tripTemplate.direction ? 0 : a.tripTemplate.direction === 'PICKUP' ? -1 : 1));

  const usage = new Map<string, Partial<Record<Service, Usage>>>();
  const count = (studentId: string, service: Service, fare: string) => {
    const mine = usage.get(studentId) ?? {};
    const u = (mine[service] ??= { first: fare, days: new Map() });
    u.days.set(fare, (u.days.get(fare) ?? 0) + 1);
    usage.set(studentId, mine);
  };
  for (const s of students) {
    const mySeats = seats.filter((x) => x.studentId === s.id);
    const myStays = stays.filter((x) => x.studentId === s.id);
    const myMeals = meals.filter((x) => x.studentId === s.id);
    if (!mySeats.length && !myStays.length && !myMeals.length) continue;
    for (let n = 1; n <= daysInMonth; n++) {
      const date = `${period}-${String(n).padStart(2, '0')}`;
      if (date < s.joined) continue;
      const seat = mySeats.find((x) => day(x.validFrom) <= date && (!x.validUntil || day(x.validUntil) >= date));
      if (seat) count(s.id, 'TRANSPORT', seat.stop.feeHeadId ?? GENERAL);
      if (myStays.some((x) => day(x.checkedInOn!) <= date && (!x.checkedOutOn || day(x.checkedOutOn) >= date))) count(s.id, 'HOSTEL', GENERAL);
      // Days the child was away on a rebate are not charged.
      const rebated = rebates.some((r) => r.studentId === s.id && day(r.fromDate) <= date && day(r.untilDate) >= date);
      if (!rebated && myMeals.some((x) => day(x.validFrom) <= date && (!x.validUntil || day(x.validUntil) >= date))) count(s.id, 'MESS', GENERAL);
    }
  }
  return usage;
}

type InvoiceRow = Prisma.InvoiceGetPayload<{ include: { student: { include: { person: true } } } }>;
export const invoiceItem = (i: InvoiceRow): InvoiceListItem => ({
  id: i.id, invoiceNo: i.invoiceNo, studentId: i.studentId,
  student: [i.student.person.firstName, i.student.person.lastName].filter(Boolean).join(' '),
  admissionNo: i.student.admissionNo, period: i.periodKey, dueDate: day(i.dueDate),
  total: Number(i.total), paid: Number(i.paid), status: i.status,
});

@Injectable()
export class Invoices implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  onModuleInit() {
    this.approvals.register('INVOICE_CANCEL', {
      approve: (tx, c) => this.cancelNow(tx, c.entityId, (c.payload as { release?: boolean }).release === true, c.actor),
      reject: async () => undefined,
    });
  }

  /** What a run for this month would bill right now. Lines that already exist are left out. */
  private async plan(db: Db | Tx, input: In<typeof invoiceRunSchema>) {
    const [y, m] = input.period.split('-').map(Number) as [number, number];
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const start = `${input.period}-01`;
    const end = `${input.period}-${daysInMonth}`;

    const structures = await db.feeStructure.findMany({
      where: { academicYearId: input.academicYearId, status: 'APPROVED' },
      include: { items: { include: { feeHead: true }, orderBy: { id: 'asc' } } },
    });
    const enrollments = await db.enrollment.findMany({
      where: {
        academicYearId: input.academicYearId,
        status: 'ACTIVE',
        joinedOn: { lte: new Date(end) },
        student: { status: 'ACTIVE' },
        ...(input.classId ? { section: { classId: input.classId } } : {}),
      },
      include: { section: true },
      orderBy: { id: 'asc' },
    });
    const awards = await db.scholarshipAward.findMany({
      where: { academicYearId: input.academicYearId, status: 'APPROVED' },
      include: { scheme: true },
      orderBy: { id: 'asc' },
    });

    const overrides = await db.feeOverride.findMany({ where: { academicYearId: input.academicYearId, status: 'APPROVED' } });
    const agreed = new Map(overrides.map((o) => [`${o.studentId}:${o.feeHeadId}`, Number(o.amount)]));

    const usage = await serviceUsage(db, enrollments.map((e) => ({ id: e.studentId, joined: day(e.joinedOn) })), input.period, daysInMonth);

    const planned: PlannedInvoice[] = [];
    for (const e of enrollments) {
      const joined = day(e.joinedOn);
      const lines: PlannedLine[] = [];
      const dueDays: number[] = [];
      for (const s of structures) {
        if (s.classId && s.classId !== e.section.classId) continue;
        for (const item of s.items) {
          if (!item.months.includes(m)) continue;
          const base = agreed.get(`${e.studentId}:${item.feeHeadId}`) ?? Number(item.amount);
          let amount = base;
          const kind = item.feeHead.kind;
          if (isService(kind)) {
            // A bus or hostel fee is owed only for using the bus or the hostel.
            const used = usage.get(e.studentId)?.[kind];
            const fare = kind === 'TRANSPORT' && item.feeHead.stopFare ? item.feeHeadId : GENERAL;
            const days = used?.days.get(fare) ?? 0;
            if (!used || days === 0) continue;
            if (item.prorate) amount = Math.round((base * days) / daysInMonth);
            else if (used.first !== fare) continue;
          } else if (item.prorate && joined > start) {
            const active = daysInMonth - Number(joined.slice(8)) + 1;
            amount = Math.round((base * active) / daysInMonth);
          }
          if (amount <= 0) continue;
          const periodKey = item.once ? `once:${input.academicYearId}` : input.period;
          const key = `${e.studentId}:${item.feeHeadId}:${periodKey}`;
          if (lines.some((l) => l.sourceKey === `${key}:CHARGE`)) continue;
          lines.push({ feeHeadId: item.feeHeadId, kind: 'CHARGE', amount, description: item.feeHead.name, sourceKey: `${key}:CHARGE` });
          dueDays.push(item.dueDay);

          // Percentage awards first, on the original amount, then flat ones; never below zero.
          const applicable = awards
            .filter((a) => a.studentId === e.studentId && a.scheme.feeHeadIds.includes(item.feeHeadId))
            .sort((a, b) => (a.scheme.calc === b.scheme.calc ? 0 : a.scheme.calc === 'PERCENT' ? -1 : 1));
          let left = amount;
          for (const a of applicable) {
            const value = Number(a.scheme.value);
            const off = Math.min(left, a.scheme.calc === 'PERCENT' ? Math.round((amount * value) / 100) : value);
            if (off <= 0) continue;
            left -= off;
            lines.push({ feeHeadId: item.feeHeadId, kind: 'CONCESSION', amount: off, description: a.scheme.name, sourceKey: `${key}:CONCESSION:${a.id}` });
          }
        }
      }
      if (lines.length === 0) continue;
      const taken = new Set(
        (await db.invoiceLine.findMany({ where: { voided: false, sourceKey: { in: lines.map((l) => l.sourceKey.replace(/:CONCESSION:.*$/, ':CHARGE')) } }, select: { sourceKey: true } })).map((l) => l.sourceKey),
      );
      const fresh = lines.filter((l) => !taken.has(l.sourceKey.replace(/:CONCESSION:.*$/, ':CHARGE')));
      if (fresh.length === 0) continue;
      planned.push({ studentId: e.studentId, dueDate: `${input.period}-${String(Math.min(...dueDays)).padStart(2, '0')}`, lines: fresh });
    }
    return { planned, usage };
  }

  /** Who used the bus or the hostel this month and has no charge for it, neither already issued nor in this plan. */
  private async unbilled(period: string, planned: PlannedInvoice[], usage: Awaited<ReturnType<typeof serviceUsage>>) {
    const ids = [...usage.keys()];
    if (!ids.length) return [];
    const heads = await this.db.feeHead.findMany({ where: { kind: { in: [...SERVICES] } }, select: { id: true, kind: true } });
    const kindOf = new Map(heads.map((h) => [h.id, h.kind]));
    const covered = new Set<string>();
    for (const p of planned) for (const l of p.lines) if (l.kind === 'CHARGE') covered.add(`${p.studentId}:${kindOf.get(l.feeHeadId)}`);
    const issued = await this.db.invoiceLine.findMany({
      where: { voided: false, kind: 'CHARGE', feeHeadId: { in: heads.map((h) => h.id) }, invoice: { periodKey: period, studentId: { in: ids } } },
      select: { feeHeadId: true, invoice: { select: { studentId: true } } },
    });
    for (const l of issued) covered.add(`${l.invoice.studentId}:${kindOf.get(l.feeHeadId)}`);
    const students = await this.db.student.findMany({ where: { id: { in: ids } }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    return students.flatMap((s) =>
      SERVICES
        .filter((service) => usage.get(s.id)?.[service] && !covered.has(`${s.id}:${service}`))
        .map((service) => ({ service, student: [s.person.firstName, s.person.lastName].filter(Boolean).join(' ') })),
    );
  }

  /** Creates one invoice with its lines, posts it, and uses up any advance the student holds. */
  async issue(tx: Tx, p: PlannedInvoice & { academicYearId: string; periodKey: string; runId?: string }, actor: Actor): Promise<{ id: string; total: number }> {
    await lockStudent(tx, p.studentId);
    const total = totalOf(p.lines);
    const issueDate = this.today();
    const inv = await tx.invoice.create({
      data: {
        invoiceNo: await nextNumber(tx, 'invoice', this.clock.now()), studentId: p.studentId, academicYearId: p.academicYearId,
        periodKey: p.periodKey, issueDate: new Date(issueDate), dueDate: new Date(p.dueDate), total,
        status: total === 0 ? 'PAID' : 'ISSUED', generationRunId: p.runId ?? null, createdBy: actor.userId,
        lines: { create: p.lines },
      },
    });
    const heads = await tx.feeHead.findMany({ where: { id: { in: p.lines.map((l) => l.feeHeadId) } }, select: { id: true, ledgerAccountId: true } });
    const account = new Map(heads.map((h) => [h.id, `id:${h.ledgerAccountId}`]));
    const charges = p.lines.filter((l) => l.kind !== 'CONCESSION');
    const concessions = p.lines.filter((l) => l.kind === 'CONCESSION').reduce((s, l) => s + l.amount, 0);
    const gross = charges.reduce((s, l) => s + l.amount, 0);
    await post(tx, {
      date: issueDate, memo: `Invoice ${inv.invoiceNo}`, sourceType: 'invoice', sourceId: inv.id, userId: actor.userId,
      lines: [
        { account: 'FEES_RECEIVABLE', debit: gross },
        ...charges.map((l) => ({ account: account.get(l.feeHeadId)!, credit: l.amount })),
        ...(concessions > 0 ? [{ account: 'CONCESSIONS_ALLOWED', debit: concessions }, { account: 'FEES_RECEIVABLE', credit: concessions }] : []),
      ],
    });
    const use = Math.min(total, await advanceBalance(tx, p.studentId));
    if (use > 0) {
      await tx.advanceMovement.create({ data: { studentId: p.studentId, invoiceId: inv.id, amount: -use, reason: 'APPLIED' } });
      await tx.invoice.update({ where: { id: inv.id }, data: { paid: use, status: openStatus(total, use) } });
      await post(tx, {
        date: issueDate, memo: `Advance applied to ${inv.invoiceNo}`, sourceType: 'invoice_advance', sourceId: inv.id, userId: actor.userId,
        lines: [{ account: 'STUDENT_ADVANCES', debit: use }, { account: 'FEES_RECEIVABLE', credit: use }],
      });
    }
    if (total > 0) await emit(tx, { type: 'invoice.issued', aggregateType: 'invoice', aggregateId: inv.id, payload: {} });
    return { id: inv.id, total };
  }

  private view(run: { id: string; periodKey: string; status: InvoiceRunView['status']; stats: unknown }): InvoiceRunView {
    const s = run.stats as { invoices: number; total: number; students: number; expected?: number; unbilled?: InvoiceRunView['unbilled'] };
    return { id: run.id, period: run.periodKey, status: run.status, invoices: s.invoices, total: s.total, students: s.students, ...(s.expected === undefined ? {} : { expected: s.expected }), unbilled: s.unbilled ?? [] };
  }

  async preview(input: In<typeof invoiceRunSchema>, actor: Actor): Promise<InvoiceRunView> {
    const year = await this.db.academicYear.findUnique({ where: { id: input.academicYearId } });
    if (!year) throw errors.notFound();
    if (input.period < day(year.startsOn).slice(0, 7) || input.period > day(year.endsOn).slice(0, 7)) {
      throw errors.rule('OUTSIDE_ACADEMIC_YEAR', `That month is outside ${year.name}.`);
    }
    const { planned, usage } = await this.plan(this.db, input);
    const stats = { invoices: planned.length, students: planned.length, total: planned.reduce((s, p) => s + totalOf(p.lines), 0), expected: planned.length };
    const run = await this.db.invoiceRun.create({
      data: { academicYearId: input.academicYearId, periodKey: input.period, filter: input.classId ? { classId: input.classId } : {}, stats, createdBy: actor.userId },
    });
    // Names are worked out for the reply and not stored with the run.
    return { ...this.view(run), unbilled: await this.unbilled(input.period, planned, usage) };
  }

  /** Approving only hands the run to the worker: a school's whole month of invoices is not made inside one request. */
  async approve(id: string, actor: Actor): Promise<InvoiceRunView> {
    return this.db.$transaction(async (tx) => {
      const r = await tx.invoiceRun.updateMany({ where: { id, status: 'PREVIEW' }, data: { status: 'APPROVED', updatedBy: actor.userId } });
      if (r.count === 0) throw (await tx.invoiceRun.count({ where: { id } })) ? errors.rule('INVALID_TRANSITION', 'This invoice run has already been approved.') : errors.notFound();
      const run = await tx.invoiceRun.findUniqueOrThrow({ where: { id } });
      await emit(tx, { type: 'invoice_run.approved', aggregateType: 'invoice_run', aggregateId: id, payload: {} });
      await audit(tx, actor, { action: 'invoice_run.approved', entityType: 'invoice_run', entityId: id, after: { period: run.periodKey } });
      return this.view(run);
    });
  }

  async getRun(id: string): Promise<InvoiceRunView> {
    const run = await this.db.invoiceRun.findUnique({ where: { id } });
    if (!run) throw errors.notFound();
    return this.view(run);
  }

  /** A run that stopped part-way goes back to the worker. What it already invoiced stays, and is not invoiced again. */
  async retry(id: string, actor: Actor): Promise<InvoiceRunView> {
    return this.db.$transaction(async (tx) => {
      const r = await tx.invoiceRun.updateMany({ where: { id, status: 'FAILED' }, data: { status: 'APPROVED', updatedBy: actor.userId } });
      if (r.count === 0) throw (await tx.invoiceRun.count({ where: { id } })) ? errors.rule('INVALID_TRANSITION', 'Only a run that stopped part-way can be tried again.') : errors.notFound();
      await emit(tx, { type: 'invoice_run.approved', aggregateType: 'invoice_run', aggregateId: id, payload: {} });
      await audit(tx, actor, { action: 'invoice_run.retried', entityType: 'invoice_run', entityId: id });
      return this.view(await tx.invoiceRun.findUniqueOrThrow({ where: { id } }));
    });
  }

  /** What the run has invoiced so far, counted from the invoices themselves. */
  private async progress(id: string) {
    const done = await this.db.invoice.aggregate({ where: { generationRunId: id }, _count: true, _sum: { total: true } });
    return { invoices: done._count, students: done._count, total: Number(done._sum.total ?? 0) };
  }

  /**
   * The worker's side. Works through the students a batch at a time, each batch in its own transaction, so a
   * crash or a restart loses at most one batch and picking the job up again carries on where it stopped.
   * Safe to run twice: whatever is already invoiced is left out of the plan.
   */
  async execute(id: string, o: { batch?: number } = {}): Promise<void> {
    const batch = o.batch ?? 100;
    const claimed = await this.db.invoiceRun.updateMany({ where: { id, status: { in: ['APPROVED', 'RUNNING'] } }, data: { status: 'RUNNING' } });
    if (claimed.count === 0) return;
    const run = await this.db.invoiceRun.findUniqueOrThrow({ where: { id } });
    const actor: Actor = { userId: run.updatedBy ?? run.createdBy, requestId: `invoice-run:${id}`, ip: null };
    const expected = (run.stats as { expected?: number }).expected;
    const keep = async (status: 'RUNNING' | 'DONE' | 'FAILED') =>
      this.db.invoiceRun.update({ where: { id }, data: { status, stats: { ...(await this.progress(id)), ...(expected === undefined ? {} : { expected }) } } });
    try {
      const filter = run.filter as { classId?: string };
      for (;;) {
        const issued = await this.db.$transaction(
          async (tx) => {
            // One billing run at a time: the plan is recomputed under this lock, so it sees what the last batch did.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('invoice_run'))`;
            const { planned } = await this.plan(tx, { academicYearId: run.academicYearId, period: run.periodKey, ...(filter.classId ? { classId: filter.classId } : {}) });
            const next = planned.slice(0, batch);
            for (const p of next) await this.issue(tx, { ...p, academicYearId: run.academicYearId, periodKey: run.periodKey, runId: id }, actor);
            return next.length;
          },
          { timeout: 180_000, maxWait: 30_000 },
        );
        if (issued === 0) break;
        await keep('RUNNING');
      }
      const done = await keep('DONE');
      await this.db.$transaction((tx) => audit(tx, actor, { action: 'invoice_run.completed', entityType: 'invoice_run', entityId: id, after: { period: run.periodKey, ...(done.stats as object) } }));
    } catch (e) {
      await keep('FAILED').catch(() => undefined);
      throw e;
    }
  }

  async createOneOff(input: In<typeof createInvoiceSchema>, key: string | undefined, auth: AuthContext, actor: Actor): Promise<{ id: string }> {
    return idempotent(this.db, { userId: auth.userId, key, request: input }, async (tx) => {
      const heads = [...new Set(input.lines.map((l) => l.feeHeadId))];
      if ((await tx.feeHead.count({ where: { id: { in: heads }, archivedAt: null } })) !== heads.length) throw errors.notFound();
      if (!(await tx.academicYear.count({ where: { id: input.academicYearId } }))) throw errors.notFound();
      const { id } = await this.issue(tx, {
        studentId: input.studentId, academicYearId: input.academicYearId, periodKey: 'one-off', dueDate: input.dueDate,
        lines: input.lines.map((l) => ({ ...l, kind: 'CHARGE' as const, sourceKey: `one-off:${randomUUID()}` })),
      }, actor);
      await audit(tx, actor, { action: 'invoice.created', entityType: 'invoice', entityId: id });
      return { id };
    });
  }

  async list(q: In<typeof invoiceQuerySchema>) {
    const rows = await this.db.invoice.findMany({
      where: { ...(q.studentId ? { studentId: q.studentId } : {}), ...(q.status ? { status: q.status } : {}) },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { student: { include: { person: true } } },
    });
    const items = rows.slice(0, q.limit);
    return { items: items.map(invoiceItem), nextCursor: rows.length > q.limit ? items.at(-1)!.id : null };
  }

  async get(id: string): Promise<InvoiceView> {
    const i = await this.db.invoice.findUnique({
      where: { id },
      include: { student: { include: { person: true } }, lines: { include: { feeHead: true }, orderBy: { id: 'asc' } } },
    });
    if (!i) throw errors.notFound();
    return { ...invoiceItem(i), lines: i.lines.map((l) => ({ id: l.id, head: l.feeHead.name, kind: l.kind, amount: Number(l.amount), description: l.description })) };
  }

  async requestCancel(id: string, input: In<typeof cancelInvoiceSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const i = await tx.invoice.findUnique({ where: { id }, include: { student: { include: { person: true } } } });
      if (!i) throw errors.notFound();
      if (i.status === 'CANCELLED') throw errors.rule('INVALID_TRANSITION', 'This invoice is already cancelled.');
      await this.approvals.submit(tx, {
        process: 'INVOICE_CANCEL', entityType: 'invoice', entityId: id, amount: Number(i.total),
        payload: { release: input.releasePayments },
        summary: `Cancel ${i.invoiceNo} for ${i.student.person.firstName}: ${input.reason}${input.releasePayments ? ' (money already applied will be held as advance)' : ''}`, actor,
      });
      return { id };
    });
  }

  private async cancelNow(tx: Tx, id: string, release: boolean, actor: Actor): Promise<void> {
    const found = await tx.invoice.findUniqueOrThrow({ where: { id }, select: { studentId: true } });
    await lockStudent(tx, found.studentId);
    const i = await tx.invoice.findUniqueOrThrow({ where: { id } });
    if (i.status === 'CANCELLED') throw errors.rule('INVALID_TRANSITION', 'This invoice is already cancelled.');
    if (i.paid > 0n) {
      if (!release) throw errors.rule('INVOICE_HAS_PAYMENTS', 'Money has been applied to this invoice. Ask again and choose to hold that money as advance balance.');
      await this.releaseMoney(tx, i, actor);
    }
    await tx.invoiceLine.updateMany({ where: { invoiceId: id }, data: { voided: true } });
    await tx.invoice.update({ where: { id }, data: { status: 'CANCELLED', paid: 0, updatedBy: actor.userId } });
    await reverseSource(tx, { type: 'invoice', id }, { date: this.today(), memo: `Cancellation of ${i.invoiceNo}`, userId: actor.userId });
  }

  /** Moves everything applied to an invoice back to the student's advance balance (WF-05, A5). */
  private async releaseMoney(tx: Tx, i: { id: string; studentId: string; invoiceNo: string }, actor: Actor): Promise<void> {
    const date = this.today();
    const applied = await tx.advanceMovement.aggregate({ where: { invoiceId: i.id }, _sum: { amount: true } });
    const fromAdvance = -Number(applied._sum.amount ?? 0n);
    if (fromAdvance > 0) {
      await tx.advanceMovement.create({ data: { studentId: i.studentId, invoiceId: i.id, amount: fromAdvance, reason: 'UNWOUND' } });
      await reverseSource(tx, { type: 'invoice_advance', id: i.id }, { date, memo: `Advance released from ${i.invoiceNo}`, userId: actor.userId });
    }
    for (const a of await tx.paymentAllocation.findMany({ where: { invoiceId: i.id } })) {
      await tx.paymentAllocation.delete({ where: { id: a.id } });
      // From now on this part of the payment is an overpayment, so reversing the payment later unwinds it too.
      await tx.advanceMovement.create({ data: { studentId: i.studentId, paymentId: a.paymentId, amount: a.amount, reason: 'OVERPAYMENT' } });
      await post(tx, {
        date, memo: `Payment released from ${i.invoiceNo}`, sourceType: 'payment', sourceId: a.paymentId, userId: actor.userId,
        lines: [{ account: 'FEES_RECEIVABLE', debit: a.amount }, { account: 'STUDENT_ADVANCES', credit: a.amount }],
      });
    }
  }

  async createLateFeeRule(input: In<typeof lateFeeRuleSchema>, actor: Actor) {
    if (!(await this.db.feeHead.count({ where: { id: input.feeHeadId } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const r = await tx.lateFeeRule.create({ data: { ...input, cap: input.cap ?? null, createdBy: actor.userId }, select: { id: true } });
      await audit(tx, actor, { action: 'late_fee_rule.created', entityType: 'late_fee_rule', entityId: r.id, after: input });
      return r;
    });
  }

  async lateFeeRules(): Promise<LateFeeRuleView[]> {
    const rows = await this.db.lateFeeRule.findMany({ where: { archivedAt: null }, orderBy: { id: 'asc' }, include: { feeHead: true } });
    return rows.map((r) => ({ id: r.id, name: r.name, head: r.feeHead.name, graceDays: r.graceDays, kind: r.kind, value: Number(r.value), cap: r.cap === null ? null : Number(r.cap) }));
  }

  async archiveLateFeeRule(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.lateFeeRule.updateMany({ where: { id, archivedAt: null }, data: { archivedAt: this.clock.now(), updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'late_fee_rule.archived', entityType: 'late_fee_rule', entityId: id });
      return { id };
    });
  }

  async runLateFees(asOf: string, actor: Actor): Promise<{ invoices: number }> {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('invoice_run'))`;
        const rules = await tx.lateFeeRule.findMany({ where: { archivedAt: null }, orderBy: { id: 'asc' } });
        let made = 0;
        for (const rule of rules) {
          const cutoff = new Date(Date.parse(asOf) - rule.graceDays * 86_400_000);
          const overdue = await tx.invoice.findMany({
            where: {
              status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
              dueDate: { lt: cutoff },
              lines: { some: { feeHeadId: rule.feeHeadId, kind: 'CHARGE', voided: false } },
            },
            orderBy: { id: 'asc' },
          });
          for (const inv of overdue) {
            const base = `late:${inv.id}:${rule.id}`;
            let sourceKey = base;
            let amount: number;
            if (rule.kind === 'PER_DAY') {
              // Charged incrementally: what is due by `asOf` in total, less what earlier runs already charged.
              const daysLate = Math.floor((cutoff.getTime() - inv.dueDate.getTime()) / 86_400_000);
              let due = daysLate * Number(rule.value);
              if (rule.cap !== null) due = Math.min(due, Number(rule.cap));
              const before = await tx.invoiceLine.aggregate({ where: { voided: false, sourceKey: { startsWith: `${base}:` } }, _sum: { amount: true } });
              amount = due - Number(before._sum.amount ?? 0n);
              sourceKey = `${base}:${asOf}`;
            } else {
              if (await tx.invoiceLine.count({ where: { sourceKey, voided: false } })) continue;
              const outstanding = Number(inv.total - inv.paid);
              amount = rule.kind === 'FLAT' ? Number(rule.value) : Math.round((outstanding * Number(rule.value)) / 100);
              if (rule.cap !== null) amount = Math.min(amount, Number(rule.cap));
            }
            if (amount <= 0) continue;
            await this.issue(tx, {
              studentId: inv.studentId, academicYearId: inv.academicYearId, periodKey: 'late-fee', dueDate: asOf,
              lines: [{ feeHeadId: rule.feeHeadId, kind: 'LATE_FEE', amount, description: `${rule.name} on ${inv.invoiceNo}`, sourceKey }],
            }, actor);
            made++;
          }
        }
        await audit(tx, actor, { action: 'late_fees.run', entityType: 'late_fee_run', entityId: randomUUID(), after: { asOf, invoices: made } });
        return { invoices: made };
      },
      { timeout: 180_000, maxWait: 30_000 },
    );
  }
}

@Controller()
export class InvoicesController {
  constructor(private readonly invoices: Invoices) {}

  @RequirePermission('invoices.manage')
  @Post('invoice-runs')
  preview(@Body(new Valid(invoiceRunSchema)) b: In<typeof invoiceRunSchema>, @CurrentActor() actor: Actor) {
    return this.invoices.preview(b, actor);
  }

  @RequirePermission('invoices.manage')
  @Post('invoice-runs/:id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.invoices.approve(id, actor);
  }

  @RequirePermission('invoices.manage')
  @Get('invoice-runs/:id')
  run(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.getRun(id);
  }

  @RequirePermission('invoices.manage')
  @Post('invoice-runs/:id/retry')
  @HttpCode(200)
  retry(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.invoices.retry(id, actor);
  }

  @RequirePermission('invoices.read')
  @Get('invoices')
  list(@Query(new Valid(invoiceQuerySchema)) q: In<typeof invoiceQuerySchema>) {
    return this.invoices.list(q);
  }

  @RequirePermission('invoices.manage')
  @Post('invoices')
  create(@Body(new Valid(createInvoiceSchema)) b: In<typeof createInvoiceSchema>, @Headers('idempotency-key') key: string | undefined, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.invoices.createOneOff(b, key, ctx, actor);
  }

  @RequirePermission('invoices.read')
  @Get('invoices/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(id);
  }

  @RequirePermission('invoices.manage')
  @Post('invoices/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(cancelInvoiceSchema)) b: In<typeof cancelInvoiceSchema>, @CurrentActor() actor: Actor) {
    return this.invoices.requestCancel(id, b, actor);
  }

  @RequirePermission('fees.manage')
  @Post('late-fee-rules')
  createRule(@Body(new Valid(lateFeeRuleSchema)) b: In<typeof lateFeeRuleSchema>, @CurrentActor() actor: Actor) {
    return this.invoices.createLateFeeRule(b, actor);
  }

  @RequirePermission('fees.read')
  @Get('late-fee-rules')
  async rules() {
    return { items: await this.invoices.lateFeeRules(), nextCursor: null };
  }

  @RequirePermission('fees.manage')
  @Post('late-fee-rules/:id/archive')
  @HttpCode(200)
  archiveRule(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.invoices.archiveLateFeeRule(id, actor);
  }

  @RequirePermission('invoices.manage')
  @Post('late-fee-runs')
  @HttpCode(200)
  lateFees(@Body(new Valid(z.object({ asOf: z.iso.date() }))) b: { asOf: string }, @CurrentActor() actor: Actor) {
    return this.invoices.runLateFees(b.asOf, actor);
  }
}
