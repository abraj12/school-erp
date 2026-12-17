import { Body, Controller, Get, Header, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, type OnModuleInit } from '@nestjs/common';
import {
  expenseFileSchema, periodQuerySchema, periodUnlockSchema,
  type AgeingReport, type AttachedFileView, type FamilyStatement, type LedgerAccountEntries,
} from '@erp/contracts';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { FilesService } from '../files/application/files.service.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { Approvals } from './approvals.js';

type In<S extends z.ZodType> = z.output<S>;
const BILL = 'expense_bill';
// Control characters are not allowed in XML at all, so they are dropped.
// eslint-disable-next-line no-control-regex
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

@Injectable()
export class FinanceExtra implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
    private readonly files: FilesService,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  onModuleInit() {
    this.files.registerOwner(BILL, async (id, auth) => {
      const e = await this.db.expense.findUnique({ where: { id }, select: { createdBy: true } });
      return !!e && this.maySee(e, auth);
    });
    this.approvals.register('PERIOD_UNLOCK', {
      approve: async (tx, c) => {
        const { from } = c.payload as { from: string };
        const start = new Date(from);
        const removed = await tx.periodLock.deleteMany({ where: { throughDate: { gte: start } } });
        if (removed.count === 0) throw errors.rule('NOT_LOCKED', 'The books are no longer locked on that date.');
        // Everything before the reopened date stays as locked as it was.
        const before = new Date(start.getTime() - 86_400_000);
        await tx.periodLock.create({ data: { throughDate: before, reason: `Kept locked when the books were reopened from ${from}`, createdBy: c.actor.userId } });
        await audit(tx, c.actor, { action: 'period.unlocked', entityType: 'period_lock', entityId: c.entityId, after: { from } });
      },
      reject: async () => undefined,
    });
  }

  private maySee(e: { createdBy: string | null }, auth: AuthContext) {
    return e.createdBy === auth.userId || auth.permissions.has('expenses.manage') || auth.permissions.has('ledger.read');
  }

  private async claim(id: string, auth: AuthContext) {
    const e = await this.db.expense.findUnique({ where: { id }, select: { createdBy: true } });
    if (!e || !this.maySee(e, auth)) throw errors.notFound();
    return e;
  }

  async bills(id: string, auth: AuthContext): Promise<AttachedFileView[]> {
    await this.claim(id, auth);
    const rows = await this.db.file.findMany({ where: { ownerType: BILL, ownerId: id }, orderBy: { linkedAt: 'asc' } });
    return rows.map((f) => ({ id: f.id, name: f.originalName, scan: f.scanStatus }));
  }

  async attachBill(id: string, fileId: string, auth: AuthContext, actor: Actor) {
    const e = await this.claim(id, auth);
    if (e.createdBy !== auth.userId && !auth.permissions.has('expenses.manage')) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      await this.files.attach(tx, fileId, { type: BILL, id, classification: 'CONFIDENTIAL' }, actor);
      await audit(tx, actor, { action: 'expense.bill_attached', entityType: 'expense', entityId: id });
      return { fileId };
    });
  }

  async family(studentId: string): Promise<FamilyStatement> {
    if (!(await this.db.student.count({ where: { id: studentId } }))) throw errors.notFound();
    const guardians = (await this.db.studentGuardian.findMany({ where: { studentId }, select: { guardianId: true } })).map((g) => g.guardianId);
    const students = await this.db.student.findMany({
      where: { OR: [{ id: studentId }, { guardians: { some: { guardianId: { in: guardians } } } }] },
      include: { person: true },
      orderBy: { person: { firstName: 'asc' } },
    });
    const ids = students.map((s) => s.id);
    const owed = new Map((await this.db.invoice.groupBy({ by: ['studentId'], where: { studentId: { in: ids }, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } }, _sum: { total: true, paid: true } })).map((r) => [r.studentId, Number((r._sum.total ?? 0n) - (r._sum.paid ?? 0n))]));
    const held = new Map((await this.db.advanceMovement.groupBy({ by: ['studentId'], where: { studentId: { in: ids } }, _sum: { amount: true } })).map((r) => [r.studentId, Number(r._sum.amount ?? 0n)]));
    const children = students.map((s) => ({ studentId: s.id, name: [s.person.firstName, s.person.lastName].filter(Boolean).join(' '), admissionNo: s.admissionNo, outstanding: owed.get(s.id) ?? 0, advance: held.get(s.id) ?? 0 }));
    return { children, outstanding: children.reduce((n, x) => n + x.outstanding, 0), advance: children.reduce((n, x) => n + x.advance, 0) };
  }

  async ageing(): Promise<AgeingReport> {
    const asOf = this.today();
    const [row] = await this.db.$queryRaw<Record<string, bigint>[]>`
      SELECT
        coalesce(sum(total - paid) FILTER (WHERE due_date >= ${asOf}::date), 0)::bigint AS not_due,
        coalesce(sum(total - paid) FILTER (WHERE ${asOf}::date - due_date BETWEEN 1 AND 30), 0)::bigint AS d30,
        coalesce(sum(total - paid) FILTER (WHERE ${asOf}::date - due_date BETWEEN 31 AND 60), 0)::bigint AS d60,
        coalesce(sum(total - paid) FILTER (WHERE ${asOf}::date - due_date BETWEEN 61 AND 90), 0)::bigint AS d90,
        coalesce(sum(total - paid) FILTER (WHERE ${asOf}::date - due_date > 90), 0)::bigint AS older,
        coalesce(sum(total - paid), 0)::bigint AS total
      FROM invoices WHERE status IN ('ISSUED', 'PARTIALLY_PAID')`;
    const n = (k: string) => Number(row![k]);
    return { asOf, notDue: n('not_due'), upTo30: n('d30'), upTo60: n('d60'), upTo90: n('d90'), over90: n('older'), total: n('total') };
  }

  async requestUnlock(input: In<typeof periodUnlockSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.periodLock.count({ where: { throughDate: { gte: new Date(input.from) } } }))) throw errors.rule('NOT_LOCKED', 'The books are not locked on that date, so there is nothing to reopen.');
      const id = randomUUID();
      await this.approvals.submit(tx, { process: 'PERIOD_UNLOCK', entityType: 'period_unlock', entityId: id, payload: { from: input.from }, summary: `Reopen the books from ${input.from}: ${input.reason}`, actor });
      return { id };
    });
  }

  async accountEntries(id: string, from: string, to: string): Promise<LedgerAccountEntries> {
    const account = await this.db.ledgerAccount.findUnique({ where: { id } });
    if (!account) throw errors.notFound();
    const [before] = await this.db.$queryRaw<{ v: bigint }[]>`
      SELECT coalesce(sum(l.debit - l.credit), 0)::bigint AS v FROM journal_lines l
      JOIN journal_entries e ON e.id = l.journal_entry_id
      WHERE l.ledger_account_id = ${id}::uuid AND e.date < ${from}::date`;
    const rows = await this.db.journalLine.findMany({
      where: { ledgerAccountId: id, journalEntry: { date: { gte: new Date(from), lte: new Date(to) } } },
      include: { journalEntry: true },
      orderBy: [{ journalEntry: { date: 'asc' } }, { journalEntry: { id: 'asc' } }, { id: 'asc' }],
    });
    let balance = Number(before!.v);
    const lines = rows.map((l) => {
      balance += Number(l.debit - l.credit);
      return { entryNo: l.journalEntry.entryNo, date: day(l.journalEntry.date), memo: l.journalEntry.memo, debit: Number(l.debit), credit: Number(l.credit), balance };
    });
    return { account: account.name, from, to, opening: Number(before!.v), closing: balance, lines };
  }

  /** Journal entries as Tally import XML. In Tally a debit is a negative amount. */
  async tally(from: string, to: string, actor: Actor): Promise<string> {
    const entries = await this.db.journalEntry.findMany({
      where: { date: { gte: new Date(from), lte: new Date(to) } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      include: { lines: { include: { ledgerAccount: true }, orderBy: { id: 'asc' } } },
    });
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'report.exported', entityType: 'report', entityId: randomUUID(), after: { report: 'tally', from, to, entries: entries.length } }));
    const amount = (paise: bigint) => (Number(paise) / 100).toFixed(2);
    const vouchers = entries.map((e) => {
      const lines = e.lines.map((l) => `     <ALLLEDGERENTRIES.LIST>
      <LEDGERNAME>${xml(l.ledgerAccount.name)}</LEDGERNAME>
      <ISDEEMEDPOSITIVE>${l.debit > 0n ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
      <AMOUNT>${amount(l.credit - l.debit)}</AMOUNT>
     </ALLLEDGERENTRIES.LIST>`).join('\n');
      return `   <TALLYMESSAGE>
    <VOUCHER VCHTYPE="Journal" ACTION="Create">
     <DATE>${day(e.date).replaceAll('-', '')}</DATE>
     <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>
     <VOUCHERNUMBER>${xml(e.entryNo)}</VOUCHERNUMBER>
     <NARRATION>${xml(e.memo)}</NARRATION>
${lines}
    </VOUCHER>
   </TALLYMESSAGE>`;
    }).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
 <BODY><IMPORTDATA>
  <REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC>
  <REQUESTDATA>
