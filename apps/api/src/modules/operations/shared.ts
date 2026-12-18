import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Prisma } from '../../generated/prisma/client.js';

export const list = <T>(items: T[]) => ({ items, nextCursor: null });
export const fullName = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(' ');
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** The caller's own staff record. 404 for somebody who is not (or is no longer) on the staff list. */
export async function myEmployee(db: Db | Tx, personId: string) {
  const e = await db.employee.findFirst({ where: { personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } });
  if (!e) throw errors.notFound();
  return e;
}

/** The next number in a per-year series such as PO/2027/00012. Numbers are never reused. */
export async function nextNumber(tx: Tx, prefix: string, date: string): Promise<string> {
  const year = date.slice(0, 4);
  const [seq] = await tx.$queryRaw<{ value: bigint }[]>`
    INSERT INTO number_sequences (key, prefix_pattern, reset_policy, period_key, next_value)
    VALUES (${`${prefix}:${year}`}, ${`${prefix}/${year}/{00000}`}, 'NEVER', '', 2)
    ON CONFLICT (key) DO UPDATE SET next_value = number_sequences.next_value + 1, updated_at = now()
    RETURNING next_value - 1 AS value`;
  return `${prefix}/${year}/${seq!.value.toString().padStart(5, '0')}`;
}

export const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** The people who hold any of these permissions through a current role. */
export async function peopleWith(db: Db | Tx, today: Date, keys: string[]): Promise<string[]> {
  const users = await db.user.findMany({
    where: {
      status: 'ACTIVE',
      roles: { some: { status: 'ACTIVE', validFrom: { lte: today }, OR: [{ validUntil: null }, { validUntil: { gte: today } }], role: { permissions: { some: { permission: { key: { in: keys } } } } } } },
    },
    select: { personId: true },
  });
  return [...new Set(users.map((u) => u.personId))];
}
