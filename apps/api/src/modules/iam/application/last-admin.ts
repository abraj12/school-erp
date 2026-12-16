import type { Tx } from '../../../common/db.js';
import { errors } from '../../../common/errors.js';

/** Throws if removing this user or this grant would leave the school with no active administrator. */
export async function assertAnotherAdminRemains(tx: Tx, day: Date, removing: { userId: string } | { grantId: string }) {
  // Serialises concurrent removals, so two admins cannot disable each other at the same moment.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('last_admin'))`;
  const grants = await tx.userRole.findMany({
    where: {
      role: { key: 'SCHOOL_ADMIN' },
      status: 'ACTIVE',
      validFrom: { lte: day },
      OR: [{ validUntil: null }, { validUntil: { gte: day } }],
      user: { status: 'ACTIVE' },
    },
    select: { id: true, userId: true },
  });
  const affected = grants.filter((g) => ('userId' in removing ? g.userId === removing.userId : g.id === removing.grantId));
  if (affected.length === 0) return;
  const remaining = new Set(grants.filter((g) => !affected.includes(g)).map((g) => g.userId));
  if (remaining.size === 0) {
    throw errors.rule('LAST_ADMIN', 'This is the only active School Administrator. Make someone else an administrator first.');
  }
}
