import { Inject, Injectable } from '@nestjs/common';
import type {
  DepartmentView, EmployeeView, SubjectView, TeachingAssignmentView,
  createDepartmentSchema, createEmployeeSchema, createSubjectSchema, createTeachingAssignmentSchema, updateEmployeeSchema, updateSubjectSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { nextNumber } from '../platform/application/numbering.js';
import { emit } from '../platform/events/outbox.js';
import { today } from '../iam/application/access.service.js';
import { assertAnotherAdminRemains } from '../iam/application/last-admin.js';

type In<S extends z.ZodType> = z.output<S>;
const day = (d: Date) => d.toISOString().slice(0, 10);

async function onUnique<T>(work: Promise<T>, code: string, message: string): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw errors.conflict(code, message);
    throw e;
  }
}

@Injectable()
export class StaffService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async listDepartments(): Promise<DepartmentView[]> {
    const rows = await this.db.department.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' }, include: { head: { include: { person: true } } } });
    return rows.map((d) => ({ id: d.id, name: d.name, kind: d.kind, head: d.head ? { id: d.head.id, name: [d.head.person.firstName, d.head.person.lastName].filter(Boolean).join(' ') } : null }));
  }

  async setHead(id: string, headId: string | null, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.department.findUnique({ where: { id }, select: { headId: true } });
      if (!before) throw errors.notFound();
      if (headId && !(await tx.employee.count({ where: { id: headId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) {
        throw errors.rule('NOT_ON_STAFF', 'Choose somebody who is still on the staff.');
      }
      await tx.department.update({ where: { id }, data: { headId, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'department.head_set', entityType: 'department', entityId: id, before, after: { headId } });
      return { id, headId };
    });
  }

  async updateEmployee(id: string, input: In<typeof updateEmployeeSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const e = await tx.employee.findUnique({ where: { id }, include: { person: true } });
      if (!e) throw errors.notFound();
      if (input.departmentId && !(await tx.department.count({ where: { id: input.departmentId } }))) throw errors.notFound();
      const { firstName, lastName, joinedOn, ...rest } = JSON.parse(JSON.stringify(input)) as In<typeof updateEmployeeSchema>;
      if (firstName !== undefined || lastName !== undefined) {
        await tx.person.update({ where: { id: e.personId }, data: { ...(firstName !== undefined ? { firstName } : {}), ...(lastName !== undefined ? { lastName } : {}), updatedBy: actor.userId } });
      }
      await tx.employee.update({ where: { id }, data: { ...(rest as object), ...(joinedOn ? { joinedOn: new Date(joinedOn) } : {}), updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'employee.updated', entityType: 'employee', entityId: id, after: { fields: Object.keys(input) } });
      return { id };
    });
  }

  createDepartment(input: In<typeof createDepartmentSchema>, actor: Actor) {
    return onUnique(
      this.db.$transaction(async (tx) => {
        const d = { ...(await tx.department.create({ data: { ...input, createdBy: actor.userId }, select: { id: true, name: true, kind: true } })), head: null };
        await audit(tx, actor, { action: 'department.created', entityType: 'department', entityId: d.id, after: input });
        return d;
      }),
      'NAME_TAKEN', 'That name is already in use.',
    );
  }

  async listEmployees(): Promise<EmployeeView[]> {
    const rows = await this.db.employee.findMany({ orderBy: { employeeCode: 'asc' }, include: { person: true, department: true } });
    return rows.map((e) => ({
      id: e.id, employeeCode: e.employeeCode, firstName: e.person.firstName, lastName: e.person.lastName,
      department: e.department.name, departmentId: e.departmentId, employment: e.employment, joinedOn: day(e.joinedOn), designation: e.designation, category: e.category, status: e.status,
    }));
  }

  createEmployee(input: In<typeof createEmployeeSchema>, actor: Actor) {
    return onUnique(
      this.db.$transaction(async (tx) => {
        if (!(await tx.department.findUnique({ where: { id: input.departmentId }, select: { id: true } }))) throw errors.notFound();
        const names = { firstName: input.firstName, lastName: input.lastName ?? null };
        let personId: string;
        if (input.userId) {
          const user = await tx.user.findUnique({ where: { id: input.userId }, select: { personId: true } });
          if (!user) throw errors.notFound();
          personId = user.personId;
          await tx.person.update({ where: { id: personId }, data: { ...names, updatedBy: actor.userId } });
        } else {
          personId = (await tx.person.create({ data: { ...names, createdBy: actor.userId } })).id;
        }
        const e = await tx.employee.create({
          data: {
            personId, employeeCode: await nextNumber(tx, 'employee', this.clock.now()),
            departmentId: input.departmentId, designation: input.designation, category: input.category,
            employment: input.employment, joinedOn: new Date(input.joinedOn), createdBy: actor.userId,
          },
        });
        await audit(tx, actor, { action: 'employee.created', entityType: 'employee', entityId: e.id, after: { employeeCode: e.employeeCode, ...(input.userId ? { userId: input.userId } : {}) } });
        return { id: e.id, employeeCode: e.employeeCode };
      }),
      'ALREADY_AN_EMPLOYEE', 'That user account already has a staff record.',
    );
  }

  /** Ends employment and staff access together. Roles held as a parent or student are not touched. */
  async exitEmployee(id: string, input: { exitedOn: string; reason: string }, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM employees WHERE id = ${id}::uuid FOR UPDATE`;
      const e = await tx.employee.findUnique({ where: { id }, include: { person: { include: { user: true } } } });
      if (!e) throw errors.notFound();
      if (e.status === 'EXITED') throw errors.rule('INVALID_TRANSITION', 'This employee has already left.');
      const [held, loans] = [
        await tx.assetAssignment.findMany({ where: { employeeId: id, returnedOn: null }, include: { asset: { include: { item: true } } }, take: 10 }),
        await tx.loan.findMany({ where: { borrowerId: e.personId, returnedOn: null }, include: { copy: { include: { title: true } } }, take: 10 }),
      ];
      if (held.length || loans.length) {
        const things = [...held.map((h) => `${h.asset.item.name} (${h.asset.assetTag})`), ...loans.map((l) => `${l.copy.title.title} (library)`)];
        throw errors.rule('EXIT_BLOCKED', `This person still has school property: ${things.join(', ')}. Record its return first.`);
      }
      const user = e.person.user;
      const now = this.clock.now();
      if (user) {
        await assertAnotherAdminRemains(tx, today(this.clock), { userId: user.id });
        await tx.userRole.deleteMany({ where: { userId: user.id, role: { key: { notIn: ['PARENT', 'STUDENT'] } } } });
        await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now, revokeReason: 'employee_exited' } });
        if ((await tx.userRole.count({ where: { userId: user.id } })) === 0) {
          await tx.user.update({ where: { id: user.id }, data: { status: 'DISABLED' } });
          await tx.authToken.updateMany({ where: { userId: user.id, consumedAt: null }, data: { consumedAt: now } });
        }
      }
      const exitedOn = new Date(input.exitedOn);
      await tx.teachingAssignment.deleteMany({ where: { employeeId: id, validFrom: { gt: exitedOn } } });
      await tx.teachingAssignment.updateMany({
        where: { employeeId: id, OR: [{ validUntil: null }, { validUntil: { gt: exitedOn } }] },
        data: { validUntil: exitedOn, updatedBy: actor.userId },
      });
      await tx.section.updateMany({ where: { classTeacherId: id }, data: { classTeacherId: null, updatedBy: actor.userId } });
      await tx.department.updateMany({ where: { headId: id }, data: { headId: null, updatedBy: actor.userId } });
      await tx.employee.update({ where: { id }, data: { status: 'EXITED', exitedOn, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'employee.exited', entityType: 'employee', entityId: id, before: { status: e.status }, after: { status: 'EXITED' }, reason: input.reason });
      return { id, status: 'EXITED' as const };
    });
  }

  async listSubjects(includeArchived = false): Promise<SubjectView[]> {
    const rows = await this.db.subject.findMany({ where: includeArchived ? {} : { archivedAt: null }, orderBy: { name: 'asc' } });
    return rows.map((x) => ({ id: x.id, code: x.code, name: x.name, kind: x.kind, archived: x.archivedAt !== null }));
  }

  async updateSubject(id: string, input: In<typeof updateSubjectSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.subject.count({ where: { id } }))) throw errors.notFound();
      await tx.subject.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.archived !== undefined ? { archivedAt: input.archived ? this.clock.now() : null } : {}),
          updatedBy: actor.userId,
        },
      });
      await audit(tx, actor, { action: 'subject.updated', entityType: 'subject', entityId: id, after: input });
      return { id };
    });
  }

  createSubject(input: In<typeof createSubjectSchema>, actor: Actor) {
    return onUnique(
      this.db.$transaction(async (tx) => {
        const s = { ...(await tx.subject.create({ data: { ...input, createdBy: actor.userId }, select: { id: true, code: true, name: true, kind: true } })), archived: false };
        await audit(tx, actor, { action: 'subject.created', entityType: 'subject', entityId: s.id, after: input });
        return s;
      }),
      'CODE_TAKEN', 'That subject code is already in use.',
    );
  }

  async listAssignments(): Promise<TeachingAssignmentView[]> {
    const rows = await this.db.teachingAssignment.findMany({
      orderBy: { id: 'asc' },
      include: { employee: { include: { person: true } }, subject: true, section: { include: { class: true } } },
    });
    return rows.map((a) => ({
      id: a.id,
      teacher: [a.employee.person.firstName, a.employee.person.lastName].filter(Boolean).join(' '),
      class: a.section.class.name, section: a.section.name, subject: a.subject.name,
      validFrom: day(a.validFrom), validUntil: a.validUntil ? day(a.validUntil) : null,
    }));
  }

  assign(input: In<typeof createTeachingAssignmentSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      // One at a time: a transaction is a single connection.
      const employee = await tx.employee.findUnique({ where: { id: input.employeeId } });
      const section = await tx.section.findUnique({ where: { id: input.sectionId }, include: { academicYear: true } });
      const subject = await tx.subject.findUnique({ where: { id: input.subjectId } });
      if (!employee || !section || !subject) throw errors.notFound();
      if (employee.status !== 'ACTIVE' || employee.category !== 'TEACHING') {
        throw errors.rule('EMPLOYEE_NOT_ELIGIBLE', 'Only active teaching staff can be assigned to a class.');
      }
      if (section.academicYear.status === 'CLOSED') throw errors.rule('YEAR_CLOSED', 'This academic year is closed and can no longer be changed.');
      const a = await tx.teachingAssignment.create({
        data: { ...input, validFrom: new Date(input.validFrom), createdBy: actor.userId },
      });
      await emit(tx, { type: 'teaching_assignment.created', aggregateType: 'teaching_assignment', aggregateId: a.id, payload: {} });
      await audit(tx, actor, { action: 'teaching_assignment.created', entityType: 'teaching_assignment', entityId: a.id, after: input });
      return { id: a.id };
    });
  }

  async end(id: string, validUntil: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const a = await tx.teachingAssignment.findUnique({ where: { id } });
      if (!a) throw errors.notFound();
      if (new Date(validUntil) < a.validFrom) throw errors.rule('DATE_BEFORE_START', 'An assignment cannot end before it starts.');
      await tx.teachingAssignment.update({ where: { id }, data: { validUntil: new Date(validUntil), updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'teaching_assignment.ended', entityType: 'teaching_assignment', entityId: id, after: { validUntil } });
      return { id, validUntil };
    });
  }
}
