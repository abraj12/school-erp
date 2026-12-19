import { Inject, Injectable } from '@nestjs/common';
import type { AcademicYearView, ClassView, SectionView } from '@erp/contracts';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Prisma, type AcademicYear, type AcademicYearStatus, type ClassStage } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';

const NEXT: Record<AcademicYearStatus, AcademicYearStatus | null> = {
  PLANNED: 'ACTIVE',
  ACTIVE: 'CLOSING',
  CLOSING: 'CLOSED',
  CLOSED: null,
};

const day = (d: Date) => d.toISOString().slice(0, 10);
const yearView = (y: AcademicYear): AcademicYearView => ({
  id: y.id,
  name: y.name,
  startsOn: day(y.startsOn),
  endsOn: day(y.endsOn),
  status: y.status,
});
const classSelect = { id: true, name: true, level: true, stage: true } as const;
const sectionSelect = {
  id: true,
  name: true,
  capacity: true,
  class: { select: { id: true, name: true } },
  classTeacher: { select: { id: true, person: { select: { firstName: true, lastName: true } } } },
  _count: { select: { enrollments: { where: { status: 'ACTIVE' as const } } } },
} as const;
const sectionView = ({ _count, classTeacher: ct, ...s }: { id: string; name: string; capacity: number; class: { id: string; name: string }; classTeacher: { id: string; person: { firstName: string; lastName: string | null } } | null; _count: { enrollments: number } }): SectionView => ({
  ...s,
  classTeacher: ct ? { id: ct.id, name: [ct.person.firstName, ct.person.lastName].filter(Boolean).join(' ') } : null,
  enrolled: _count.enrollments,
});

function isUniqueViolation(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}
async function orNameTaken<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (isUniqueViolation(e)) throw errors.conflict('NAME_TAKEN', 'That name is already in use.');
    throw e;
  }
}

