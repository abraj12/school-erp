import type { Audience } from '@erp/contracts';
import type { Db, Tx } from '../../common/db.js';

/** The people an audience resolves to right now. Each person appears once. */
export async function resolveAudience(db: Db | Tx, audience: Audience): Promise<string[]> {
  const people = new Set<string>();
  if (audience.staff) {
    const staff = await db.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] } }, select: { personId: true } });
    for (const s of staff) people.add(s.personId);
  }
  const g = audience.guardians;
  if (g) {
    const enrolment =
      'classIds' in g ? { enrollments: { some: { status: 'ACTIVE' as const, section: { classId: { in: g.classIds } } } } }
      : 'sectionIds' in g ? { enrollments: { some: { status: 'ACTIVE' as const, sectionId: { in: g.sectionIds } } } }
      : {};
    const links = await db.studentGuardian.findMany({
      where: { OR: [{ isPrimary: true }, { portalAccess: true }], student: { status: 'ACTIVE', ...enrolment } },
      select: { guardian: { select: { personId: true } } },
    });
    for (const l of links) people.add(l.guardian.personId);
  }
  return [...people];
}
