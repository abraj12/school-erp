import type { BalanceSheet, IncomeExpenditure, MonthEndCheck } from '@erp/contracts';
import type { Db, Tx } from '../../common/db.js';

/** Compares each control account in the ledger with the records that should add up to it (doc 17, section 7). */
export async function monthEndChecks(db: Db | Tx): Promise<MonthEndCheck[]> {
  const [row] = await db.$queryRaw<Record<string, bigint | null>[]>`
    WITH net AS (
      SELECT a.code, sum(l.debit - l.credit) AS v
      FROM journal_lines l JOIN ledger_accounts a ON a.id = l.ledger_account_id GROUP BY a.code
    )
    SELECT
      (SELECT coalesce(sum(debit), 0) FROM journal_lines)::bigint AS debits,
      (SELECT coalesce(sum(credit), 0) FROM journal_lines)::bigint AS credits,
      (SELECT coalesce(sum(v), 0) FROM net WHERE code = 'FEES_RECEIVABLE')::bigint AS receivable,
      (SELECT coalesce(sum(total - paid), 0) FROM invoices WHERE status <> 'CANCELLED')::bigint AS open_invoices,
      (SELECT coalesce(-sum(v), 0) FROM net WHERE code = 'STUDENT_ADVANCES')::bigint AS advances,
      (SELECT coalesce(sum(amount), 0) FROM advance_balances_movements)::bigint AS advance_movements,
      (SELECT coalesce(sum(v), 0) FROM net WHERE code = 'GATEWAY_CLEARING')::bigint AS clearing,
      ((SELECT coalesce(sum(amount), 0) FROM payments WHERE method = 'ONLINE' AND status = 'CAPTURED' AND settlement_id IS NULL)
        - (SELECT coalesce(sum(l.credit), 0) FROM journal_lines l
           JOIN ledger_accounts a ON a.id = l.ledger_account_id
           JOIN journal_entries e ON e.id = l.journal_entry_id
           WHERE a.code = 'GATEWAY_CLEARING' AND e.source_type = 'refund'))::bigint AS unsettled`;
  const n = (k: string) => Number(row![k] ?? 0n);
  const check = (key: MonthEndCheck['key'], books: number, records: number): MonthEndCheck => ({ key, ok: books === records, books, records });
  return [
    check('trial_balance', n('debits'), n('credits')),
    check('fees_receivable', n('receivable'), n('open_invoices')),
    check('student_advances', n('advances'), n('advance_movements')),
    check('gateway_clearing', n('clearing'), n('unsettled')),
  ];
}

async function netByAccount(db: Db, from: string, to: string) {
  return db.$queryRaw<{ name: string; type: string; net: bigint }[]>`
    SELECT a.name, a.type::text AS type, sum(l.debit - l.credit)::bigint AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.id = l.journal_entry_id
    JOIN ledger_accounts a ON a.id = l.ledger_account_id
    WHERE e.date BETWEEN ${from}::date AND ${to}::date
    GROUP BY a.name, a.type
    HAVING sum(l.debit - l.credit) <> 0
    ORDER BY a.name`;
}

const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);

export async function incomeExpenditure(db: Db, from: string, to: string): Promise<IncomeExpenditure> {
  const rows = await netByAccount(db, from, to);
  const income = rows.filter((r) => r.type === 'INCOME').map((r) => ({ name: r.name, amount: Number(-r.net) }));
  const expenditure = rows.filter((r) => r.type === 'EXPENSE').map((r) => ({ name: r.name, amount: Number(r.net) }));
  return { from, to, income, totalIncome: sum(income), expenditure, totalExpenditure: sum(expenditure), surplus: sum(income) - sum(expenditure) };
}

export async function balanceSheet(db: Db, asOf: string): Promise<BalanceSheet> {
  const rows = await netByAccount(db, '1900-01-01', asOf);
  const of = (type: string, sign: 1 | -1) => rows.filter((r) => r.type === type).map((r) => ({ name: r.name, amount: sign * Number(r.net) }));
  const surplus = -rows.filter((r) => r.type === 'INCOME' || r.type === 'EXPENSE').reduce((s, r) => s + Number(r.net), 0);
  const assets = of('ASSET', 1);
  const liabilities = of('LIABILITY', -1);
  const equity = [...of('EQUITY', -1), ...(surplus !== 0 ? [{ name: 'Surplus to date', amount: surplus }] : [])];
  return { asOf, assets, totalAssets: sum(assets), liabilities, totalLiabilities: sum(liabilities), equity, totalEquity: sum(equity) };
}
