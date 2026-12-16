import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Clock } from '../../common/clock.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { today } from '../iam/application/access.service.js';

export function teachingNow(clock: Clock, personId: string): Prisma.TeachingAssignmentWhereInput {
  const now = today(clock);
  return {
    employee: { personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } },
    validFrom: { lte: now },
    OR: [{ validUntil: null }, { validUntil: { gte: now } }],
  };
}

/** 404 unless the person is a guardian of the student with portal access. Returns the child's current enrolment, if any. */
export async function linkedChild(db: Db, personId: string, studentId: string) {
  if (!(await db.studentGuardian.count({ where: { studentId, portalAccess: true, guardian: { personId } } }))) throw errors.notFound();
  return db.enrollment.findFirst({ where: { studentId, status: 'ACTIVE' }, orderBy: { joinedOn: 'desc' }, include: { section: true } });
}
