import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  approveSchema, carryForwardSchema, dateQuerySchema, dutySchema, leaveTypeSchema, leaveYearQuery, monthLockSchema, monthQuerySchema, regularisationSchema, staffAttendanceSchema, staffHoursSchema, staffLeaveSchema,
  type DutyView, type LeaveTypeView, type MyLeave, type RegularisationView, type StaffAttendanceRow, type StaffHoursView, type StaffLeaveView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { fullName, isoDay, list, myEmployee } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;

/** The days earned so far in a year by a type that accrues a twelfth each month, in half days and never over the quota. */
export function accruedDays(quota: number, monthsElapsed: number): number {
  return Math.min(quota, Math.floor(((quota * monthsElapsed) / 12) * 2) / 2);
}

/** Every date from `from` to `to` inclusive that is not a Sunday. */
export function leaveDates(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0) out.push(isoDay(d));
  }
  return out;
}

export async function assertMonthOpen(tx: Db | Tx, date: string) {
  const month = date.slice(0, 7);
  if (await tx.staffMonthLock.count({ where: { month } })) {
    throw errors.rule('MONTH_LOCKED', `Staff attendance for ${month} is locked for payroll. Record the difference as an adjustment in the next month's payroll.`);
  }
}

@Injectable()
export class StaffTime {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  async onDate(date: string): Promise<StaffAttendanceRow[]> {
    const rows = await this.db.employee.findMany({
      where: { joinedOn: { lte: new Date(date) }, OR: [{ exitedOn: null }, { exitedOn: { gte: new Date(date) } }] },
      include: { person: true, staffAttendanceEmployee: { where: { date: new Date(date) } } },
      orderBy: { person: { firstName: 'asc' } },
    });
    return rows.map((e) => {
      const a = e.staffAttendanceEmployee[0];
      return { employeeId: e.id, name: fullName(e.person), status: a?.status ?? null, firstIn: a?.firstInAt?.toISOString() ?? null, lastOut: a?.lastOutAt?.toISOString() ?? null, late: a?.late ?? false };
    });
  }

  async hours(): Promise<StaffHoursView> {
    const h = await this.db.staffHours.findFirst();
    return { startsAt: h?.startsAt ?? '08:00', graceMinutes: h?.graceMinutes ?? 10 };
  }

