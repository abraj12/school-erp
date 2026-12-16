import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, type OnModuleInit } from '@nestjs/common';
import {
  cashClosingSchema, clearPaymentSchema, counterPaymentSchema, paymentQuerySchema, reasonSchema,
  type CashClosingView, type FeeStatementView, type PaymentListItem, type ReceiptView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma, type PaymentMethod } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { nextNumber } from '../platform/application/numbering.js';
import { emit } from '../platform/events/outbox.js';
import { Approvals } from './approvals.js';
import { idempotent } from './idempotency.js';
import { advanceBalance, invoiceItem, lockStudent, openStatus } from './invoices.js';
import { post, reverseSource } from './ledger.js';

type In<S extends z.ZodType> = z.output<S>;

/** The asset account money lands in, by how it was received. */
const DEBIT_ACCOUNT: Record<PaymentMethod, string> = {
  CASH: 'CASH',
  CHEQUE: 'BANK',
  DD: 'BANK',
  BANK_TRANSFER: 'BANK',
  UPI_COUNTER: 'BANK',
  POS: 'BANK',
  ONLINE: 'GATEWAY_CLEARING',
};
const NEEDS_CLEARING: ReadonlySet<PaymentMethod> = new Set(['CHEQUE', 'DD']);

/** What staff see as a payment: not abandoned checkouts, unless the gateway reported something odd about one. */
const VISIBLE: Prisma.PaymentWhereInput = {
  status: { notIn: ['INITIATED', 'EXPIRED'] },
  NOT: { method: 'ONLINE', status: 'PENDING', issue: null },
};

type Row = Prisma.PaymentGetPayload<{ include: { student: { include: { person: true } } } }>;
const paymentItem = (p: Row): PaymentListItem => ({
  id: p.id, receiptNo: p.receiptNo, studentId: p.studentId,
  student: [p.student.person.firstName, p.student.person.lastName].filter(Boolean).join(' '),
  method: p.method, amount: Number(p.amount), status: p.status,
  receivedOn: p.receivedOn ? day(p.receivedOn) : null, instrumentRef: p.instrumentRef, issue: p.issue,
});