${vouchers}
  </REQUESTDATA>
 </IMPORTDATA></BODY>
</ENVELOPE>
`;
  }
}

@Controller()
export class FinanceExtraController {
  constructor(private readonly extra: FinanceExtra) {}

  /** The claimant, and people who manage expenses or read the ledger. */
  @RequirePermission('expenses.submit')
  @Get('expenses/:id/files')
  async bills(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return { items: await this.extra.bills(id, ctx), nextCursor: null };
  }

  @RequirePermission('expenses.submit')
  @Post('expenses/:id/files')
  attachBill(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(expenseFileSchema)) b: In<typeof expenseFileSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.extra.attachBill(id, b.fileId, ctx, actor);
  }

  @RequirePermission('invoices.read')
  @Get('students/:id/family-statement')
  family(@Param('id', ParseUUIDPipe) id: string) {
    return this.extra.family(id);
  }

  @RequirePermission('invoices.read')
  @Get('reports/ageing')
  ageing() {
    return this.extra.ageing();
  }

  @RequirePermission('ledger.manage')
  @Post('period-unlocks')
  unlock(@Body(new Valid(periodUnlockSchema)) b: In<typeof periodUnlockSchema>, @CurrentActor() actor: Actor) {
    return this.extra.requestUnlock(b, actor);
  }

  @RequirePermission('ledger.read')
  @Get('ledger-accounts/:id/entries')
  entries(@Param('id', ParseUUIDPipe) id: string, @Query(new Valid(periodQuerySchema)) q: In<typeof periodQuerySchema>) {
    return this.extra.accountEntries(id, q.from, q.to);
  }

  @RequirePermission('ledger.read')
  @Get('reports/tally.xml')
  @Header('Content-Type', 'application/xml; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="tally-vouchers.xml"')
  @Header('Cache-Control', 'private, no-store')
  tally(@Query(new Valid(periodQuerySchema)) q: In<typeof periodQuerySchema>, @CurrentActor() actor: Actor) {
    return this.extra.tally(q.from, q.to, actor);
  }
}