  async setHours(input: In<typeof staffHoursSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.staffHours.findFirst();
      if (before) await tx.staffHours.update({ where: { id: before.id }, data: { ...input, updatedBy: actor.userId } });
      else await tx.staffHours.create({ data: { ...input, createdBy: actor.userId } });
      await audit(tx, actor, { action: 'staff_hours.changed', entityType: 'staff_hours', entityId: actor.userId!, before: before ? { startsAt: before.startsAt, graceMinutes: before.graceMinutes } : null, after: input });
      return input;
    });
  }

  async record(input: In<typeof staffAttendanceSchema>, auth: AuthContext, actor: Actor) {
    if (input.date > this.today()) throw errors.rule('DATE_IN_FUTURE', 'Attendance cannot be recorded for a day that has not happened yet.');
    return this.db.$transaction(async (tx) => {
      await assertMonthOpen(tx, input.date);
      const date = new Date(input.date);
      for (const r of input.records) {
        const employee = await tx.employee.findUnique({ where: { id: r.employeeId }, select: { personId: true } });
        if (!employee) throw errors.notFound();
        if (employee.personId === auth.personId) throw errors.rule('SELF_APPROVAL', 'Somebody else has to record your own attendance, because it decides your pay.');
        if (await tx.staffAttendance.count({ where: { employeeId: r.employeeId, date, source: 'LEAVE' } })) throw errors.rule('ON_APPROVED_LEAVE', 'This person has approved leave on this day. If they came to work, ask them to send a correction.');
        await tx.staffAttendance.upsert({
          where: { employeeId_date: { employeeId: r.employeeId, date } },
          create: { employeeId: r.employeeId, date, status: r.status, createdBy: actor.userId },
          update: { status: r.status, source: 'MANUAL', updatedBy: actor.userId },
        });
      }
      await audit(tx, actor, { action: 'staff_attendance.recorded', entityType: 'staff_attendance', entityId: input.records[0]!.employeeId, after: input });
      return { saved: input.records.length };
    });
  }

  async lockMonth(month: string, actor: Actor) {
    if (month >= this.today().slice(0, 7)) throw errors.rule('MONTH_NOT_OVER', 'A month can be locked once it has ended.');
    return this.db.$transaction(async (tx) => {
      await tx.staffMonthLock.upsert({ where: { month }, create: { month, createdBy: actor.userId }, update: {} });
      await audit(tx, actor, { action: 'staff_attendance.month_locked', entityType: 'staff_month_lock', entityId: actor.userId!, after: { month } });
      return { month };
    });
  }

  async locks() {
    return (await this.db.staffMonthLock.findMany({ orderBy: { month: 'desc' } })).map((l) => ({ month: l.month }));
  }

  async mine(personId: string, month: string) {
    const e = await myEmployee(this.db, personId);
    const start = new Date(`${month}-01`);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const rows = await this.db.staffAttendance.findMany({ where: { employeeId: e.id, date: { gte: start, lt: end } }, orderBy: { date: 'asc' } });
    return rows.map((r) => ({ date: isoDay(r.date), status: r.status }));
  }

  async askRegularisation(input: In<typeof regularisationSchema>, auth: AuthContext) {
    const e = await myEmployee(this.db, auth.personId);
    if (input.date > this.today()) throw errors.rule('DATE_IN_FUTURE', 'Choose a day that has already happened.');
    await assertMonthOpen(this.db, input.date);
    return this.db.staffRegularisation.create({ data: { employeeId: e.id, date: new Date(input.date), requested: input.requested, reason: input.reason, createdBy: auth.userId }, select: { id: true } });
  }

  async pendingRegularisations(): Promise<RegularisationView[]> {
    const rows = await this.db.staffRegularisation.findMany({ where: { status: 'PENDING' }, orderBy: { id: 'asc' }, include: { employee: { include: { person: true } } } });
    return rows.map((r) => ({ id: r.id, employee: fullName(r.employee.person), date: isoDay(r.date), requested: r.requested, reason: r.reason }));
  }

  async decideRegularisation(id: string, approve: boolean, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.staffRegularisation.findUnique({ where: { id }, include: { employee: true } });
      if (!r) throw errors.notFound();
      if (r.employee.personId === auth.personId) throw errors.rule('SELF_APPROVAL', 'Somebody else has to decide a request about your own attendance.');
      const status = approve ? 'APPROVED' as const : 'REJECTED' as const;
      const moved = await tx.staffRegularisation.updateMany({ where: { id, status: 'PENDING' }, data: { status, decidedBy: auth.userId } });
      if (moved.count === 0) throw errors.rule('ALREADY_DECIDED', 'Someone has already decided this.');
      if (approve) {
        await assertMonthOpen(tx, isoDay(r.date));
        await tx.staffAttendance.upsert({
          where: { employeeId_date: { employeeId: r.employeeId, date: r.date } },
          create: { employeeId: r.employeeId, date: r.date, status: r.requested, createdBy: auth.userId },
          update: { status: r.requested, source: 'MANUAL', updatedBy: auth.userId },
        });
      }
      await audit(tx, actor, { action: `staff_regularisation.${status.toLowerCase()}`, entityType: 'staff_regularisation', entityId: id });
      return { id, status };
    });
  }
}

@Injectable()
export class StaffLeave {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async types(): Promise<LeaveTypeView[]> {
    const rows = await this.db.leaveType.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' } });
    return rows.map((x) => ({ id: x.id, code: x.code, name: x.name, paid: x.paid, annualQuota: x.annualQuota, accrual: x.accrual, carryForwardMax: x.carryForwardMax }));
  }