@Injectable()
export class Payments implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  onModuleInit() {
    this.approvals.register('PAYMENT_REVERSAL', {
      approve: async (tx, c) => {
        const found = await tx.payment.findUniqueOrThrow({ where: { id: c.entityId }, select: { studentId: true } });
        await lockStudent(tx, found.studentId);
        const p = await tx.payment.findUniqueOrThrow({ where: { id: c.entityId } });
        if (p.status !== 'CAPTURED') throw errors.rule('INVALID_TRANSITION', `A payment that is ${p.status} cannot be reversed.`);
        await this.unwind(tx, p, 'Reversal', c.actor);
        await tx.payment.update({ where: { id: p.id }, data: { status: 'REVERSED', updatedBy: c.actor.userId } });
      },
      reject: async () => undefined,
    });
  }

  /**
   * Turns money received into a CAPTURED payment: receipt number, allocation to invoices (the chosen
   * ones, or all open ones, oldest due date first), any excess to the student's advance, and the journal
   * entry. The caller's transaction must already hold the student lock.
   */
  async capture(tx: Tx, paymentId: string, date: string, actor: Actor): Promise<void> {
    const p = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const open = await tx.invoice.findMany({
      where: {
        studentId: p.studentId,
        status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
        ...(p.intendedInvoiceIds.length ? { id: { in: p.intendedInvoiceIds } } : {}),
      },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    });
    let left = Number(p.amount);
    let allocated = 0;
    for (const inv of open) {
      if (left === 0) break;
      const take = Math.min(left, Number(inv.total - inv.paid));
      if (take <= 0) continue;
      await tx.paymentAllocation.create({ data: { paymentId, invoiceId: inv.id, amount: take } });
      const paid = Number(inv.paid) + take;
      await tx.invoice.update({ where: { id: inv.id }, data: { paid, status: openStatus(Number(inv.total), paid) } });
      left -= take;
      allocated += take;
    }
    if (left > 0) {
      await tx.advanceMovement.create({ data: { studentId: p.studentId, paymentId, amount: left, reason: 'OVERPAYMENT' } });
    }
    const receiptNo = p.receiptNo ?? (await nextNumber(tx, 'receipt', this.clock.now()));
    await tx.payment.update({
      where: { id: paymentId },
      data: { status: 'CAPTURED', receiptNo, receivedOn: p.receivedOn ?? new Date(date), updatedBy: actor.userId },
    });
    await post(tx, {
      date, memo: `Receipt ${receiptNo}`, sourceType: 'payment', sourceId: paymentId, userId: actor.userId,
      lines: [
        { account: DEBIT_ACCOUNT[p.method], debit: Number(p.amount) },
        { account: 'FEES_RECEIVABLE', credit: allocated },
        { account: 'STUDENT_ADVANCES', credit: left },
      ],
    });
    await emit(tx, { type: 'payment.captured', aggregateType: 'payment', aggregateId: paymentId, payload: {} });
    await audit(tx, actor, { action: 'payment.captured', entityType: 'payment', entityId: paymentId, after: { method: p.method, receiptNo } });
  }

  /** Takes a captured payment back out of the invoices, the advance balance and the books. */
  private async unwind(tx: Tx, p: { id: string; studentId: string; receiptNo: string | null }, what: string, actor: Actor): Promise<void> {
    if (await tx.refund.count({ where: { paymentId: p.id, status: { notIn: ['REJECTED', 'FAILED'] } } })) {
      throw errors.conflict('PAYMENT_HAS_REFUND', 'A refund has been raised against this payment. Deal with that first.');
    }
    const over = await tx.advanceMovement.aggregate({ where: { paymentId: p.id, reason: 'OVERPAYMENT' }, _sum: { amount: true } });
    const excess = Number(over._sum.amount ?? 0);
    if (excess > 0) {
      if ((await advanceBalance(tx, p.studentId)) < excess) {
        throw errors.conflict('ADVANCE_ALREADY_USED', 'Part of this payment was held as an advance and has since been used against an invoice. The Accountant needs to adjust that first.');
      }
      await tx.advanceMovement.create({ data: { studentId: p.studentId, paymentId: p.id, amount: -excess, reason: 'UNWOUND' } });
    }
    for (const a of await tx.paymentAllocation.findMany({ where: { paymentId: p.id }, include: { invoice: true } })) {
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: a.invoiceId } });
      const paid = Number(inv.paid - a.amount);
      await tx.invoice.update({ where: { id: a.invoiceId }, data: { paid, status: openStatus(Number(inv.total), paid) } });
    }
    await reverseSource(tx, { type: 'payment', id: p.id }, { date: this.today(), memo: `${what} of receipt ${p.receiptNo}`, userId: actor.userId });
  }

  async collect(input: In<typeof counterPaymentSchema>, key: string | undefined, auth: AuthContext, actor: Actor): Promise<{ id: string; receiptNo: string | null; status: string }> {
    if (input.receivedOn > this.today()) throw errors.rule('FUTURE_DATE', 'Money cannot be recorded as received on a future date.');
    return idempotent(this.db, { userId: auth.userId, key, request: input }, async (tx) => {
      await lockStudent(tx, input.studentId);
      if (input.invoiceIds.length) {
        const owned = await tx.invoice.count({ where: { id: { in: input.invoiceIds }, studentId: input.studentId } });
        if (owned !== new Set(input.invoiceIds).size) throw errors.notFound();
      }
      const pending = NEEDS_CLEARING.has(input.method);
      const p = await tx.payment.create({
        data: {
          studentId: input.studentId, method: input.method, amount: input.amount, intendedInvoiceIds: input.invoiceIds,
          instrumentRef: input.instrumentRef ?? null, receivedOn: new Date(input.receivedOn), collectedBy: auth.userId, createdBy: auth.userId,
          status: pending ? 'PENDING' : 'INITIATED',
          // C-39: a cheque's receipt says "subject to realisation", so it is numbered now and keeps the number if it bounces.
          receiptNo: pending ? await nextNumber(tx, 'receipt', this.clock.now()) : null,
        },
      });
      if (pending) await audit(tx, actor, { action: 'payment.pending', entityType: 'payment', entityId: p.id, after: { method: input.method } });
      else await this.capture(tx, p.id, input.receivedOn, actor);
      const done = await tx.payment.findUniqueOrThrow({ where: { id: p.id } });
      return { id: done.id, receiptNo: done.receiptNo, status: done.status };
    });
  }

  async clear(id: string, clearedOn: string, actor: Actor) {
    if (clearedOn > this.today()) throw errors.rule('FUTURE_DATE', 'A cheque cannot clear on a future date.');
    return this.db.$transaction(async (tx) => {
      const found = await tx.payment.findUnique({ where: { id }, select: { studentId: true } });
      if (!found) throw errors.notFound();
      await lockStudent(tx, found.studentId);
      const p = await tx.payment.findUniqueOrThrow({ where: { id } });
      if (p.status !== 'PENDING' || !NEEDS_CLEARING.has(p.method)) throw errors.rule('INVALID_TRANSITION', `A payment that is ${p.status} cannot be marked as cleared.`);
      await this.capture(tx, id, clearedOn, actor);
      return { id, status: 'CAPTURED' as const };
    });
  }

  async bounce(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const found = await tx.payment.findUnique({ where: { id }, select: { studentId: true } });
      if (!found) throw errors.notFound();
      await lockStudent(tx, found.studentId);
      const p = await tx.payment.findUniqueOrThrow({ where: { id } });
      if (!NEEDS_CLEARING.has(p.method) || (p.status !== 'PENDING' && p.status !== 'CAPTURED')) {
        throw errors.rule('INVALID_TRANSITION', 'Only a cheque or draft that is pending or cleared can bounce.');
      }
      if (p.status === 'CAPTURED') await this.unwind(tx, p, 'Bounce', actor);
      await tx.payment.update({ where: { id }, data: { status: 'BOUNCED', updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'payment.bounced', entityType: 'payment', entityId: id, reason });
      return { id, status: 'BOUNCED' as const, receiptNo: p.receiptNo };
    });
  }

  async requestReversal(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const p = await tx.payment.findUnique({ where: { id } });
      if (!p) throw errors.notFound();
      if (p.status !== 'CAPTURED') throw errors.rule('INVALID_TRANSITION', `A payment that is ${p.status} cannot be reversed.`);
      if (p.method === 'ONLINE') throw errors.rule('ONLINE_PAYMENT', 'This money was received online, so it cannot be reversed as a wrong entry. If it has to go back to the family, raise a refund.');
      await this.approvals.submit(tx, {
        process: 'PAYMENT_REVERSAL', entityType: 'payment', entityId: id, amount: Number(p.amount),
        summary: `Reverse receipt ${p.receiptNo}: ${reason}`, actor,
      });
      return { id };
    });
  }

  async list(q: In<typeof paymentQuerySchema>) {
    const rows = await this.db.payment.findMany({
      where: { ...VISIBLE, ...(q.studentId ? { studentId: q.studentId } : {}) },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { student: { include: { person: true } } },
    });
    const items = rows.slice(0, q.limit);
    return { items: items.map(paymentItem), nextCursor: rows.length > q.limit ? items.at(-1)!.id : null };
  }

  async receipt(id: string): Promise<ReceiptView> {
    const p = await this.db.payment.findUnique({
      where: { id },
      include: { student: { include: { person: true } }, allocations: { include: { invoice: true }, orderBy: { id: 'asc' } }, advances: { where: { reason: 'OVERPAYMENT' } } },
    });
    if (!p) throw errors.notFound();
    const school = await this.db.schoolProfile.findFirst({ select: { name: true, legalName: true } });
    return {
      ...paymentItem(p), school, admissionNo: p.student.admissionNo,
      allocations: p.allocations.map((a) => ({ invoiceNo: a.invoice.invoiceNo, amount: Number(a.amount) })),
      advance: p.advances.reduce((s, a) => s + Number(a.amount), 0),
    };
  }

  async statement(studentId: string): Promise<FeeStatementView> {
    if (!(await this.db.student.count({ where: { id: studentId } }))) throw errors.notFound();
    const include = { student: { include: { person: true } } };
    const invoices = await this.db.invoice.findMany({ where: { studentId }, orderBy: [{ dueDate: 'desc' }, { id: 'desc' }], include });
    const payments = await this.db.payment.findMany({ where: { ...VISIBLE, studentId }, orderBy: { id: 'desc' }, include });
    return {
      invoices: invoices.map(invoiceItem),
      payments: payments.map(paymentItem),
      advance: await advanceBalance(this.db, studentId),
      outstanding: invoices.filter((i) => i.status !== 'CANCELLED').reduce((s, i) => s + Number(i.total - i.paid), 0),
    };
  }

  async closeCash(input: In<typeof cashClosingSchema>, auth: AuthContext, actor: Actor): Promise<CashClosingView> {
    if (input.date > this.today()) throw errors.rule('FUTURE_DATE', 'A day cannot be closed before it happens.');
    const sum = await this.db.payment.aggregate({
      where: { method: 'CASH', status: 'CAPTURED', collectedBy: auth.userId, receivedOn: new Date(input.date) },
      _sum: { amount: true },
    });
    try {
      return await this.db.$transaction(async (tx) => {
        const c = await tx.cashClosing.create({
          data: { cashierId: auth.userId, date: new Date(input.date), expected: sum._sum.amount ?? 0n, counted: input.counted, note: input.note ?? null, createdBy: auth.userId },
        });
        await audit(tx, actor, { action: 'cash_closing.submitted', entityType: 'cash_closing', entityId: c.id });
        return { id: c.id, cashier: '', date: input.date, expected: Number(c.expected), counted: input.counted, status: c.status, note: c.note };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw errors.conflict('ALREADY_CLOSED', 'You have already closed this day.');
      throw e;
    }
  }

  async closings(): Promise<CashClosingView[]> {
    const rows = await this.db.cashClosing.findMany({ orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 200 });
    const users = await this.db.user.findMany({ where: { id: { in: rows.map((r) => r.cashierId) } }, select: { id: true, person: { select: { firstName: true, lastName: true } } } });
    const names = new Map(users.map((u) => [u.id, [u.person.firstName, u.person.lastName].filter(Boolean).join(' ')]));
    return rows.map((c) => ({ id: c.id, cashier: names.get(c.cashierId) ?? '', date: day(c.date), expected: Number(c.expected), counted: Number(c.counted), status: c.status, note: c.note }));
  }

  async verifyClosing(id: string, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const c = await tx.cashClosing.findUnique({ where: { id } });
      if (!c) throw errors.notFound();
      if (c.cashierId === auth.userId) throw errors.rule('SAME_PERSON', 'A cash closing has to be verified by someone other than the cashier.');
      const r = await tx.cashClosing.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'VERIFIED', verifiedBy: auth.userId, updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This closing has already been verified.');
      await audit(tx, actor, { action: 'cash_closing.verified', entityType: 'cash_closing', entityId: id });
      return { id, status: 'VERIFIED' as const };
    });
  }
}

