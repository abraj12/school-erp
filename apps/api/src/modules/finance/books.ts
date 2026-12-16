import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import {
  asOfQuerySchema, periodQuerySchema, budgetSchema, completeRefundSchema, createExpenseCategorySchema, createLedgerAccountSchema,
  createRefundSchema, expenseSchema, financialYearQuerySchema, payExpenseSchema, periodLockSchema, voucherSchema,
  type BudgetRow, type ExpenseView, type JournalEntryView, type LedgerAccountView, type RefundView, type TrialBalance,
} from '@erp/contracts';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { Approvals } from './approvals.js';
import { idempotent } from './idempotency.js';
import { advanceBalance, lockStudent } from './invoices.js';
import { financialYearOf, post } from './ledger.js';
import { balanceSheet, incomeExpenditure, monthEndChecks } from './month-end.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

@Injectable()
export class Books implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  onModuleInit() {
    this.approvals.register('REFUND', {
      approve: async (tx, c) => void (await tx.refund.update({ where: { id: c.entityId }, data: { status: 'APPROVED', approvedBy: c.actor.userId, updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.refund.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
    const expense = {
      approve: async (tx: Tx, c: { entityId: string; actor: Actor }) => {
        const e = await tx.expense.update({ where: { id: c.entityId }, data: { status: 'APPROVED', updatedBy: c.actor.userId }, include: { category: true } });
        await post(tx, {
          date: this.today(), memo: `Expense ${e.expenseNo}`, sourceType: 'expense', sourceId: e.id, userId: c.actor.userId,
          lines: [{ account: `id:${e.category.ledgerAccountId}`, debit: e.amount }, { account: 'ACCOUNTS_PAYABLE', credit: e.amount }],
        });
      },
      reject: async (tx: Tx, c: { entityId: string; actor: Actor }) => void (await tx.expense.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    };
    this.approvals.register('EXPENSE', expense);
    this.approvals.register('EXPENSE_OVER_BUDGET', expense);
    this.approvals.register('JOURNAL_VOUCHER', {
      approve: async (tx, c) => {
        const v = c.payload as unknown as In<typeof voucherSchema>;
        await post(tx, {
          date: v.date, memo: v.memo, sourceType: 'voucher', sourceId: c.entityId, userId: c.actor.userId,
          lines: v.lines.map((l) => ({ account: `id:${l.accountId}`, debit: l.debit, credit: l.credit })),
        });
      },
      reject: async () => undefined,
    });
  }

  // ---- refunds

  async requestRefund(input: In<typeof createRefundSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const found = await tx.payment.findUnique({ where: { id: input.paymentId }, select: { studentId: true } });
      if (!found) throw errors.notFound();
      await lockStudent(tx, found.studentId);
      const p = await tx.payment.findUniqueOrThrow({ where: { id: input.paymentId } });
      if (p.status !== 'CAPTURED') throw errors.rule('INVALID_TRANSITION', 'Only money that has been received can be refunded.');
      // C-38
      const already = await tx.refund.aggregate({ where: { paymentId: p.id, status: { notIn: ['REJECTED', 'FAILED'] } }, _sum: { amount: true } });
      if (Number(already._sum.amount ?? 0n) + input.amount > Number(p.amount)) throw errors.rule('REFUND_EXCEEDS_PAYMENT', 'Refunds against this receipt cannot add up to more than was received.');
      const r = await tx.refund.create({ data: { paymentId: p.id, amount: input.amount, reason: input.reason, createdBy: actor.userId }, select: { id: true } });
      await this.approvals.submit(tx, { process: 'REFUND', entityType: 'refund', entityId: r.id, amount: input.amount, summary: `Refund against receipt ${p.receiptNo}: ${input.reason}`, actor });
      return r;
    });
  }

  async refunds(): Promise<RefundView[]> {
    const rows = await this.db.refund.findMany({ orderBy: { id: 'desc' }, take: 300, include: { payment: { include: { student: { include: { person: true } } } } } });
    return rows.map((r) => ({
      id: r.id, receiptNo: r.payment.receiptNo, student: [r.payment.student.person.firstName, r.payment.student.person.lastName].filter(Boolean).join(' '),
      amount: Number(r.amount), reason: r.reason, status: r.status,
    }));
  }

  /** Records that the Accountant has paid an approved refund. The system does not move the money itself. */
  async completeRefund(id: string, input: In<typeof completeRefundSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const found = await tx.refund.findUnique({ where: { id }, include: { payment: { select: { studentId: true } } } });
      if (!found) throw errors.notFound();
      const studentId = found.payment.studentId;
      await lockStudent(tx, studentId);
      const r = await tx.refund.findUniqueOrThrow({ where: { id } });
      if (r.status !== 'APPROVED') throw errors.rule('INVALID_TRANSITION', `A refund that is ${r.status} cannot be recorded as paid.`);
      if ((await advanceBalance(tx, studentId)) < Number(r.amount)) {
        throw errors.rule('INSUFFICIENT_ADVANCE', 'This student no longer holds enough advance balance for this refund. It may have been used against a later invoice.');
      }
      await tx.refund.update({ where: { id }, data: { status: 'COMPLETED', reference: input.reference, updatedBy: actor.userId } });
      await tx.advanceMovement.create({ data: { studentId, paymentId: r.paymentId, amount: -r.amount, reason: 'REFUNDED' } });
      await post(tx, {
        date: this.today(), memo: `Refund paid, ${input.reference}`, sourceType: 'refund', sourceId: id, userId: actor.userId,
        lines: [{ account: 'STUDENT_ADVANCES', debit: r.amount }, { account: input.paidFrom, credit: r.amount }],
      });
      await audit(tx, actor, { action: 'refund.completed', entityType: 'refund', entityId: id });
      return { id, status: 'COMPLETED' as const };
    });
  }

  // ---- expenses

  async categories() {
    return this.db.expenseCategory.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
  }

  async createCategory(name: string, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const account = await tx.ledgerAccount.create({ data: { code: `EXPENSE_${randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase()}`, name, type: 'EXPENSE', createdBy: actor.userId } });
        const c = await tx.expenseCategory.create({ data: { name, ledgerAccountId: account.id, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'expense_category.created', entityType: 'expense_category', entityId: c.id, after: { name } });
        return c;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('NAME_TAKEN', 'That category already exists.');
      throw e;
    }
  }

  async expenses(auth: AuthContext): Promise<ExpenseView[]> {
    const rows = await this.db.expense.findMany({
      where: auth.permissions.has('expenses.manage') ? {} : { createdBy: auth.userId },
      orderBy: { id: 'desc' },
      take: 300,
      include: { category: true },
    });
    return rows.map((e) => ({ id: e.id, expenseNo: e.expenseNo, category: e.category.name, payee: e.payee, amount: Number(e.amount), incurredOn: day(e.incurredOn), description: e.description, status: e.status, mine: e.createdBy === auth.userId }));
  }

  async createExpense(input: In<typeof expenseSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.expenseCategory.count({ where: { id: input.categoryId, archivedAt: null } }))) throw errors.notFound();
      const possibleDuplicate = (await tx.expense.count({
        where: { payee: { equals: input.payee, mode: 'insensitive' }, amount: input.amount, incurredOn: new Date(input.incurredOn), status: { notIn: ['REJECTED', 'CANCELLED'] } },
      })) > 0;
      const [seq] = await tx.$queryRaw<{ value: bigint }[]>`
        INSERT INTO number_sequences (key, prefix_pattern, reset_policy, period_key, next_value)
        VALUES ('expense', 'EXP-{00000}', 'NEVER', '', 2)
        ON CONFLICT (key) DO UPDATE SET next_value = number_sequences.next_value + 1, updated_at = now()
        RETURNING next_value - 1 AS value`;
      const e = await tx.expense.create({
        data: { ...input, incurredOn: new Date(input.incurredOn), expenseNo: `EXP-${seq!.value.toString().padStart(5, '0')}`, createdBy: actor.userId },
        select: { id: true },
      });
      return { id: e.id, possibleDuplicate };
    });
  }

  private async spent(tx: Db | Tx, categoryId: string, fy: string): Promise<number> {
    const start = Number(fy.slice(0, 4));
    const r = await tx.expense.aggregate({
      where: { categoryId, status: { in: ['APPROVED', 'PAID'] }, incurredOn: { gte: new Date(`${start}-04-01`), lte: new Date(`${start + 1}-03-31`) } },
      _sum: { amount: true },
    });
    return Number(r._sum.amount ?? 0n);
  }

  async submitExpense(id: string, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const e = await tx.expense.findFirst({ where: { id, createdBy: auth.userId } });
      if (!e) throw errors.notFound();
      const r = await tx.expense.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SUBMITTED', updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'Only a draft claim can be sent for approval.');
      const fy = financialYearOf(day(e.incurredOn));
      const budget = await tx.budget.findUnique({ where: { financialYear_categoryId: { financialYear: fy, categoryId: e.categoryId } } });
      const over = budget !== null && (await this.spent(tx, e.categoryId, fy)) + Number(e.amount) > Number(budget.amount);
      await this.approvals.submit(tx, {
        process: over ? 'EXPENSE_OVER_BUDGET' : 'EXPENSE', entityType: 'expense', entityId: id, amount: Number(e.amount),
        summary: `${e.expenseNo} ${e.payee}: ${e.description}${over ? ' (over budget)' : ''}`, actor,
      });
      return { id, status: 'SUBMITTED' as const };
    });
  }

  async payExpense(id: string, input: In<typeof payExpenseSchema>, actor: Actor) {
    if (input.paidOn > this.today()) throw errors.rule('FUTURE_DATE', 'A payment cannot be recorded on a future date.');
    return this.db.$transaction(async (tx) => {
      const r = await tx.expense.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'PAID', paymentRef: input.reference, updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.expense.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only an approved expense can be recorded as paid.');
      }
      const e = await tx.expense.findUniqueOrThrow({ where: { id } });
      await post(tx, {
        date: input.paidOn, memo: `Expense ${e.expenseNo} paid, ${input.reference}`, sourceType: 'expense_payment', sourceId: id, userId: actor.userId,
        lines: [{ account: 'ACCOUNTS_PAYABLE', debit: e.amount }, { account: input.paidFrom, credit: e.amount }],
      });
      await audit(tx, actor, { action: 'expense.paid', entityType: 'expense', entityId: id });
      return { id, status: 'PAID' as const };
    });
  }

  async setBudget(input: In<typeof budgetSchema>, actor: Actor) {
    if (!(await this.db.expenseCategory.count({ where: { id: input.categoryId } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const b = await tx.budget.upsert({
        where: { financialYear_categoryId: { financialYear: input.financialYear, categoryId: input.categoryId } },
        create: { ...input, createdBy: actor.userId },
        update: { amount: input.amount, updatedBy: actor.userId },
        select: { id: true },
      });
      await audit(tx, actor, { action: 'budget.set', entityType: 'budget', entityId: b.id, after: input });
      return b;
    });
  }

  async utilisation(fy: string): Promise<BudgetRow[]> {
    const budgets = await this.db.budget.findMany({ where: { financialYear: fy }, include: { category: true }, orderBy: { category: { name: 'asc' } } });
    const out: BudgetRow[] = [];
    for (const b of budgets) out.push({ category: b.category.name, budget: Number(b.amount), spent: await this.spent(this.db, b.categoryId, fy) });
    return out;
  }

  // ---- ledger

  async accounts(): Promise<LedgerAccountView[]> {
    return this.db.ledgerAccount.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' }, select: { id: true, code: true, name: true, type: true } });
  }

  async createAccount(input: In<typeof createLedgerAccountSchema>, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const a = await tx.ledgerAccount.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'ledger_account.created', entityType: 'ledger_account', entityId: a.id, after: input });
        return a;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('CODE_TAKEN', 'That account code is already in use.');
      throw e;
    }
  }

  async requestVoucher(input: In<typeof voucherSchema>, key: string | undefined, auth: AuthContext, actor: Actor) {
    return idempotent(this.db, { userId: auth.userId, key, request: input }, async (tx) => {
      const ids = [...new Set(input.lines.map((l) => l.accountId))];
      if ((await tx.ledgerAccount.count({ where: { id: { in: ids }, archivedAt: null } })) !== ids.length) throw errors.notFound();
      const id = randomUUID();
      const amount = input.lines.reduce((s, l) => s + l.debit, 0);
      await this.approvals.submit(tx, { process: 'JOURNAL_VOUCHER', entityType: 'voucher', entityId: id, amount, summary: `Journal voucher: ${input.memo}`, payload: input as unknown as Prisma.InputJsonObject, actor });
      return { id };
    });
  }

  async journal(): Promise<JournalEntryView[]> {
    const rows = await this.db.journalEntry.findMany({
      orderBy: { id: 'desc' },
      take: 200,
      include: { lines: { include: { ledgerAccount: true }, orderBy: { id: 'asc' } }, reversedBy: { select: { id: true } } },
    });
    return rows.map((e) => ({
      id: e.id, entryNo: e.entryNo, date: day(e.date), memo: e.memo, source: e.sourceType, reversed: e.reversedBy !== null,
      lines: e.lines.map((l) => ({ account: l.ledgerAccount.name, debit: Number(l.debit), credit: Number(l.credit) })),
    }));
  }

  async trialBalance(asOf?: string): Promise<TrialBalance> {
    const date = asOf ?? this.today();
    const rows = await this.db.$queryRaw<{ code: string; name: string; type: string; net: bigint }[]>`
      SELECT a.code, a.name, a.type::text AS type, sum(l.debit - l.credit)::bigint AS net
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.journal_entry_id
      JOIN ledger_accounts a ON a.id = l.ledger_account_id
      WHERE e.date <= ${date}::date
      GROUP BY a.code, a.name, a.type
      HAVING sum(l.debit - l.credit) <> 0
      ORDER BY a.name`;
    const out = rows.map((r) => ({ code: r.code, name: r.name, type: r.type, debit: r.net > 0n ? Number(r.net) : 0, credit: r.net < 0n ? Number(-r.net) : 0 }));
    return { asOf: date, rows: out, totalDebit: out.reduce((s, r) => s + r.debit, 0), totalCredit: out.reduce((s, r) => s + r.credit, 0) };
  }

  monthEnd() {
    return monthEndChecks(this.db);
  }
  incomeExpenditure(from: string, to: string) {
    return incomeExpenditure(this.db, from, to);
  }
  balanceSheet(asOf?: string) {
    return balanceSheet(this.db, asOf ?? this.today());
  }

  async lockPeriod(input: In<typeof periodLockSchema>, actor: Actor) {
    if (input.throughDate > this.today()) throw errors.rule('FUTURE_DATE', 'A period can only be locked up to today.');
    return this.db.$transaction(async (tx) => {
      const failing = (await monthEndChecks(tx)).filter((c) => !c.ok);
      if (failing.length) throw errors.rule('CHECKS_FAILING', 'The books do not agree with the invoices and payments yet, so the period cannot be locked. Open the month-end checks to see what is different.', failing.map((c) => c.key));
      const l = await tx.periodLock.create({ data: { throughDate: new Date(input.throughDate), reason: input.reason, createdBy: actor.userId }, select: { id: true } });
      await audit(tx, actor, { action: 'period.locked', entityType: 'period_lock', entityId: l.id, after: { throughDate: input.throughDate }, reason: input.reason });
      return l;
    });
  }
}