  async createType(input: In<typeof leaveTypeSchema>, actor: Actor) {
    if (await this.db.leaveType.count({ where: { code: input.code } })) throw errors.conflict('LEAVE_TYPE_EXISTS', 'A leave type with this code already exists.');
    return this.db.leaveType.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
  }

  /** What a year gives before anything is taken: all of it, or only what has accrued by the end of the given month. */
  private entitled(type: { annualQuota: number; accrual: 'YEARLY' | 'MONTHLY' }, month: number): number {
    return type.accrual === 'YEARLY' ? type.annualQuota : accruedDays(type.annualQuota, month);
  }

  private async remaining(tx: Db | Tx, employeeId: string, type: { id: string; annualQuota: number; accrual: 'YEARLY' | 'MONTHLY' }, year: string, month: number): Promise<number> {
    const sum = await tx.leaveMovement.aggregate({ where: { employeeId, leaveTypeId: type.id, year }, _sum: { days: true } });
    return this.entitled(type, month) + Number(sum._sum.days ?? 0);
  }

  /** Moves each person's unused days into the next year, up to each type's limit. Running it again changes nothing. */
  async carryForward(fromYear: string, actor: Actor): Promise<{ carried: number }> {
    const next = String(Number(fromYear) + 1);
    const types = await this.db.leaveType.findMany({ where: { archivedAt: null, carryForwardMax: { gt: 0 } } });
    const people = await this.db.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] } }, select: { id: true } });
    let carried = 0;
    for (const type of types) {
      let forType = 0;
      for (const { id: employeeId } of people) {
        await this.db.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM employees WHERE id = ${employeeId}::uuid FOR UPDATE`;
          if (await tx.leaveMovement.count({ where: { employeeId, leaveTypeId: type.id, year: next, reason: 'CARRY_FORWARD' } })) return;
          const unused = await this.remaining(tx, employeeId, type, fromYear, 12);
          const days = Math.min(Math.max(unused, 0), type.carryForwardMax);
          if (days <= 0) return;
          await tx.leaveMovement.create({ data: { employeeId, leaveTypeId: type.id, year: next, days, reason: 'CARRY_FORWARD', createdBy: actor.userId } });
          forType++;
        });
      }
      carried += forType;
      if (forType > 0) await this.db.$transaction((tx) => audit(tx, actor, { action: 'leave.carry_forward', entityType: 'leave_type', entityId: type.id, after: { fromYear, people: forType } }));
    }
    return { carried };
  }

  async mine(personId: string, year: string): Promise<MyLeave> {
    const e = await myEmployee(this.db, personId);
    const types = await this.types();
    const balances = [];
    // A year that is over has accrued in full; one that has not begun has accrued nothing.
    const today = istDate(this.clock.now());
    const month = year < today.slice(0, 4) ? 12 : year > today.slice(0, 4) ? 0 : Number(today.slice(5, 7));
    for (const x of types) balances.push({ id: x.id, code: x.code, name: x.name, remaining: await this.remaining(this.db, e.id, x, year, month) });
    return { balances, requests: await this.views({ employeeId: e.id }) };
  }

  private async views(where: { employeeId?: string; status?: 'PENDING' }): Promise<StaffLeaveView[]> {
    const rows = await this.db.staffLeaveRequest.findMany({ where, orderBy: { id: 'desc' }, take: 300, include: { employee: { include: { person: true } }, leaveType: true } });
    return rows.map((r) => ({ id: r.id, employee: fullName(r.employee.person), type: r.leaveType.name, fromDate: isoDay(r.fromDate), toDate: isoDay(r.toDate), days: Number(r.days), reason: r.reason, status: r.status }));
  }

  pending() {
    return this.views({ status: 'PENDING' });
  }

  async ask(input: In<typeof staffLeaveSchema>, auth: AuthContext) {
    return this.db.$transaction(async (tx) => {
      const me = await myEmployee(tx, auth.personId);
      await tx.$executeRaw`SELECT 1 FROM employees WHERE id = ${me.id}::uuid FOR UPDATE`;
      if (!(await tx.leaveType.count({ where: { id: input.leaveTypeId, archivedAt: null } }))) throw errors.notFound();
      const dates = leaveDates(input.fromDate, input.toDate);
      if (dates.length === 0) throw errors.rule('NO_WORKING_DAYS', 'Those dates are all Sundays. No leave is needed.');
      const clash = await tx.staffLeaveRequest.count({ where: { employeeId: me.id, status: { in: ['PENDING', 'APPROVED'] }, fromDate: { lte: new Date(input.toDate) }, toDate: { gte: new Date(input.fromDate) } } });
      if (clash) throw errors.rule('LEAVE_OVERLAP', 'You already have leave asked for or approved on some of these dates.');
      const days = input.halfDay ? 0.5 : dates.length;
      const r = await tx.staffLeaveRequest.create({ data: { employeeId: me.id, leaveTypeId: input.leaveTypeId, fromDate: new Date(input.fromDate), toDate: new Date(input.toDate), halfDay: input.halfDay, days, reason: input.reason, createdBy: auth.userId }, select: { id: true } });
      return { id: r.id, days };
    });
  }

  /**
   * Withdraws a request that is waiting, or cancels approved leave: the days go back and the days in attendance
   * are cleared. The person can cancel their own until it starts; leave managers can at any time.
   */
  async cancel(id: string, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const found = await tx.staffLeaveRequest.findUnique({ where: { id }, select: { employeeId: true } });
      if (!found) throw errors.notFound();
      await tx.$executeRaw`SELECT 1 FROM employees WHERE id = ${found.employeeId}::uuid FOR UPDATE`;
      const r = await tx.staffLeaveRequest.findUniqueOrThrow({ where: { id }, include: { employee: true } });
      const own = r.employee.personId === auth.personId;
      const manager = auth.permissions.has('staff_leave.manage');
      if (!own && !manager) throw errors.notFound();
      if (r.status !== 'PENDING' && r.status !== 'APPROVED') throw errors.rule('NOT_CANCELLABLE', `A request that is ${r.status.toLowerCase()} cannot be cancelled.`);
      if (r.status === 'APPROVED') {
        // A manager is held to the ordinary rule for their own leave: somebody else has to cancel it once it has started.
        if ((own || !manager) && isoDay(r.fromDate) <= istDate(this.clock.now())) throw errors.rule('LEAVE_STARTED', 'This leave has already started. Ask somebody else in HR to cancel it.');
        const dates = leaveDates(isoDay(r.fromDate), isoDay(r.toDate));
        for (const d of dates) await assertMonthOpen(tx, d);
        await tx.staffAttendance.deleteMany({ where: { employeeId: r.employeeId, source: 'LEAVE', date: { in: dates.map((d) => new Date(d)) } } });
        await tx.leaveMovement.create({ data: { employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, requestId: id, year: isoDay(r.fromDate).slice(0, 4), days: Number(r.days), reason: 'CANCELLED', createdBy: auth.userId } });
      }
      await tx.staffLeaveRequest.update({ where: { id }, data: { status: 'CANCELLED', updatedBy: auth.userId } });
      await audit(tx, actor, { action: 'staff_leave.cancelled', entityType: 'staff_leave_request', entityId: id, before: { status: r.status } });
      return { id, status: 'CANCELLED' as const };
    });
  }

  async decide(id: string, approve: boolean, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const found = await tx.staffLeaveRequest.findUnique({ where: { id }, select: { employeeId: true } });
      if (!found) throw errors.notFound();
      // One lock per employee, so two approvals cannot both see the same balance.
      await tx.$executeRaw`SELECT 1 FROM employees WHERE id = ${found.employeeId}::uuid FOR UPDATE`;
      const r = await tx.staffLeaveRequest.findUniqueOrThrow({ where: { id }, include: { employee: true, leaveType: true } });
      if (r.employee.personId === auth.personId) throw errors.rule('SELF_APPROVAL', 'Somebody else has to decide your own leave.');
      if (r.status !== 'PENDING') throw errors.rule('ALREADY_DECIDED', 'Someone has already decided this.');
      const status = approve ? 'APPROVED' as const : 'REJECTED' as const;
      if (approve) {
        const year = isoDay(r.fromDate).slice(0, 4);
        const left = await this.remaining(tx, r.employeeId, r.leaveType, year, Number(isoDay(r.fromDate).slice(5, 7)));
        if (Number(r.days) > left) throw errors.rule('LEAVE_BALANCE', `${left} ${left === 1 ? 'day is' : 'days are'} left of ${r.leaveType.name}, and this request is for ${Number(r.days)}.`);
        for (const d of leaveDates(isoDay(r.fromDate), isoDay(r.toDate))) {
          await assertMonthOpen(tx, d);
          const date = new Date(d);
          const value = { status: r.halfDay ? 'HALF_DAY' as const : 'ON_LEAVE' as const, source: 'LEAVE' as const };
          await tx.staffAttendance.upsert({ where: { employeeId_date: { employeeId: r.employeeId, date } }, create: { employeeId: r.employeeId, date, ...value, createdBy: auth.userId }, update: { ...value, updatedBy: auth.userId } });
        }
        await tx.leaveMovement.create({ data: { employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, requestId: id, year, days: -Number(r.days), reason: 'TAKEN', createdBy: auth.userId } });
      }
      await tx.staffLeaveRequest.update({ where: { id }, data: { status, decidedBy: auth.userId } });
      await audit(tx, actor, { action: `staff_leave.${status.toLowerCase()}`, entityType: 'staff_leave_request', entityId: id });
      return { id, status };
    });
  }
}

@Injectable()
export class Duties {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private async views(where: { employee?: { personId: string } }): Promise<DutyView[]> {
    const rows = await this.db.dutyAssignment.findMany({ where: { ...where, endsAt: { gte: this.clock.now() } }, orderBy: { startsAt: 'asc' }, take: 300, include: { employee: { include: { person: true } } } });
    return rows.map((d) => ({ id: d.id, employee: fullName(d.employee.person), duty: d.duty, startsAt: d.startsAt.toISOString(), endsAt: d.endsAt.toISOString(), location: d.location }));
  }

  all() {
    return this.views({});
  }

  mine(personId: string) {
    return this.views({ employee: { personId } });
  }

  async create(input: In<typeof dutySchema>, actor: Actor) {
    if (!(await this.db.employee.count({ where: { id: input.employeeId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) throw errors.notFound();
    try {
      return await this.db.dutyAssignment.create({ data: { employeeId: input.employeeId, duty: input.duty, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), location: input.location ?? null, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (e instanceof Error && /duty_rosters_no_overlap|23P01/.test(e.message)) throw errors.rule('DUTY_CLASH', 'This person already has a duty during that time.');
      throw e;
    }
  }
}

@Controller()
export class StaffTimeController {
  constructor(
    private readonly time: StaffTime,
    private readonly leave: StaffLeave,
    private readonly duties: Duties,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @RequirePermission('staff_attendance.manage')
  @Get('staff-attendance')
  async onDate(@Query(new Valid(dateQuerySchema)) q: In<typeof dateQuerySchema>) {
    return list(await this.time.onDate(q.date));
  }

  @RequirePermission('staff_attendance.manage')
  @Get('staff-hours')
  hours() {
    return this.time.hours();
  }

  @RequirePermission('staff_attendance.manage')
  @Put('staff-hours')
  setHours(@Body(new Valid(staffHoursSchema)) b: In<typeof staffHoursSchema>, @CurrentActor() actor: Actor) {
    return this.time.setHours(b, actor);
  }

  @RequirePermission('staff_attendance.manage')
  @Put('staff-attendance')
  record(@Body(new Valid(staffAttendanceSchema)) b: In<typeof staffAttendanceSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.time.record(b, ctx, actor);
  }

  @RequirePermission('staff_attendance.manage')
  @Get('staff-month-locks')
  async locks() {
    return list(await this.time.locks());
  }

  @RequirePermission('staff_attendance.manage')
  @Post('staff-month-locks')
  lock(@Body(new Valid(monthLockSchema)) b: In<typeof monthLockSchema>, @CurrentActor() actor: Actor) {
    return this.time.lockMonth(b.month, actor);
  }

  /** The /me routes act only on the caller's own staff record. */
  @Authenticated()
  @Get('me/staff-attendance')
  async mine(@Query(new Valid(monthQuerySchema)) q: In<typeof monthQuerySchema>, @Auth() ctx: AuthContext) {
    return list(await this.time.mine(ctx.personId, q.month));
  }

  @Authenticated()
  @Post('me/regularisations')
  ask(@Body(new Valid(regularisationSchema)) b: In<typeof regularisationSchema>, @Auth() ctx: AuthContext) {
    return this.time.askRegularisation(b, ctx);
  }

  @RequirePermission('staff_attendance.manage')
  @Get('staff-regularisations')
  async regularisations() {
    return list(await this.time.pendingRegularisations());
  }

  @RequirePermission('staff_attendance.manage')
  @Post('staff-regularisations/:id/decision')
  @HttpCode(200)
  decideRegularisation(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(approveSchema)) b: In<typeof approveSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.time.decideRegularisation(id, b.approve, ctx, actor);
  }

  @RequirePermission('staff_leave.manage')
  @Post('leave-types')
  createType(@Body(new Valid(leaveTypeSchema)) b: In<typeof leaveTypeSchema>, @CurrentActor() actor: Actor) {
    return this.leave.createType(b, actor);
  }

  @RequirePermission('staff_leave.manage')
  @Get('leave-types')
  async types() {
    return list(await this.leave.types());
  }

  @Authenticated()
  @Get('me/leave')
  myLeave(@Query(new Valid(leaveYearQuery)) q: In<typeof leaveYearQuery>, @Auth() ctx: AuthContext) {
    return this.leave.mine(ctx.personId, q.year ?? istDate(this.clock.now()).slice(0, 4));
  }

  @RequirePermission('staff_leave.manage')
  @Post('leave/carry-forward')
  @HttpCode(200)
  carryForward(@Body(new Valid(carryForwardSchema)) b: In<typeof carryForwardSchema>, @CurrentActor() actor: Actor) {
    return this.leave.carryForward(b.fromYear, actor);
  }

  /** The service allows the person to cancel their own, and leave managers anyone's. */
  @Authenticated()
  @Post('staff-leave-requests/:id/cancel')
  @HttpCode(200)
  cancelLeave(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.leave.cancel(id, ctx, actor);
  }

  @Authenticated()
  @Post('me/leave-requests')
  askLeave(@Body(new Valid(staffLeaveSchema)) b: In<typeof staffLeaveSchema>, @Auth() ctx: AuthContext) {
    return this.leave.ask(b, ctx);
  }

  @RequirePermission('staff_leave.manage')
  @Get('staff-leave-requests')
  async pending() {
    return list(await this.leave.pending());
  }

  @RequirePermission('staff_leave.manage')
  @Post('staff-leave-requests/:id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(approveSchema)) b: In<typeof approveSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.leave.decide(id, b.approve, ctx, actor);
  }

  @RequirePermission('duties.manage')
  @Get('duties')
  async allDuties() {
    return list(await this.duties.all());
  }

  @RequirePermission('duties.manage')
  @Post('duties')
  createDuty(@Body(new Valid(dutySchema)) b: In<typeof dutySchema>, @CurrentActor() actor: Actor) {
    return this.duties.create(b, actor);
  }

  @Authenticated()
  @Get('me/duties')
  async myDuties(@Auth() ctx: AuthContext) {
    return list(await this.duties.mine(ctx.personId));
  }
}
