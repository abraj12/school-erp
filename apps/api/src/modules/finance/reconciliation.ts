import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { bankStatementSchema, resolveBankLineSchema, type BankLineView } from '@erp/contracts';
import type { z } from 'zod';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { day } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
type Match = { status: 'MATCHED'; settlementId?: string; paymentId?: string } | { status: 'UNMATCHED' | 'MISMATCH' };

@Injectable()
export class Reconciliation {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** What, if anything, a bank credit is: a gateway settlement by UTR, or a transfer we receipted by its reference. */
  private async match(tx: Tx, line: { reference: string; amount: bigint }): Promise<Match> {
    const settlements = await tx.settlement.findMany({ where: { utr: line.reference, bankLine: null } });
    const settlement = settlements.find((s) => s.amount === line.amount);
    if (settlement) return { status: 'MATCHED', settlementId: settlement.id };
    const payments = await tx.payment.findMany({
      where: { instrumentRef: line.reference, status: 'CAPTURED', method: { in: ['BANK_TRANSFER', 'UPI_COUNTER', 'POS', 'CHEQUE', 'DD'] }, bankLine: null },
      orderBy: { id: 'asc' },
    });
    const payment = payments.find((p) => p.amount === line.amount);
    if (payment) return { status: 'MATCHED', paymentId: payment.id };
    return { status: settlements.length || payments.length ? 'MISMATCH' : 'UNMATCHED' };
  }

  async load(input: In<typeof bankStatementSchema>, actor: Actor) {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('bank_reconciliation'))`;
        let added = 0;
        for (const l of input.lines) {
          const key = { date: new Date(l.date), reference: l.reference, amount: BigInt(l.amount) };
          if (await tx.bankStatementLine.count({ where: key })) continue;
          await tx.bankStatementLine.create({ data: { ...key, description: l.description, ...(await this.match(tx, key)), createdBy: actor.userId } });
          added++;
        }
        return { added, alreadyLoaded: input.lines.length - added };
      },
      { timeout: 120_000 },
    );
  }

  async rematch(actor: Actor) {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('bank_reconciliation'))`;
        let matched = 0;
        for (const l of await tx.bankStatementLine.findMany({ where: { status: { in: ['UNMATCHED', 'MISMATCH'] } }, orderBy: { id: 'asc' } })) {
          const m = await this.match(tx, l);
          await tx.bankStatementLine.update({ where: { id: l.id }, data: { ...m, updatedBy: actor.userId } });
          if (m.status === 'MATCHED') matched++;
        }
        return { matched };
      },
      { timeout: 120_000 },
    );
  }

  async list(): Promise<BankLineView[]> {
    const rows = await this.db.bankStatementLine.findMany({
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      take: 500,
      include: { settlement: true, payment: true },
    });
    return rows.map((l) => ({
      id: l.id, date: day(l.date), reference: l.reference, description: l.description, amount: Number(l.amount), status: l.status, note: l.note,
      matchedTo: l.settlement ? `Settlement ${l.settlement.providerSettlementId}` : l.payment ? `Receipt ${l.payment.receiptNo}` : null,
    }));
  }

  async resolve(id: string, note: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.bankStatementLine.updateMany({ where: { id, status: { in: ['UNMATCHED', 'MISMATCH'] } }, data: { status: 'RESOLVED', note, updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.bankStatementLine.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'This line has already been dealt with.');
      }
      await audit(tx, actor, { action: 'bank_line.resolved', entityType: 'bank_statement_line', entityId: id, reason: note });
      return { id, status: 'RESOLVED' as const };
    });
  }
}

@Controller('bank-statement-lines')
export class ReconciliationController {
  constructor(private readonly recon: Reconciliation) {}

  @RequirePermission('ledger.read')
  @Get()
  async list() {
    return { items: await this.recon.list(), nextCursor: null };
  }

  @RequirePermission('ledger.manage')
  @Post()
  load(@Body(new Valid(bankStatementSchema)) b: In<typeof bankStatementSchema>, @CurrentActor() actor: Actor) {
    return this.recon.load(b, actor);
  }

  @RequirePermission('ledger.manage')
  @Post('rematch')
  @HttpCode(200)
  rematch(@CurrentActor() actor: Actor) {
    return this.recon.rematch(actor);
  }

  @RequirePermission('ledger.manage')
  @Post(':id/resolve')
  @HttpCode(200)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(resolveBankLineSchema)) b: In<typeof resolveBankLineSchema>, @CurrentActor() actor: Actor) {
    return this.recon.resolve(id, b.note, actor);
  }
}
