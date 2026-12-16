import { Inject, Injectable } from '@nestjs/common';
import type { StudentListItem, StudentView } from '@erp/contracts';
import type {
  allocateSchema, createStudentSchema, linkGuardianSchema, sectionChangeSchema, statusChangeSchema,
  studentQuerySchema, updateStudentSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Prisma, type StudentStatus } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { nextNumber } from '../platform/application/numbering.js';

type In<S extends z.ZodType> = z.output<S>;
type Permissions = ReadonlySet<string>;

const NEXT: Record<StudentStatus, readonly StudentStatus[]> = {
  ACTIVE: ['SUSPENDED', 'TRANSFERRED', 'WITHDRAWN', 'GRADUATED', 'DECEASED'],
  SUSPENDED: ['ACTIVE', 'TRANSFERRED', 'WITHDRAWN', 'DECEASED'],
  TRANSFERRED: [],
  WITHDRAWN: [],
  GRADUATED: [],
  DECEASED: [],
};
const NEEDS_CLEARANCE: ReadonlySet<StudentStatus> = new Set(['TRANSFERRED', 'WITHDRAWN']);

const day = (d: Date) => d.toISOString().slice(0, 10);
const listItem = (s: { id: string; admissionNo: string; status: StudentStatus; person: { firstName: string; lastName: string | null } }): StudentListItem => ({
  id: s.id,
  admissionNo: s.admissionNo,
  firstName: s.person.firstName,
  lastName: s.person.lastName,
  status: s.status,
});
const personData = (input: In<typeof updateStudentSchema>) => ({
  ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
  ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
  ...(input.gender !== undefined ? { gender: input.gender } : {}),
  ...(input.dateOfBirth !== undefined ? { dateOfBirth: new Date(input.dateOfBirth) } : {}),
});

