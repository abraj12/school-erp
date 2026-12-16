import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Prisma, type AccountType } from '../../generated/prisma/client.js';

/** Accounts the system posts to by itself. Created on first use. */
const SYSTEM_ACCOUNTS = {
  CASH: ['Cash in hand', 'ASSET'],
  BANK: ['Bank', 'ASSET'],
  GATEWAY_CLEARING: ['Gateway clearing', 'ASSET'],
  FEES_RECEIVABLE: ['Fees receivable', 'ASSET'],
  STUDENT_ADVANCES: ['Student advances', 'LIABILITY'],
  ACCOUNTS_PAYABLE: ['Accounts payable', 'LIABILITY'],
  CONCESSIONS_ALLOWED: ['Concessions allowed', 'EXPENSE'],
  GATEWAY_CHARGES: ['Payment gateway charges', 'EXPENSE'],
} as const satisfies Record<string, readonly [string, AccountType]>;

export type SystemAccount = keyof typeof SYSTEM_ACCOUNTS;

export async function accountId(tx: Db | Tx, code: string): Promise<string> {
  const system = (SYSTEM_ACCOUNTS as Record<string, readonly [string, AccountType]>)[code];
  if (system) {
    await tx.$executeRaw`
      INSERT INTO ledger_accounts (code, name, type) VALUES (${code}, ${system[0]}, ${system[1]}::"AccountType")
      ON CONFLICT (code) DO NOTHING`;
  }
  return (await tx.ledgerAccount.findUniqueOrThrow({ where: { code }, select: { id: true } })).id;
}

export function financialYearOf(date: string): string {
  const [y, m] = date.split('-').map(Number);
  const start = m! >= 4 ? y! : y! - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export interface PostingLine {
  /** A ledger account code, or `id:<uuid>` for an account chosen by the caller. */
  account: string;
  debit?: number | bigint;
  credit?: number | bigint;
}

export interface Posting {
  date: string;
  memo: string;
  sourceType: string;
  sourceId: string;
  userId: string | null;
  reversesId?: string;
  lines: PostingLine[];
}

/**
 * Writes one journal entry in the caller's transaction. Balance, immutability and period locks are
 * enforced by the database; this function only shapes the rows.
 */
export async function post(tx: Tx, p: Posting): Promise<string> {
  const fy = financialYearOf(p.date);
  const lines = p.lines
    .map((l) => ({ account: l.account, debit: BigInt(l.debit ?? 0), credit: BigInt(l.credit ?? 0) }))
    .filter((l) => l.debit !== 0n || l.credit !== 0n);
  const [seq] = await tx.$queryRaw<{ value: bigint }[]>`
    INSERT INTO number_sequences (key, prefix_pattern, reset_policy, period_key, next_value)
    VALUES (${`journal:${fy}`}, 'JV/{FY}/{000000}', 'NEVER', '', 2)
    ON CONFLICT (key) DO UPDATE SET next_value = number_sequences.next_value + 1, updated_at = now()
    RETURNING next_value - 1 AS value`;
  let id: string;
  try {
    id = (await tx.journalEntry.create({
      data: {
        entryNo: `JV/${fy}/${seq!.value.toString().padStart(6, '0')}`,
        date: new Date(p.date), financialYear: fy, memo: p.memo,
        sourceType: p.sourceType, sourceId: p.sourceId, createdBy: p.userId, reversesId: p.reversesId ?? null,
      },
      select: { id: true },
    })).id;
  } catch (e) {
    if (e instanceof Error && /books are locked/.test(e.message)) {
      throw errors.rule('PERIOD_LOCKED', `The books are locked for ${p.date}. Use a date after the lock, or ask the Accountant.`);
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && p.reversesId) {
      throw errors.conflict('ALREADY_REVERSED', 'This entry has already been reversed.');
    }
    throw e;
  }
  const ids = new Map<string, string>();
  for (const code of new Set(lines.map((l) => l.account))) {
    ids.set(code, code.startsWith('id:') ? code.slice(3) : await accountId(tx, code));
  }
  await tx.journalLine.createMany({
    data: lines.map((l) => ({ journalEntryId: id, ledgerAccountId: ids.get(l.account)!, debit: l.debit, credit: l.credit })),
  });
  return id;
}

/** Posts the exact mirror image of an earlier entry. */
export async function reverse(tx: Tx, entryId: string, o: { date: string; memo: string; userId: string | null }): Promise<string> {
  const e = await tx.journalEntry.findUniqueOrThrow({ where: { id: entryId }, include: { lines: true } });
  return post(tx, {
    ...o, sourceType: e.sourceType, sourceId: e.sourceId, reversesId: e.id,
    lines: e.lines.map((l) => ({ account: `id:${l.ledgerAccountId}`, debit: l.credit, credit: l.debit })),
  });
}

/** Reverses every not-yet-reversed entry raised by one source document. */
export async function reverseSource(tx: Tx, source: { type: string; id: string }, o: { date: string; memo: string; userId: string | null }): Promise<void> {
  const entries = await tx.journalEntry.findMany({
    where: { sourceType: source.type, sourceId: source.id, reversesId: null, reversedBy: null },
    select: { id: true },
  });
  for (const e of entries) await reverse(tx, e.id, o);
}
