import type { Tx } from '../../../common/db.js';
import type { ResetPolicy } from '../../../generated/prisma/client.js';

export const DEFAULT_SEQUENCES: Record<string, { pattern: string; reset: ResetPolicy }> = {
  admission: { pattern: 'ADM-{YYYY}-{00000}', reset: 'NEVER' },
  application: { pattern: 'APP-{YYYY}-{00000}', reset: 'NEVER' },
  enquiry: { pattern: 'ENQ-{YYYY}-{00000}', reset: 'NEVER' },
  employee: { pattern: 'EMP-{00000}', reset: 'NEVER' },
  invoice: { pattern: 'INV/{FY}/{000000}', reset: 'FINANCIAL_YEAR' },
  receipt: { pattern: 'RCP/{FY}/{000000}', reset: 'FINANCIAL_YEAR' },
};

function istParts(at: Date) {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at).split('-').map(Number);
  const start = m! >= 4 ? y! : y! - 1;
  return { year: String(y), financialYear: `${start}-${String((start + 1) % 100).padStart(2, '0')}` };
}

/**
 * Takes the next number of a series inside the caller's transaction. The row lock is held until
 * that transaction ends, so numbers are gapless: a rollback gives the number back (C-39).
 */
export async function nextNumber(tx: Tx, key: string, at: Date): Promise<string> {
  const def = DEFAULT_SEQUENCES[key];
  if (!def) throw new Error(`Unknown number sequence: ${key}`);
  const { year, financialYear } = istParts(at);
  const period = def.reset === 'NEVER' ? '' : financialYear;
  await tx.$executeRaw`
    INSERT INTO number_sequences (key, prefix_pattern, reset_policy, period_key)
    VALUES (${key}, ${def.pattern}, ${def.reset}::"ResetPolicy", ${period}) ON CONFLICT (key) DO NOTHING`;
  const [row] = await tx.$queryRaw<{ value: bigint; pattern: string }[]>`
    UPDATE number_sequences
    SET next_value = CASE WHEN period_key = ${period} THEN next_value + 1 ELSE 2 END,
        period_key = ${period}, updated_at = now()
    WHERE key = ${key}
    RETURNING next_value - 1 AS value, prefix_pattern AS pattern`;
  return row!.pattern
    .replace('{FY}', financialYear)
    .replace('{YYYY}', year)
    .replace(/\{(0+)\}/, (_, zeros: string) => row!.value.toString().padStart(zeros.length, '0'));
}