@Injectable()
export class AcademicsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async listYears(): Promise<AcademicYearView[]> {
    return (await this.db.academicYear.findMany({ orderBy: { startsOn: 'desc' } })).map(yearView);
  }

  createYear(input: { name: string; startsOn: string; endsOn: string }, actor: Actor) {
    return orNameTaken(
      this.db.$transaction(async (tx) => {
        const y = await tx.academicYear.create({
          data: { name: input.name, startsOn: new Date(input.startsOn), endsOn: new Date(input.endsOn), createdBy: actor.userId },
        });
        await tx.sessionConfig.create({ data: { academicYearId: y.id, createdBy: actor.userId } });
        await audit(tx, actor, { action: 'academic_year.created', entityType: 'academic_year', entityId: y.id, after: input });
        return yearView(y);
      }),
    );
  }

  async transitionYear(id: string, to: AcademicYearStatus, actor: Actor): Promise<AcademicYearView> {
    try {
      return await this.db.$transaction(async (tx) => {
        const from = await this.lockYear(tx, id);
        if (NEXT[from] !== to) {
          throw errors.rule('INVALID_TRANSITION', `An academic year that is ${from} cannot become ${to}.`);
        }
        const y = await tx.academicYear.update({ where: { id }, data: { status: to, updatedBy: actor.userId } });
        await audit(tx, actor, { action: 'academic_year.transitioned', entityType: 'academic_year', entityId: id, before: { status: from }, after: { status: to } });
        return yearView(y);
      });
    } catch (e) {
      // The partial unique index is what guarantees a single active year, including under concurrency.
      if (to === 'ACTIVE' && isUniqueViolation(e)) {
        throw errors.conflict('ACTIVE_YEAR_EXISTS', 'Another academic year is already active. Close it first.');
      }
      throw e;
    }
  }

  /**
   * Copies the shape of one year into another: the sections (without teachers or students) and the subjects each
   * class studies. Anything already in the target is left alone, so it is safe to run twice.
   */
  async cloneYear(targetId: string, fromId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (targetId === fromId) throw errors.rule('SAME_YEAR', 'Choose a different year to copy from.');
      await this.assertOpen(tx, targetId);
      if (!(await tx.academicYear.findUnique({ where: { id: fromId }, select: { id: true } }))) throw errors.notFound();
      const [sections, subjects] = await Promise.all([
        tx.section.findMany({ where: { academicYearId: fromId }, select: { classId: true, name: true, capacity: true } }),
        tx.classSubject.findMany({ where: { academicYearId: fromId }, select: { classId: true, subjectId: true } }),
      ]);
      const made = await tx.section.createMany({
        data: sections.map((x) => ({ ...x, academicYearId: targetId, createdBy: actor.userId })),
        skipDuplicates: true,
      });
      const madeSubjects = await tx.classSubject.createMany({
        data: subjects.map((x) => ({ ...x, academicYearId: targetId, createdBy: actor.userId })),
        skipDuplicates: true,
      });
      const result = {
        sectionsCopied: made.count,
        subjectsCopied: madeSubjects.count,
        skipped: sections.length - made.count + (subjects.length - madeSubjects.count),
      };
      await audit(tx, actor, { action: 'academic_year.cloned', entityType: 'academic_year', entityId: targetId, after: { fromId, ...result } });
      return result;
    });
  }

  /** What is still open before a year can sensibly be closed. It informs; it does not block. */
  async closeChecklist(id: string) {
    if (!(await this.db.academicYear.findUnique({ where: { id }, select: { id: true } }))) throw errors.notFound();
    const [unpromoted, unpaidInvoices] = await Promise.all([
      this.db.enrollment.count({ where: { academicYearId: id, status: 'ACTIVE' } }),
      this.db.invoice.count({ where: { academicYearId: id, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } } }),
    ]);
    const items = [
      { key: 'unpromoted', label: 'Students still in this year who have not been promoted or left', open: unpromoted },
      { key: 'unpaidInvoices', label: 'Invoices for this year that are not fully paid', open: unpaidInvoices },
    ];
    return { items, ready: items.every((i) => i.open === 0) };
  }

  async listClasses(): Promise<ClassView[]> {
    return this.db.schoolClass.findMany({ where: { archivedAt: null }, orderBy: [{ level: 'asc' }, { name: 'asc' }], select: classSelect });
  }

  createClass(input: { name: string; level: number; stage: ClassStage }, actor: Actor) {
    return orNameTaken(
      this.db.$transaction(async (tx) => {
        const c = await tx.schoolClass.create({ data: { ...input, createdBy: actor.userId }, select: classSelect });
        await audit(tx, actor, { action: 'class.created', entityType: 'class', entityId: c.id, after: input });
        return c;
      }),
    );
  }

  updateClass(id: string, input: { name?: string | undefined; level?: number | undefined; stage?: ClassStage | undefined }, actor: Actor) {
    return orNameTaken(
      this.db.$transaction(async (tx) => {
        const before = await tx.schoolClass.findUnique({ where: { id }, select: classSelect });
        if (!before) throw errors.notFound();
        const data = JSON.parse(JSON.stringify(input)) as { name?: string; level?: number; stage?: ClassStage };
        const c = await tx.schoolClass.update({ where: { id }, data: { ...data, updatedBy: actor.userId }, select: classSelect });
        await audit(tx, actor, { action: 'class.updated', entityType: 'class', entityId: id, before, after: c });
        return c;
      }),
    );
  }

  async listSections(academicYearId: string): Promise<SectionView[]> {
    const rows = await this.db.section.findMany({
      where: { academicYearId },
      orderBy: [{ class: { level: 'asc' } }, { name: 'asc' }],
      select: sectionSelect,
    });
    return rows.map(sectionView);
  }

  createSection(input: { academicYearId: string; classId: string; name: string; capacity: number }, actor: Actor) {
    return orNameTaken(
      this.db.$transaction(async (tx) => {
        await this.assertOpen(tx, input.academicYearId);
        if (!(await tx.schoolClass.findUnique({ where: { id: input.classId }, select: { id: true } }))) throw errors.notFound();
        const s = await tx.section.create({ data: { ...input, createdBy: actor.userId }, select: sectionSelect });
        await audit(tx, actor, { action: 'section.created', entityType: 'section', entityId: s.id, after: input });
        return sectionView(s);
      }),
    );
  }

  updateSection(id: string, input: { name?: string | undefined; capacity?: number | undefined; classTeacherId?: string | null | undefined }, actor: Actor) {
    return orNameTaken(
      this.db.$transaction(async (tx) => {
        const before = await tx.section.findUnique({ where: { id } });
        if (!before) throw errors.notFound();
        await this.assertOpen(tx, before.academicYearId);
        const data = JSON.parse(JSON.stringify(input)) as { name?: string; capacity?: number; classTeacherId?: string | null };
        if (data.classTeacherId && !(await tx.employee.count({ where: { id: data.classTeacherId, category: 'TEACHING', status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) {
          throw errors.rule('NOT_A_TEACHER', 'Choose a member of the teaching staff who is still at the school.');
        }
        const s = await tx.section.update({ where: { id }, data: { ...data, updatedBy: actor.userId }, select: sectionSelect });
        await audit(tx, actor, { action: 'section.updated', entityType: 'section', entityId: id, before: { name: before.name, capacity: before.capacity }, after: data });
        return sectionView(s);
      }),
    );
  }

  /** Numbers the students now in a section 1, 2, 3 in alphabetical order, replacing any earlier numbering. */
  async assignRollNumbers(id: string, actor: Actor): Promise<{ numbered: number }> {
    return this.db.$transaction(async (tx) => {
      const s = await tx.section.findUnique({ where: { id } });
      if (!s) throw errors.notFound();
      await this.assertOpen(tx, s.academicYearId);
      const rows = await tx.enrollment.findMany({
        where: { sectionId: id, status: 'ACTIVE' },
        select: { id: true },
        orderBy: [{ student: { person: { firstName: 'asc' } } }, { student: { person: { lastName: 'asc' } } }, { id: 'asc' }],
      });
      for (const [i, e] of rows.entries()) await tx.enrollment.update({ where: { id: e.id }, data: { rollNo: i + 1, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'section.roll_numbers_assigned', entityType: 'section', entityId: id, after: { students: rows.length } });
      return { numbered: rows.length };
    });
  }

  async deleteSection(id: string, actor: Actor): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const s = await tx.section.findUnique({ where: { id } });
      if (!s) throw errors.notFound();
      await this.assertOpen(tx, s.academicYearId);
      if (await tx.enrollment.count({ where: { sectionId: id } })) {
        throw errors.conflict('SECTION_IN_USE', 'Students have been enrolled in this section, so it cannot be deleted.');
      }
      await tx.section.delete({ where: { id } });
      await audit(tx, actor, { action: 'section.deleted', entityType: 'section', entityId: id, before: { name: s.name } });
    });
  }

  /** Locks the year row so a concurrent close waits for, or is seen by, this transaction. */
  private async lockYear(tx: Tx, id: string): Promise<AcademicYearStatus> {
    const [row] = await tx.$queryRaw<{ status: AcademicYearStatus }[]>`
      SELECT status FROM academic_years WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw errors.notFound();
    return row.status;
  }

  private async assertOpen(tx: Tx, yearId: string) {
    if ((await this.lockYear(tx, yearId)) === 'CLOSED') {
      throw errors.rule('YEAR_CLOSED', 'This academic year is closed and can no longer be changed.');
    }
  }
}