@Controller()
export class PaymentsController {
  constructor(private readonly payments: Payments) {}

  @RequirePermission('payments.collect')
  @Post('payments/counter')
  collect(@Body(new Valid(counterPaymentSchema)) b: In<typeof counterPaymentSchema>, @Headers('idempotency-key') key: string | undefined, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.payments.collect(b, key, ctx, actor);
  }

  @RequirePermission('payments.read')
  @Get('payments')
  list(@Query(new Valid(paymentQuerySchema)) q: In<typeof paymentQuerySchema>) {
    return this.payments.list(q);
  }

  @RequirePermission('payments.read')
  @Get('payments/:id/receipt')
  receipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.receipt(id);
  }

  @RequirePermission('payments.collect')
  @Post('payments/:id/clear')
  @HttpCode(200)
  clear(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(clearPaymentSchema)) b: In<typeof clearPaymentSchema>, @CurrentActor() actor: Actor) {
    return this.payments.clear(id, b.clearedOn, actor);
  }

  @RequirePermission('payments.collect')
  @Post('payments/:id/bounce')
  @HttpCode(200)
  bounce(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(reasonSchema)) b: In<typeof reasonSchema>, @CurrentActor() actor: Actor) {
    return this.payments.bounce(id, b.reason, actor);
  }

  @RequirePermission('payments.collect')
  @Post('payments/:id/reverse')
  @HttpCode(200)
  reverse(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(reasonSchema)) b: In<typeof reasonSchema>, @CurrentActor() actor: Actor) {
    return this.payments.requestReversal(id, b.reason, actor);
  }

  @RequirePermission('invoices.read')
  @Get('students/:id/fee-statement')
  statement(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.statement(id);
  }

  @RequirePermission('payments.collect')
  @Post('cash-closings')
  close(@Body(new Valid(cashClosingSchema)) b: In<typeof cashClosingSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.payments.closeCash(b, ctx, actor);
  }

  @RequirePermission('payments.read')
  @Get('cash-closings')
  async closings() {
    return { items: await this.payments.closings(), nextCursor: null };
  }

  @RequirePermission('cash_closings.verify')
  @Post('cash-closings/:id/verify')
  @HttpCode(200)
  verify(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.payments.verifyClosing(id, ctx, actor);
  }
}
