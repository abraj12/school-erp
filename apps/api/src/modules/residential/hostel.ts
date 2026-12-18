import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  assignBedSchema, bedSchema, hostelApplicationSchema, hostelDecisionSchema, hostelInspectionSchema, hostelLeaveSchema, hostelSchema, hostelVisitorSchema, openRollCallSchema, submitRollCallSchema, wardenSchema,
  type BedView, type ChildHostel, type HostelInspectionView, type HostelLeaveView, type HostelOptions, type HostelView, type HostelVisitorView, type ResidentView, type RollCallView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { fullName, isUniqueViolation, list, myEmployee, peopleWith } from '../operations/shared.js';
import { emit } from '../platform/events/outbox.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class Hostels {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  private today() {
    return new Date(istDate(this.clock.now()));
  }

  /** Which hostels the caller may work in: all of them with hostels.manage, otherwise the ones they are a warden of. */
  private scope(auth: AuthContext): Prisma.HostelWhereInput {
    return auth.permissions.has('hostels.manage') ? {} : { hostelWardenHostel: { some: { employee: { personId: auth.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } } } };
  }

  private async assertHostel(tx: Db | Tx, id: string, auth: AuthContext) {
    if (!(await tx.hostel.count({ where: { id, ...this.scope(auth) } }))) throw errors.notFound();
  }

  private async admission(tx: Db | Tx, id: string, auth: AuthContext) {
    const a = await tx.hostelAdmission.findFirst({ where: { id, hostel: this.scope(auth) } });
    if (!a) throw errors.notFound();
    return a;
  }

  async all(auth: AuthContext): Promise<HostelView[]> {
    const rows = await this.db.hostel.findMany({ where: this.scope(auth), orderBy: { name: 'asc' }, include: { _count: { select: { bedHostel: true, hostelAdmissionHostel: { where: { status: 'ACTIVE' } } } } } });
    return rows.map((h) => ({ id: h.id, name: h.name, beds: h._count.bedHostel, residents: h._count.hostelAdmissionHostel }));
  }

  async options(): Promise<HostelOptions> {
    const students = await this.db.student.findMany({ where: { status: 'ACTIVE' }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    const staff = await this.db.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] } }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    const years = await this.db.academicYear.findMany({ where: { status: { not: 'CLOSED' } }, orderBy: { startsOn: 'asc' } });
    return { students: students.map((s) => ({ id: s.id, name: `${fullName(s.person)} (${s.admissionNo})` })), staff: staff.map((e) => ({ id: e.id, name: fullName(e.person) })), academicYears: years.map((y) => ({ id: y.id, name: y.name })) };
  }

  async create(name: string, actor: Actor) {
    try {
      return await this.db.hostel.create({ data: { name, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('HOSTEL_EXISTS', 'A hostel with this name already exists.');
      throw e;
    }
  }

  async addWarden(hostelId: string, employeeId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.hostel.count({ where: { id: hostelId } })) || !(await tx.employee.count({ where: { id: employeeId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) throw errors.notFound();
      await tx.hostelWarden.upsert({ where: { hostelId_employeeId: { hostelId, employeeId } }, create: { hostelId, employeeId, createdBy: actor.userId }, update: {} });
      await audit(tx, actor, { action: 'hostel.warden_assigned', entityType: 'hostel', entityId: hostelId, after: { employeeId } });
      return { hostelId, employeeId };
    });
  }

  async beds(hostelId: string, auth: AuthContext): Promise<BedView[]> {
    await this.assertHostel(this.db, hostelId, auth);
    const today = this.today();
    const rows = await this.db.bed.findMany({ where: { hostelId, inService: true }, orderBy: [{ room: 'asc' }, { code: 'asc' }], include: { bedAllocationBed: { where: { OR: [{ untilDate: null }, { untilDate: { gt: today } }] } } } });
    return rows.map((b) => ({ id: b.id, label: `${b.room} / ${b.code}`, free: b.bedAllocationBed.length === 0 }));
  }

  async addBed(hostelId: string, input: In<typeof bedSchema>, auth: AuthContext) {
    await this.assertHostel(this.db, hostelId, auth);
    try {
      return await this.db.bed.create({ data: { hostelId, ...input, createdBy: auth.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('BED_EXISTS', 'That bed is already on the list.');
      throw e;
    }
  }

  async apply(input: In<typeof hostelApplicationSchema>, auth: AuthContext) {
    await this.assertHostel(this.db, input.hostelId, auth);
    if (!(await this.db.student.count({ where: { id: input.studentId, status: 'ACTIVE' } })) || !(await this.db.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
    try {
      return await this.db.hostelAdmission.create({ data: { ...input, createdBy: auth.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('ALREADY_APPLIED', 'This child already has a hostel place or an application for that year.');
      throw e;
    }
  }

  async waiting() {
    const rows = await this.db.hostelAdmission.findMany({ where: { status: 'APPLIED' }, orderBy: { id: 'asc' }, include: { student: { include: { person: true } }, hostel: true } });
    return rows.map((a) => ({ id: a.id, student: fullName(a.student.person), hostel: a.hostel.name }));
  }

  async decide(id: string, approve: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const status = approve ? 'APPROVED' as const : 'REJECTED' as const;
      const r = await tx.hostelAdmission.updateMany({ where: { id, status: 'APPLIED' }, data: { status, updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.hostelAdmission.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('ALREADY_DECIDED', 'This application has already been decided.');
      }
      await audit(tx, actor, { action: `hostel_admission.${status.toLowerCase()}`, entityType: 'hostel_admission', entityId: id });
      return { id, status };
    });
  }

  async residents(hostelId: string, auth: AuthContext): Promise<ResidentView[]> {
    await this.assertHostel(this.db, hostelId, auth);
    const rows = await this.db.hostelAdmission.findMany({
      where: { hostelId, status: { in: ['APPLIED', 'APPROVED', 'ACTIVE'] } },
      orderBy: { student: { person: { firstName: 'asc' } } },
      include: { student: { include: { person: true } }, bedAllocationAdmission: { where: { untilDate: null }, include: { bed: true } } },
    });
    return rows.map((a) => {
      const b = a.bedAllocationAdmission[0]?.bed;
      return { id: a.id, student: fullName(a.student.person), status: a.status, bed: b ? `${b.room} / ${b.code}` : null, consent: a.consentAt !== null };
    });
  }

  async assignBed(id: string, input: In<typeof assignBedSchema>, auth: AuthContext) {
    return this.db.$transaction(async (tx) => {
      const found = await this.admission(tx, id, auth);
      // Bed first, then admission: both checks below are stable for the rest of the transaction.
      await tx.$executeRaw`SELECT 1 FROM beds WHERE id = ${input.bedId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT 1 FROM hostel_admissions WHERE id = ${id}::uuid FOR UPDATE`;
      if (found.status !== 'APPROVED' && found.status !== 'ACTIVE') throw errors.rule('INVALID_TRANSITION', 'A bed can be given once the Principal has approved the place.');
      if (!(await tx.bed.count({ where: { id: input.bedId, hostelId: found.hostelId, inService: true } }))) throw errors.notFound();
      const from = new Date(input.from);
      const open = { OR: [{ untilDate: null }, { untilDate: { gt: from } }] };
      if (await tx.bedAllocation.count({ where: { bedId: input.bedId, ...open } })) throw errors.conflict('BED_TAKEN', 'That bed has just been given to another child. Choose another.');
      if (await tx.bedAllocation.count({ where: { admissionId: id, ...open } })) throw errors.rule('ALREADY_HAS_BED', 'This child already has a bed.');
      await tx.bedAllocation.create({ data: { admissionId: id, bedId: input.bedId, fromDate: from, createdBy: auth.userId } });
      return { id };
    });
  }

  async checkIn(id: string, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM hostel_admissions WHERE id = ${id}::uuid FOR UPDATE`;
      const a = await this.admission(tx, id, auth);
      if (a.status !== 'APPROVED') throw errors.rule('INVALID_TRANSITION', 'Only an approved place can be checked in to.');
      if (!a.consentAt) throw errors.rule('CONSENT_REQUIRED', 'A parent has to give consent in the parent portal before this child can move in.');
      if (!(await tx.bedAllocation.count({ where: { admissionId: id, untilDate: null } }))) throw errors.rule('BED_REQUIRED', 'Give the child a bed before checking them in.');
      await tx.hostelAdmission.update({ where: { id }, data: { status: 'ACTIVE', checkedInOn: this.today(), updatedBy: auth.userId } });
      await audit(tx, actor, { action: 'hostel_admission.checked_in', entityType: 'hostel_admission', entityId: id });
      return { id, status: 'ACTIVE' as const };
    });
  }

  async checkOut(id: string, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await this.admission(tx, id, auth);
      const r = await tx.hostelAdmission.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'CHECKED_OUT', checkedOutOn: this.today(), updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This child is not living in the hostel at the moment.');
      // An allocation that began today ends today: an empty range, which frees the bed immediately.
      await tx.bedAllocation.updateMany({ where: { admissionId: id, untilDate: null }, data: { untilDate: this.today(), updatedBy: auth.userId } });
      await audit(tx, actor, { action: 'hostel_admission.checked_out', entityType: 'hostel_admission', entityId: id });
      return { id, status: 'CHECKED_OUT' as const };
    });
  }

  async openRollCall(hostelId: string, input: In<typeof openRollCallSchema>, auth: AuthContext): Promise<RollCallView> {
    await this.assertHostel(this.db, hostelId, auth);
    const date = new Date(input.date);
    const rc = await this.db.rollCall.upsert({ where: { hostelId_date_slot: { hostelId, date, slot: input.slot } }, create: { hostelId, date, slot: input.slot, createdBy: auth.userId }, update: {} });
    const residents = await this.db.hostelAdmission.findMany({ where: { hostelId, status: 'ACTIVE' }, orderBy: { student: { person: { firstName: 'asc' } } }, include: { student: { include: { person: true } } } });
    const away = await this.db.hostelLeave.findMany({ where: { status: 'OUT', admissionId: { in: residents.map((a) => a.id) } }, select: { admissionId: true, kind: true } });
    const expected = new Map(away.map((l) => [l.admissionId, l.kind === 'HOME_LEAVE' ? 'ON_LEAVE' as const : 'OUTING' as const]));
    return { id: rc.id, status: rc.status, residents: residents.map((a) => ({ admissionId: a.id, student: fullName(a.student.person), expected: expected.get(a.id) ?? null })) };
  }

  async submitRollCall(id: string, input: In<typeof submitRollCallSchema>, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM hostel_roll_calls WHERE id = ${id}::uuid FOR UPDATE`;
      const rc = await tx.rollCall.findFirst({ where: { id, hostel: this.scope(auth) } });
      if (!rc) throw errors.notFound();
      if (rc.status !== 'OPEN') throw errors.rule('INVALID_TRANSITION', 'This roll call has already been submitted. If a child is missing, phone the Principal now.');
      const residents = new Set((await tx.hostelAdmission.findMany({ where: { hostelId: rc.hostelId, status: 'ACTIVE' }, select: { id: true } })).map((a) => a.id));
      const given = new Set(input.records.map((r) => r.admissionId));
      if (given.size !== input.records.length || given.size !== residents.size || [...given].some((x) => !residents.has(x))) throw errors.rule('ROLL_CALL_INCOMPLETE', 'Mark every child who lives here, once each.');
      await tx.rollCallRecord.createMany({ data: input.records.map((r) => ({ rollCallId: id, ...r, createdBy: auth.userId })) });
      await tx.rollCall.update({ where: { id }, data: { status: 'SUBMITTED', updatedBy: auth.userId } });
      const missing = input.records.filter((r) => r.status === 'MISSING').length;
      if (missing) await emit(tx, { type: 'hostel.residents_missing', aggregateType: 'hostel_roll_call', aggregateId: id, payload: {} });
      await audit(tx, actor, { action: 'hostel_roll_call.submitted', entityType: 'hostel_roll_call', entityId: id, after: { missing } });
      return { id, status: 'SUBMITTED' as const, missing };
    });
  }

  /** Moves a resident to another bed of the same hostel from a date. The old bed is free from that date. */
  async transfer(id: string, input: In<typeof assignBedSchema>, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM beds WHERE id = ${input.bedId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT 1 FROM hostel_admissions WHERE id = ${id}::uuid FOR UPDATE`;
      const found = await this.admission(tx, id, auth);
      if (found.status !== 'ACTIVE') throw errors.rule('INVALID_TRANSITION', 'Only a child who lives in the hostel can be moved to another bed.');
      if (!(await tx.bed.count({ where: { id: input.bedId, hostelId: found.hostelId, inService: true } }))) throw errors.notFound();
      const from = new Date(input.from);
      const current = await tx.bedAllocation.findFirst({ where: { admissionId: id, untilDate: null } });
      if (!current) throw errors.rule('BED_REQUIRED', 'This child has no bed to move from.');
      if (current.bedId === input.bedId) throw errors.rule('ALREADY_IN_BED', 'This child is already in that bed.');
      if (from < current.fromDate) throw errors.rule('BEFORE_ALLOCATION', 'The move cannot be dated before the child got their present bed.');
      if (await tx.bedAllocation.count({ where: { bedId: input.bedId, OR: [{ untilDate: null }, { untilDate: { gt: from } }] } })) throw errors.conflict('BED_TAKEN', 'That bed is taken. Choose another.');
      await tx.bedAllocation.update({ where: { id: current.id }, data: { untilDate: from, updatedBy: actor.userId } });
      await tx.bedAllocation.create({ data: { admissionId: id, bedId: input.bedId, fromDate: from, createdBy: actor.userId } });
      await audit(tx, actor, { action: 'hostel_admission.bed_changed', entityType: 'hostel_admission', entityId: id, before: { bedId: current.bedId }, after: { bedId: input.bedId, from: input.from } });
      return { id };
    });
  }

  // ---- outings and home leave

  private leaveView(l: { id: string; admissionId: string; kind: 'OUTING' | 'HOME_LEAVE'; fromAt: Date; untilAt: Date; destination: string; reason: string; status: HostelLeaveView['status']; admission: { student: { person: { firstName: string; lastName: string | null } } } }): HostelLeaveView {
    return {
      id: l.id, admissionId: l.admissionId, student: fullName(l.admission.student.person), kind: l.kind, fromAt: l.fromAt.toISOString(), untilAt: l.untilAt.toISOString(),
      destination: l.destination, reason: l.reason, status: l.status, overdue: l.status === 'OUT' && l.untilAt < this.clock.now(),
    };
  }

  /** The warden asks on a child's behalf; the parent has to agree. A parent's own request is agreed already. */
  async requestLeave(admissionId: string, input: In<typeof hostelLeaveSchema>, by: 'warden' | 'parent', auth: AuthContext) {
    const a = by === 'warden' ? await this.admission(this.db, admissionId, auth) : await this.linkedAdmission(admissionId, auth.personId);
    if (a.status !== 'ACTIVE') throw errors.rule('INVALID_TRANSITION', 'Only a child who lives in the hostel can go on leave.');
    return this.db.hostelLeave.create({
      data: { admissionId, kind: input.kind, fromAt: new Date(input.fromAt), untilAt: new Date(input.untilAt), destination: input.destination, reason: input.reason, status: by === 'parent' ? 'APPROVED' : 'REQUESTED', createdBy: auth.userId },
      select: { id: true },
    });
  }

  async decideLeave(id: string, approve: boolean, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const l = await tx.hostelLeave.findFirst({ where: { id, admission: { student: { guardians: { some: { portalAccess: true, guardian: { personId: auth.personId } } } } } } });
      if (!l) throw errors.notFound();
      const status = approve ? 'APPROVED' as const : 'REJECTED' as const;
      const r = await tx.hostelLeave.updateMany({ where: { id, status: 'REQUESTED' }, data: { status, updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('ALREADY_DECIDED', 'This leave has already been decided.');
      await audit(tx, actor, { action: `hostel_leave.${status.toLowerCase()}`, entityType: 'hostel_leave', entityId: id });
      return { id, status };
    });
  }

  async moveLeave(id: string, step: 'out' | 'back', auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const l = await tx.hostelLeave.findFirst({ where: { id, admission: { hostel: this.scope(auth) } } });
      if (!l) throw errors.notFound();
      const [from, to] = step === 'out' ? ['APPROVED', 'OUT'] as const : ['OUT', 'BACK'] as const;
      if (l.status !== from) throw errors.rule('INVALID_TRANSITION', step === 'out' ? 'This leave has not been agreed by the parent, or has been used.' : 'This child is not out on a leave.');
      const now = this.clock.now();
      if (step === 'out' && now < l.fromAt) throw errors.rule('LEAVE_NOT_STARTED', 'The leave has not begun yet.');
      await tx.hostelLeave.update({ where: { id }, data: { status: to, ...(step === 'out' ? { outAt: now } : { backAt: now }), updatedBy: auth.userId } });
      await audit(tx, actor, { action: `hostel_leave.${step}`, entityType: 'hostel_leave', entityId: id });
      return { id, status: to };
    });
  }

  async leaves(hostelId: string, auth: AuthContext): Promise<HostelLeaveView[]> {
    await this.assertHostel(this.db, hostelId, auth);
    const rows = await this.db.hostelLeave.findMany({ where: { admission: { hostelId } }, orderBy: { id: 'desc' }, take: 200, include: { admission: { include: { student: { include: { person: true } } } } } });
    return rows.map((l) => this.leaveView(l));
  }

  async leavesOfChild(personId: string, studentId: string): Promise<HostelLeaveView[]> {
    if (!(await this.db.studentGuardian.count({ where: { studentId, portalAccess: true, guardian: { personId } } }))) throw errors.notFound();
    const rows = await this.db.hostelLeave.findMany({ where: { admission: { studentId } }, orderBy: { id: 'desc' }, take: 100, include: { admission: { include: { student: { include: { person: true } } } } } });
    return rows.map((l) => this.leaveView(l));
  }

  // ---- inspections

  async inspect(hostelId: string, input: In<typeof hostelInspectionSchema>, auth: AuthContext) {
    const hostel = await this.db.hostel.findFirst({ where: { id: hostelId, ...this.scope(auth) } });
    if (!hostel) throw errors.notFound();
    const me = await myEmployee(this.db, auth.personId);
    const row = await this.db.hostelInspection.create({
      data: { hostelId, inspectedOn: new Date(input.date), area: input.area, cleanliness: input.cleanliness, safety: input.safety, maintenance: input.maintenance, notes: input.notes ?? null, inspectorId: me.id, createdBy: auth.userId },
      select: { id: true },
    });
    if (Math.min(input.cleanliness, input.safety, input.maintenance) <= 2) {
      for (const personId of await peopleWith(this.db, this.today(), ['hostels.manage'])) {
        await this.notifications.notify({
          eventKey: 'hostel.inspection_poor', personId, dedupeKey: `hostel.inspection_poor:${row.id}:${personId}`, channels: ['EMAIL'],
          title: `${hostel.name} inspection needs attention`, body: `${input.area} in ${hostel.name} scored poorly in an inspection on ${input.date}. Please read it under Hostels.`,
        });
      }
    }
    return row;
  }

  async inspections(hostelId: string, auth: AuthContext): Promise<HostelInspectionView[]> {
    await this.assertHostel(this.db, hostelId, auth);
    const rows = await this.db.hostelInspection.findMany({ where: { hostelId }, orderBy: [{ inspectedOn: 'desc' }, { id: 'desc' }], take: 100 });
    const staff = await this.db.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.inspectorId))] } }, include: { person: true } });
    const names = new Map(staff.map((e) => [e.id, fullName(e.person)]));
    return rows.map((r) => ({
      id: r.id, date: r.inspectedOn.toISOString().slice(0, 10), area: r.area, cleanliness: r.cleanliness, safety: r.safety, maintenance: r.maintenance, notes: r.notes,
      inspector: names.get(r.inspectorId) ?? '', needsAttention: Math.min(r.cleanliness, r.safety, r.maintenance) <= 2,
    }));
  }

  async visitors(id: string, auth: AuthContext): Promise<HostelVisitorView[]> {
    await this.admission(this.db, id, auth);
    const rows = await this.db.hostelVisitorAllow.findMany({ where: { admissionId: id }, orderBy: { id: 'asc' } });
    return rows.map((v) => ({ id: v.id, name: v.name, relation: v.relation, phone: v.phone }));
  }

  // ---- parents

  private async linkedAdmission(id: string, personId: string) {
    const a = await this.db.hostelAdmission.findFirst({ where: { id, student: { guardians: { some: { portalAccess: true, guardian: { personId } } } } } });
    if (!a) throw errors.notFound();
    return a;
  }

  async forChild(personId: string, studentId: string): Promise<{ items: ChildHostel[] }> {
    if (!(await this.db.studentGuardian.count({ where: { studentId, portalAccess: true, guardian: { personId } } }))) throw errors.notFound();
    const rows = await this.db.hostelAdmission.findMany({ where: { studentId, status: { in: ['APPLIED', 'APPROVED', 'ACTIVE'] } }, include: { hostel: true, hostelVisitorAllowAdmission: { orderBy: { id: 'asc' } } } });
    return { items: rows.map((a) => ({ id: a.id, hostel: a.hostel.name, status: a.status, consent: a.consentAt !== null, visitors: a.hostelVisitorAllowAdmission.map((v) => ({ id: v.id, name: v.name, relation: v.relation, phone: v.phone })) })) };
  }

  async consent(id: string, auth: AuthContext, actor: Actor) {
    const a = await this.linkedAdmission(id, auth.personId);
    if (a.status !== 'APPROVED') throw errors.rule('INVALID_TRANSITION', 'Consent can be given once the school has approved the place.');
    await this.db.$transaction(async (tx) => {
      await tx.hostelAdmission.update({ where: { id }, data: { consentAt: this.clock.now(), consentBy: auth.userId } });
      await audit(tx, actor, { action: 'hostel_admission.consent', entityType: 'hostel_admission', entityId: id });
    });
    return { id, consent: true };
  }

  async addVisitor(id: string, input: In<typeof hostelVisitorSchema>, auth: AuthContext) {
    await this.linkedAdmission(id, auth.personId);
    return this.db.hostelVisitorAllow.create({ data: { admissionId: id, ...input, createdBy: auth.userId }, select: { id: true } });
  }
}

@Controller()
export class HostelController {
  constructor(private readonly hostels: Hostels) {}

  /** Lists only the hostels the caller is a warden of, unless they manage all of them. */
  @RequirePermission('hostels.operate')
  @Get('hostels')
  async all(@Auth() ctx: AuthContext) {
    return list(await this.hostels.all(ctx));
  }

  @RequirePermission('hostels.operate')
  @Get('hostel-options')
  options() {
    return this.hostels.options();
  }

  @RequirePermission('hostels.manage')
  @Post('hostels')
  create(@Body(new Valid(hostelSchema)) b: In<typeof hostelSchema>, @CurrentActor() actor: Actor) {
    return this.hostels.create(b.name, actor);
  }

  @RequirePermission('hostels.manage')
  @Post('hostels/:id/wardens')
  addWarden(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(wardenSchema)) b: In<typeof wardenSchema>, @CurrentActor() actor: Actor) {
    return this.hostels.addWarden(id, b.employeeId, actor);
  }

  @RequirePermission('hostels.operate')
  @Get('hostels/:id/beds')
  async beds(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.hostels.beds(id, ctx));
  }

  @RequirePermission('hostels.operate')
  @Post('hostels/:id/beds')
  addBed(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(bedSchema)) b: In<typeof bedSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.addBed(id, b, ctx);
  }

  @RequirePermission('hostels.operate')
  @Get('hostels/:id/residents')
  async residents(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.hostels.residents(id, ctx));
  }

  @RequirePermission('hostels.operate')
  @Post('hostels/:id/roll-calls')
  openRollCall(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(openRollCallSchema)) b: In<typeof openRollCallSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.openRollCall(id, b, ctx);
  }

  @RequirePermission('hostels.operate')
  @Post('roll-calls/:id/submit')
  @HttpCode(200)
  submitRollCall(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(submitRollCallSchema)) b: In<typeof submitRollCallSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.submitRollCall(id, b, ctx, actor);
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-admissions')
  apply(@Body(new Valid(hostelApplicationSchema)) b: In<typeof hostelApplicationSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.apply(b, ctx);
  }

  @RequirePermission('hostel_admissions.approve')
  @Get('hostel-admissions/waiting')
  async waiting() {
    return list(await this.hostels.waiting());
  }

  @RequirePermission('hostel_admissions.approve')
  @Post('hostel-admissions/:id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(hostelDecisionSchema)) b: In<typeof hostelDecisionSchema>, @CurrentActor() actor: Actor) {
    return this.hostels.decide(id, b.approve, actor);
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-admissions/:id/bed')
  @HttpCode(200)
  assignBed(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(assignBedSchema)) b: In<typeof assignBedSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.assignBed(id, b, ctx);
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-admissions/:id/check-in')
  @HttpCode(200)
  checkIn(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.checkIn(id, ctx, actor);
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-admissions/:id/check-out')
  @HttpCode(200)
  checkOut(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.checkOut(id, ctx, actor);
  }

  @RequirePermission('hostels.operate')
  @Get('hostel-admissions/:id/visitors')
  async visitors(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.hostels.visitors(id, ctx));
  }

  @RequirePermission('hostels.operate')
  @Post('hostels/:id/inspections')
  inspect(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(hostelInspectionSchema)) b: In<typeof hostelInspectionSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.inspect(id, b, ctx);
  }

  @RequirePermission('hostels.operate')
  @Get('hostels/:id/inspections')
  async inspections(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.hostels.inspections(id, ctx));
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-admissions/:id/transfer')
  @HttpCode(200)
  transfer(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(assignBedSchema)) b: In<typeof assignBedSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.transfer(id, b, ctx, actor);
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-admissions/:id/leaves')
  askLeave(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(hostelLeaveSchema)) b: In<typeof hostelLeaveSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.requestLeave(id, b, 'warden', ctx);
  }

  @RequirePermission('hostels.operate')
  @Get('hostels/:id/leaves')
  async leaves(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.hostels.leaves(id, ctx));
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-leaves/:id/out')
  @HttpCode(200)
  leaveOut(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.moveLeave(id, 'out', ctx, actor);
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-leaves/:id/back')
  @HttpCode(200)
  leaveBack(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.moveLeave(id, 'back', ctx, actor);
  }

  @Authenticated()
  @Post('me/hostel-admissions/:id/leaves')
  parentLeave(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(hostelLeaveSchema)) b: In<typeof hostelLeaveSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.requestLeave(id, b, 'parent', ctx);
  }

  @Authenticated()
  @Post('me/hostel-leaves/:id/decision')
  @HttpCode(200)
  decideLeave(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(hostelDecisionSchema)) b: In<typeof hostelDecisionSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.decideLeave(id, b.approve, ctx, actor);
  }

  @Authenticated()
  @Get('me/children/:id/hostel-leaves')
  async childLeaves(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.hostels.leavesOfChild(ctx.personId, id));
  }

  /** The /me routes are limited to children the caller is linked to with portal access. */
  @Authenticated()
  @Get('me/children/:id/hostel')
  forChild(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.hostels.forChild(ctx.personId, id);
  }

  @Authenticated()
  @Post('me/hostel-admissions/:id/consent')
  @HttpCode(200)
  consent(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.hostels.consent(id, ctx, actor);
  }

  @Authenticated()
  @Post('me/hostel-admissions/:id/visitors')
  addVisitor(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(hostelVisitorSchema)) b: In<typeof hostelVisitorSchema>, @Auth() ctx: AuthContext) {
    return this.hostels.addVisitor(id, b, ctx);
  }
}