@Injectable()
export class StudentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(query: In<typeof studentQuerySchema>, permissions: Permissions) {
    const text = query.q ? { contains: query.q, mode: 'insensitive' as const } : null;
    const rows = await this.db.student.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(text
          ? {
              OR: [
                { admissionNo: text },
                { person: { firstName: text } },
                { person: { lastName: text } },
                // Matching on a guardian's phone would reveal it to callers who may not see guardians.
                ...(permissions.has('guardians.read')
                  ? [{ guardians: { some: { guardian: { person: { primaryPhone: text } } } } }]
                  : []),
              ],
            }
          : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      include: { person: true },
    });
    const items = rows.slice(0, query.limit);
    return { items: items.map(listItem), nextCursor: rows.length > query.limit ? items.at(-1)!.id : null };
  }

  async get(id: string, permissions: Permissions): Promise<StudentView> {
    const s = await this.db.student.findUnique({
      where: { id },
      include: {
        person: true,
        enrollments: {
          orderBy: { id: 'desc' },
          include: { academicYear: true, section: { include: { class: true } } },
        },
      },
    });
    if (!s) throw errors.notFound();
    const view: StudentView = {
      ...listItem(s),
      admittedOn: day(s.admittedOn),
      dateOfBirth: s.person.dateOfBirth ? day(s.person.dateOfBirth) : null,
      gender: s.person.gender,
      enrollments: s.enrollments.map((e) => ({
        id: e.id,
        status: e.status,
        year: e.academicYear.name,
        academicYearId: e.academicYearId,
        class: e.section.class.name,
        section: e.section.name,
        sectionId: e.sectionId,
        joinedOn: day(e.joinedOn),
        leftOn: e.leftOn ? day(e.leftOn) : null,
      })),
    };
    if (!permissions.has('guardians.read')) return view;

    const links = await this.db.studentGuardian.findMany({
      where: { studentId: id },
      orderBy: { id: 'asc' },
      include: { guardian: { include: { person: true } } },
    });
    view.guardians = links.map((l) => ({
      guardianId: l.guardianId,
      firstName: l.guardian.person.firstName,
      lastName: l.guardian.person.lastName,
      phone: l.guardian.person.primaryPhone,
      email: l.guardian.person.email,
      relation: l.relation,
      isPrimary: l.isPrimary,
      portalAccess: l.portalAccess,
      pickupAllowed: l.pickupAllowed,
      isFeePayer: l.isFeePayer,
    }));
    const siblings = links.length
      ? await this.db.student.findMany({
          where: { id: { not: id }, guardians: { some: { guardianId: { in: links.map((l) => l.guardianId) } } } },
          include: { person: true },
          orderBy: { id: 'asc' },
        })
      : [];
    view.siblings = siblings.map(listItem);
    return view;
  }

  async create(input: In<typeof createStudentSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const person = await tx.person.create({
        data: { ...personData(input), firstName: input.firstName, createdBy: actor.userId },
      });
      const admissionNo = await nextNumber(tx, 'admission', this.clock.now());
      const s = await tx.student.create({
        data: { personId: person.id, admissionNo, admittedOn: new Date(input.admittedOn), createdBy: actor.userId },
        include: { person: true },
      });
      await audit(tx, actor, { action: 'student.created', entityType: 'student', entityId: s.id, after: { admissionNo } });
      return listItem(s);
    });
  }

  async update(id: string, input: In<typeof updateStudentSchema>, permissions: Permissions, actor: Actor) {
    await this.db.$transaction(async (tx) => {
      const s = await tx.student.findUnique({ where: { id }, select: { personId: true } });
      if (!s) throw errors.notFound();
      await tx.person.update({ where: { id: s.personId }, data: { ...personData(input), updatedBy: actor.userId } });
      // Field names only: the values are a child's personal data and do not belong in the audit log.
      await audit(tx, actor, { action: 'student.updated', entityType: 'student', entityId: id, after: { fields: Object.keys(input) } });
    });
    return this.get(id, permissions);
  }

  async allocate(input: In<typeof allocateSchema>, actor: Actor) {
    await this.db.$transaction(async (tx) => {
      const section = await this.lockSeats(tx, input.sectionId, input.studentIds.length, input.overrideReason);
      for (const studentId of [...input.studentIds].sort()) {
        const status = await this.lockStudent(tx, studentId);
        if (status !== 'ACTIVE') throw errors.rule('STUDENT_NOT_ACTIVE', 'Only an active student can be allocated to a section.');
        if (await tx.enrollment.count({ where: { studentId, academicYearId: section.academicYearId, status: 'ACTIVE' } })) {
          throw errors.conflict('ALREADY_ENROLLED', 'This student already has a section this year. Use section change instead.');
        }
        await tx.enrollment.create({
          data: { studentId, sectionId: input.sectionId, academicYearId: section.academicYearId, joinedOn: new Date(input.joinedOn), createdBy: actor.userId },
        });
        await audit(tx, actor, {
          action: 'enrollment.created', entityType: 'student', entityId: studentId,
          after: { sectionId: input.sectionId },
          ...(input.overrideReason ? { reason: input.overrideReason } : {}),
        });
      }
    });
    return { enrolled: input.studentIds.length };
  }

  async changeSection(id: string, input: In<typeof sectionChangeSchema>, actor: Actor) {
    await this.db.$transaction(async (tx) => {
      const target = await tx.section.findUnique({ where: { id: input.sectionId }, select: { academicYearId: true } });
      if (!target) throw errors.notFound();
      const current = await tx.enrollment.findFirst({ where: { studentId: id, academicYearId: target.academicYearId, status: 'ACTIVE' } });
      if (!current) throw errors.rule('NOT_ENROLLED', 'This student has no current section in that academic year.');
      if (current.sectionId === input.sectionId) throw errors.rule('SAME_SECTION', 'The student is already in that section.');
      await this.lockSeats(tx, input.sectionId, 1, input.overrideReason);
      await this.lockStudent(tx, id);
      const effective = new Date(input.effectiveOn);
      if (effective < current.joinedOn) throw errors.rule('DATE_BEFORE_JOINING', 'The change cannot take effect before the student joined the current section.');
      const closed = await tx.enrollment.updateMany({
        where: { id: current.id, status: 'ACTIVE' },
        data: { status: 'TRANSFERRED_SECTION', leftOn: effective, updatedBy: actor.userId },
      });
      if (closed.count !== 1) throw errors.conflict('STALE_RECORD', 'This enrolment was changed by someone else. Reload and try again.');
      await tx.enrollment.create({
        data: { studentId: id, sectionId: input.sectionId, academicYearId: target.academicYearId, joinedOn: effective, createdBy: actor.userId },
      });
      await audit(tx, actor, {
        action: 'student.section_changed', entityType: 'student', entityId: id,
        before: { sectionId: current.sectionId }, after: { sectionId: input.sectionId }, reason: input.reason,
      });
    });
    return { ok: true };
  }

  async changeStatus(id: string, input: In<typeof statusChangeSchema>, permissions: Permissions, actor: Actor) {
    await this.db.$transaction(async (tx) => {
      const from = await this.lockStudent(tx, id);
      if (!NEXT[from].includes(input.to)) {
        throw errors.rule('INVALID_TRANSITION', `A student who is ${from} cannot become ${input.to}.`);
      }
      if (NEEDS_CLEARANCE.has(input.to)) {
        // Fee, library, hostel and asset clearance do not exist yet, so the override is the only way through.
        if (!input.overrideClearance) throw errors.rule('EXIT_CLEARANCE_REQUIRED', 'Exit clearance has not been completed. The Principal can override this with a reason.');
        if (!permissions.has('students.exit.override')) throw errors.forbidden();
      }
      const effective = new Date(input.effectiveOn);
      await tx.student.update({ where: { id }, data: { status: input.to, updatedBy: actor.userId } });
      await tx.studentStatusEvent.create({
        data: { studentId: id, fromStatus: from, toStatus: input.to, effectiveOn: effective, reason: input.reason, createdBy: actor.userId },
      });
      if (NEXT[input.to].length === 0) {
        const open = await tx.enrollment.findMany({ where: { studentId: id, status: 'ACTIVE' } });
        if (open.some((e) => e.joinedOn > effective)) throw errors.rule('DATE_BEFORE_JOINING', 'The effective date is before the student joined their current section.');
        await tx.enrollment.updateMany({
          where: { studentId: id, status: 'ACTIVE' },
          data: { status: input.to === 'GRADUATED' ? 'COMPLETED' : 'LEFT', leftOn: effective, updatedBy: actor.userId },
        });
      }
      await audit(tx, actor, {
        action: 'student.status_changed', entityType: 'student', entityId: id,
        before: { status: from }, after: { status: input.to }, reason: input.reason,
      });
    });
    return { status: input.to };
  }

  async linkGuardian(id: string, input: In<typeof linkGuardianSchema>, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        await this.lockStudent(tx, id);
        let guardianId: string;
        if ('guardianId' in input) {
          if (!(await tx.guardian.findUnique({ where: { id: input.guardianId }, select: { id: true } }))) throw errors.notFound();
          guardianId = input.guardianId;
        } else {
          const person = await tx.person.create({
            data: { firstName: input.firstName, lastName: input.lastName ?? null, primaryPhone: input.phone ?? null, email: input.email ?? null, createdBy: actor.userId },
          });
          guardianId = (await tx.guardian.create({ data: { personId: person.id, createdBy: actor.userId } })).id;
        }
        if (input.isPrimary) {
          await tx.studentGuardian.updateMany({ where: { studentId: id, isPrimary: true }, data: { isPrimary: false, updatedBy: actor.userId } });
        }
        const { relation, isPrimary, portalAccess, pickupAllowed, isFeePayer } = input;
        await tx.studentGuardian.create({
          data: { studentId: id, guardianId, relation, isPrimary, portalAccess, pickupAllowed, isFeePayer, createdBy: actor.userId },
        });
        await audit(tx, actor, { action: 'guardian.linked', entityType: 'student', entityId: id, after: { guardianId, relation, portalAccess, pickupAllowed } });
        return { guardianId };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw errors.conflict('ALREADY_LINKED', 'This guardian is already linked to the student.');
      }
      throw e;
    }
  }

  async unlinkGuardian(id: string, guardianId: string, actor: Actor): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const gone = await tx.studentGuardian.deleteMany({ where: { studentId: id, guardianId } });
      if (gone.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'guardian.unlinked', entityType: 'student', entityId: id, before: { guardianId } });
    });
  }

  private async lockStudent(tx: Tx, id: string): Promise<StudentStatus> {
    const [row] = await tx.$queryRaw<{ status: StudentStatus }[]>`
      SELECT status FROM students WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw errors.notFound();
    return row.status;
  }

  /** Locks the section (and shares the year) so seat counts cannot change under us, then checks capacity. */
  private async lockSeats(tx: Tx, sectionId: string, wanted: number, overrideReason: string | undefined) {
    const [row] = await tx.$queryRaw<{ capacity: number; academic_year_id: string; year_status: string }[]>`
      SELECT s.capacity, s.academic_year_id, y.status AS year_status
      FROM sections s JOIN academic_years y ON y.id = s.academic_year_id
      WHERE s.id = ${sectionId}::uuid FOR UPDATE OF s FOR SHARE OF y`;
    if (!row) throw errors.notFound();
    if (row.year_status === 'CLOSED') throw errors.rule('YEAR_CLOSED', 'This academic year is closed and can no longer be changed.');
    const taken = await tx.enrollment.count({ where: { sectionId, status: 'ACTIVE' } });
    if (taken + wanted > row.capacity && !overrideReason) {
      throw errors.rule('SECTION_FULL', `This section has ${Math.max(row.capacity - taken, 0)} of ${row.capacity} seats free. Give a reason to go over capacity.`);
    }
    return { academicYearId: row.academic_year_id };
  }
}
