import type { Db } from './db.js';

/**
 * True when this person may see the student's school work: a guardian with portal access, or the student
 * themself. Fees, health, hostel, transport and leave stay with guardians, so they do not use this.
 */
export async function guardianOrSelf(db: Db, personId: string, studentId: string): Promise<boolean> {
  const [guardian, self] = await Promise.all([
    db.studentGuardian.count({ where: { studentId, portalAccess: true, guardian: { personId }, student: { status: { in: ['ACTIVE', 'SUSPENDED'] } } } }),
    db.student.count({ where: { id: studentId, personId, status: { in: ['ACTIVE', 'SUSPENDED'] } } }),
  ]);
  return guardian + self > 0;
}