@Controller()
export class BooksController {
  constructor(private readonly books: Books) {}

  @RequirePermission('payments.read')
  @Get('refunds')
  async refunds() {
    return list(await this.books.refunds());
  }

  @RequirePermission('refunds.manage')
  @Post('refunds')
  requestRefund(@Body(new Valid(createRefundSchema)) b: In<typeof createRefundSchema>, @CurrentActor() actor: Actor) {
    return this.books.requestRefund(b, actor);
  }

  @RequirePermission('refunds.manage')
  @Post('refunds/:id/complete')
  @HttpCode(200)
  completeRefund(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(completeRefundSchema)) b: In<typeof completeRefundSchema>, @CurrentActor() actor: Actor) {
    return this.books.completeRefund(id, b, actor);
  }

  @RequirePermission('expenses.submit')
  @Get('expense-categories')
  async categories() {
    return list(await this.books.categories());
  }

  @RequirePermission('expenses.manage')
  @Post('expense-categories')
  createCategory(@Body(new Valid(createExpenseCategorySchema)) b: In<typeof createExpenseCategorySchema>, @CurrentActor() actor: Actor) {
    return this.books.createCategory(b.name, actor);
  }

  /** Returns every claim to holders of expenses.manage and only the caller's own to everyone else. */
  @RequirePermission('expenses.submit')
  @Get('expenses')
  async expenses(@Auth() ctx: AuthContext) {
    return list(await this.books.expenses(ctx));
  }

  @RequirePermission('expenses.submit')
  @Post('expenses')
  createExpense(@Body(new Valid(expenseSchema)) b: In<typeof expenseSchema>, @CurrentActor() actor: Actor) {
    return this.books.createExpense(b, actor);
  }

  @RequirePermission('expenses.submit')
  @Post('expenses/:id/submit')
  @HttpCode(200)
  submitExpense(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.books.submitExpense(id, ctx, actor);
  }

  @RequirePermission('expenses.manage')
  @Post('expenses/:id/pay')
  @HttpCode(200)
  payExpense(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(payExpenseSchema)) b: In<typeof payExpenseSchema>, @CurrentActor() actor: Actor) {
    return this.books.payExpense(id, b, actor);
  }

  @RequirePermission('expenses.manage')
  @Put('budgets')
  setBudget(@Body(new Valid(budgetSchema)) b: In<typeof budgetSchema>, @CurrentActor() actor: Actor) {
    return this.books.setBudget(b, actor);
  }

  @RequirePermission('ledger.read')
  @Get('reports/budget-utilisation')
  async utilisation(@Query(new Valid(financialYearQuerySchema)) q: In<typeof financialYearQuerySchema>) {
    return list(await this.books.utilisation(q.financialYear));
  }

  @RequirePermission('ledger.read')
  @Get('ledger-accounts')
  async accounts() {
    return list(await this.books.accounts());
  }

  @RequirePermission('ledger.manage')
  @Post('ledger-accounts')
  createAccount(@Body(new Valid(createLedgerAccountSchema)) b: In<typeof createLedgerAccountSchema>, @CurrentActor() actor: Actor) {
    return this.books.createAccount(b, actor);
  }

  @RequirePermission('ledger.read')
  @Get('journal-entries')
  async journal() {
    return list(await this.books.journal());
  }

  @RequirePermission('ledger.manage')
  @Post('journal-vouchers')
  voucher(@Body(new Valid(voucherSchema)) b: In<typeof voucherSchema>, @Headers('idempotency-key') key: string | undefined, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.books.requestVoucher(b, key, ctx, actor);
  }

  @RequirePermission('ledger.read')
  @Get('reports/trial-balance')
  trialBalance(@Query(new Valid(asOfQuerySchema)) q: In<typeof asOfQuerySchema>) {
    return this.books.trialBalance(q.asOf);
  }

  @RequirePermission('ledger.read')
  @Get('reports/month-end-checks')
  async monthEnd() {
    return list(await this.books.monthEnd());
  }

  @RequirePermission('ledger.read')
  @Get('reports/income-expenditure')
  incomeExpenditure(@Query(new Valid(periodQuerySchema)) q: In<typeof periodQuerySchema>) {
    return this.books.incomeExpenditure(q.from, q.to);
  }

  @RequirePermission('ledger.read')
  @Get('reports/balance-sheet')
  balanceSheet(@Query(new Valid(asOfQuerySchema)) q: In<typeof asOfQuerySchema>) {
    return this.books.balanceSheet(q.asOf);
  }

  @RequirePermission('ledger.manage')
  @Post('period-locks')
  lock(@Body(new Valid(periodLockSchema)) b: In<typeof periodLockSchema>, @CurrentActor() actor: Actor) {
    return this.books.lockPeriod(b, actor);
  }
}
