import { Inject, Injectable } from '@nestjs/common';
import type {
  AttendanceBoardRow, AttendanceHistoryView, LowAttendanceRow, MonthlyRegisterView, AttendanceStatus, AttendanceSectionView, LeaveRequestView, RegisterView,
  TeachingToday, saveRecordsSchema, correctRecordSchema, createLeaveRequestSchema, leaveDecisionSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor, AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { audit } from '../audit/index.js';
import { today } from '../iam/application/access.service.js';
import { istEnd, workingDates } from '../calendar/working-days.js';
import { SETTINGS } from '../platform/application/settings.js';
import { emit } from '../platform/events/outbox.js';

type In<S extends z.ZodType> = z.output<S>;
const changed = (registerId: string) => ({
  type: 'attendance.changed',
  aggregateType: 'attendance_register',
  aggregateId: registerId,
  payload: {},
});
type Permission = 'attendance.read' | 'attendance.mark' | 'student_leave.read' | 'student_leave.manage';

const day = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class AttendanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * A Prisma filter for the sections this caller may act on with the given permission: the ones they
   * are assigned to today and, when a date is given, any they have agreed to cover on that date.
   */
  private sectionScope(auth: AuthContext, permission: Permission, on?: Date) {
    if (auth.permissions.has(permission)) return {};
    const now = today(this.clock);
    const employee = { personId: auth.personId, status: { in: ['ACTIVE' as const, 'ON_NOTICE' as const] }, category: 'TEACHING' as const };
    const assigned = {
      assignments: { some: { employee, validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gte: now } }] } },
    };
    if (!on) return assigned;
    const covering = {
      timetables: { some: { slots: { some: { substitutions: { some: { date: on, status: { in: ['ACCEPTED' as const, 'COMPLETED' as const] }, substituteEmployee: employee } } } } } },
    };
    return { OR: [assigned, covering] };
  }

  async sections(date: string, auth: AuthContext): Promise<AttendanceSectionView[]> {
    const at = new Date(date);
    const rows = await this.db.section.findMany({
      where: { ...this.sectionScope(auth, 'attendance.read', at), academicYear: { startsOn: { lte: at }, endsOn: { gte: at } } },
      orderBy: [{ class: { level: 'asc' } }, { name: 'asc' }],
      include: { class: true, registers: { where: { date: at } } },
    });
    const lockMs = await this.lockMs();
    return rows.map((s) => {
      const r = s.registers[0];
      return { id: s.id, class: s.class.name, section: s.name, register: r ? { id: r.id, status: this.statusOf(r, lockMs) } : null };
    });
  }

  /** Who is in each section the caller may mark, for a phone to keep so it can take the register with no signal. */
  async rosters(date: string, auth: AuthContext) {
    const at = new Date(date);
    const rows = await this.db.section.findMany({
      where: { ...this.sectionScope(auth, 'attendance.mark', at), academicYear: { startsOn: { lte: at }, endsOn: { gte: at } } },
      orderBy: [{ class: { level: 'asc' } }, { name: 'asc' }],
      include: { class: true },
    });
    return Promise.all(rows.map(async (s) => ({
      id: s.id,
      class: s.class.name,
      section: s.name,
      students: (await this.enrolledOn(this.db, s.id, at)).map((e) => ({ enrollmentId: e.id, name: [e.student.person.firstName, e.student.person.lastName].filter(Boolean).join(' '), rollNo: e.rollNo })),
    })));
  }

  async open(sectionId: string, date: string, auth: AuthContext, actor: Actor): Promise<RegisterView> {
    const at = new Date(date);
    const section = await this.db.section.findFirst({
      where: { id: sectionId, ...this.sectionScope(auth, 'attendance.mark', at) },
      include: { academicYear: true, class: true },
    });
    if (!section) throw errors.notFound();
    if (at > today(this.clock)) throw errors.rule('FUTURE_DATE', 'Attendance cannot be taken for a future date.');
    const year = section.academicYear;
    if (at < year.startsOn || at > year.endsOn) throw errors.rule('OUTSIDE_ACADEMIC_YEAR', 'That date is outside this section\'s academic year.');
    if (year.status === 'CLOSED') throw errors.rule('YEAR_CLOSED', 'This academic year is closed and can no longer be changed.');
    const school = await workingDates(this.db, { academicYearId: year.id, stage: section.class.stage, from: date, to: date });
    if (school.length === 0) throw errors.rule('NOT_A_WORKING_DAY', 'That day is a holiday or weekly off for this class.');
    const exists = await this.db.attendanceRegister.findUnique({ where: { sectionId_date: { sectionId, date: at } }, select: { id: true } });
    if (!exists) this.assertWithinWindow(date, auth, await this.lockMs());
    // ON CONFLICT makes "open" safe when two devices do it at the same moment.
    await this.db.attendanceRegister.createMany({
      data: [{ sectionId, date: at, createdBy: actor.userId }],
      skipDuplicates: true,
    });
    let r = await this.db.attendanceRegister.findUniqueOrThrow({ where: { sectionId_date: { sectionId, date: at } } });
    if (r.voidedAt) {
      // The holiday that set this register aside has been cancelled: it has to be taken and submitted again.
      r = await this.db.attendanceRegister.update({
        where: { id: r.id },
        data: { voidedAt: null, status: 'OPEN', submittedAt: null, updatedBy: actor.userId },
      });
    }
    return this.view(r.id);
  }

  async get(id: string, auth: AuthContext): Promise<RegisterView> {
    await this.assertVisible(id, auth, 'attendance.read');
    return this.view(id);
  }

  async save(id: string, input: In<typeof saveRecordsSchema>, auth: AuthContext, actor: Actor): Promise<RegisterView> {
    await this.assertVisible(id, auth, 'attendance.mark');
    const lockMs = await this.lockMs();
    await this.db.$transaction(async (tx) => {
      const r = await this.lockRegister(tx, id);
      this.assertNotVoided(r);
      if (this.statusOf(r, lockMs) === 'LOCKED') throw errors.rule('REGISTER_LOCKED', 'This register is locked. Ask the Vice Principal to correct it.');
      if (r.status === 'OPEN') this.assertWithinWindow(day(r.date), auth, lockMs);
      const allowed = new Set((await this.enrolledOn(tx, r.sectionId, r.date)).map((e) => e.id));
      if (input.records.some((x) => !allowed.has(x.enrollmentId))) {
        throw errors.rule('NOT_IN_REGISTER', 'One of these students was not in this section on that date.');
      }
      for (const x of input.records) {
        await tx.attendanceRecord.upsert({
          where: { registerId_enrollmentId: { registerId: id, enrollmentId: x.enrollmentId } },
          create: { registerId: id, enrollmentId: x.enrollmentId, status: x.status, createdBy: actor.userId },
          update: { status: x.status, updatedBy: actor.userId },
        });
      }
      if (r.status !== 'OPEN') {
        await emit(tx, changed(id));
        await audit(tx, actor, { action: 'attendance.amended', entityType: 'attendance_register', entityId: id, after: { records: input.records } });
      }
    });
    return this.view(id);
  }

  async submit(id: string, auth: AuthContext, actor: Actor): Promise<RegisterView> {
    await this.assertVisible(id, auth, 'attendance.mark');
    const lockMs = await this.lockMs();
    await this.db.$transaction(async (tx) => {
      const r = await this.lockRegister(tx, id);
      this.assertNotVoided(r);
      if (r.status !== 'OPEN') return; // already submitted: a retry is not an error
      this.assertWithinWindow(day(r.date), auth, lockMs);
      const expected = await this.enrolledOn(tx, r.sectionId, r.date);
      const marked = new Set((await tx.attendanceRecord.findMany({ where: { registerId: id }, select: { enrollmentId: true } })).map((x) => x.enrollmentId));
      const missing = expected.filter((e) => !marked.has(e.id)).length;
      if (missing > 0) throw errors.rule('UNMARKED_STUDENTS', missing === 1 ? '1 student is not marked yet.' : `${missing} students are not marked yet.`);
      await tx.attendanceRegister.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: this.clock.now(), updatedBy: actor.userId } });
      await emit(tx, changed(id));
      await audit(tx, actor, { action: 'attendance.submitted', entityType: 'attendance_register', entityId: id });
    });
    return this.view(id);
  }

  async correct(recordId: string, input: In<typeof correctRecordSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM attendance_records WHERE id = ${recordId}::uuid FOR UPDATE`;
      if (!row) throw errors.notFound();
      const before = await tx.attendanceRecord.findUniqueOrThrow({ where: { id: recordId } });
      await tx.attendanceRecord.update({ where: { id: recordId }, data: { status: input.status, updatedBy: actor.userId } });
      await emit(tx, changed(before.registerId));
      await audit(tx, actor, {
        action: 'attendance.corrected', entityType: 'attendance_record', entityId: recordId,
        before: { status: before.status }, after: { status: input.status }, reason: input.reason,
      });
      return { id: recordId, status: input.status };
    });
  }

  async history(studentId: string, academicYearId: string, auth: AuthContext): Promise<AttendanceHistoryView> {
    await this.assertStudent(studentId, auth, 'attendance.read');
    return this.historyOf(studentId, academicYearId);
  }

  /** The calculation itself. Callers must already have established that they may see this student. */
  async historyOf(studentId: string, academicYearId: string): Promise<AttendanceHistoryView> {
    const config = await this.db.sessionConfig.findUnique({ where: { academicYearId } });
    if (!config) throw errors.notFound();
    const enrollments = await this.db.enrollment.findMany({
      where: { studentId, academicYearId },
      include: {
        section: { include: { class: true } },
        attendance: { include: { register: true } },
      },
    });
    const now = day(today(this.clock));
    const counts: Record<AttendanceStatus, number> = { PRESENT: 0, ABSENT: 0, LATE: 0, HALF_DAY: 0, ON_LEAVE: 0, EXCUSED: 0 };
    const days: AttendanceHistoryView['days'] = [];
    for (const e of enrollments) {
      const lastDay = e.leftOn ? day(new Date(e.leftOn.getTime() - 86_400_000)) : now;
      const dates = await workingDates(this.db, {
        academicYearId, stage: e.section.class.stage, from: day(e.joinedOn), to: lastDay < now ? lastDay : now,
      });
      const recorded = new Map(
        e.attendance.filter((x) => x.register.submittedAt && !x.register.voidedAt).map((x) => [day(x.register.date), x.status]),
      );
      for (const date of dates) {
        const status = recorded.get(date) ?? null;
        // Today is still in progress: it starts counting once its register is submitted.
        if (status === null && date === now) continue;
        days.push({ date, status });
      }
    }
    days.sort((a, b) => a.date.localeCompare(b.date));

    let workingDays = 0;
    let attended = 0;
    let unrecordedDays = 0;
    for (const { status } of days) {
      if (status === null) {
        unrecordedDays++;
        workingDays++;
        continue;
      }
      counts[status]++;
      if (status === 'ON_LEAVE' || status === 'EXCUSED') {
        if (config.leaveTreatment === 'EXCLUDED') continue;
        if (config.leaveTreatment === 'PRESENT') attended++;
      }
      workingDays++;
      if (status === 'PRESENT' || status === 'LATE') attended++;
      if (status === 'HALF_DAY') attended += 0.5;
    }
    return {
      academicYearId, workingDays, unrecordedDays, counts, days,
      percent: workingDays === 0 ? null : Math.round((attended / workingDays) * 1000) / 10,
    };
  }

  /** The same percentage as the student's own history: a working day with no register counts against them. */
  private percentOf(statuses: (AttendanceStatus | null)[], leave: 'ABSENT' | 'PRESENT' | 'EXCLUDED'): { workingDays: number; percent: number | null } {
    let workingDays = 0;
    let attended = 0;
    for (const status of statuses) {
      if (status === null) {
        workingDays++;
        continue;
      }
      if (status === 'ON_LEAVE' || status === 'EXCUSED') {
        if (leave === 'EXCLUDED') continue;
        if (leave === 'PRESENT') attended++;
      }
      workingDays++;
      if (status === 'PRESENT' || status === 'LATE') attended++;
      if (status === 'HALF_DAY') attended += 0.5;
    }
    return { workingDays, percent: workingDays === 0 ? null : Math.round((attended / workingDays) * 1000) / 10 };
  }

  /** Students against the working days of one month, from submitted registers. */
  async monthly(sectionId: string, month: string, auth: AuthContext): Promise<MonthlyRegisterView> {
    const section = await this.db.section.findFirst({
      where: { id: sectionId, ...this.sectionScope(auth, 'attendance.read') },
      include: { class: true, academicYear: { include: { sessionConfig: true } } },
    });
    if (!section) throw errors.notFound();
    const first = `${month}-01`;
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1));
    const last = day(new Date(next.getTime() - 86_400_000));
    const now = day(today(this.clock));
    const from = first > day(section.academicYear.startsOn) ? first : day(section.academicYear.startsOn);
    const to = [last, now, day(section.academicYear.endsOn)].reduce((a, b) => (a < b ? a : b));
    const dates = from > to ? [] : await workingDates(this.db, { academicYearId: section.academicYearId, stage: section.class.stage, from, to });
    const leave = section.academicYear.sessionConfig?.leaveTreatment ?? 'EXCLUDED';
    const enrollments = await this.db.enrollment.findMany({
      where: { sectionId, status: 'ACTIVE', student: { status: 'ACTIVE' } },
      include: {
        student: { include: { person: true } },
        attendance: { where: { register: { submittedAt: { not: null }, voidedAt: null, date: { gte: new Date(first), lte: new Date(to < first ? first : to) } } }, include: { register: true } },
      },
      orderBy: [{ student: { person: { firstName: 'asc' } } }, { id: 'asc' }],
    });
    const rows = enrollments.map((e) => {
      const recorded = new Map(e.attendance.map((r) => [day(r.register.date), r.status]));
      const days: Record<string, AttendanceStatus | null> = {};
      for (const d of dates) days[d] = recorded.get(d) ?? null;
      const statuses = dates.filter((d) => d !== now || days[d] !== null).map((d) => days[d]!);
      const count = (...of: AttendanceStatus[]) => statuses.filter((x) => x !== null && of.includes(x)).length;
      return {
        enrollmentId: e.id, firstName: e.student.person.firstName, lastName: e.student.person.lastName, admissionNo: e.student.admissionNo,
        days, present: count('PRESENT'), absent: count('ABSENT'), late: count('LATE'), onLeave: count('ON_LEAVE', 'EXCUSED'),
        percent: this.percentOf(statuses, leave).percent,
      };
    });
    return { sectionId, class: section.class.name, section: section.name, month, dates, rows };
  }

  /** Students whose attendance so far this year is below the threshold, lowest first. */
  async low(academicYearId: string, below: number, sectionId?: string): Promise<LowAttendanceRow[]> {
    const config = await this.db.sessionConfig.findUnique({ where: { academicYearId } });
    if (!config) throw errors.notFound();
    const enrollments = await this.db.enrollment.findMany({
      where: { academicYearId, status: 'ACTIVE', student: { status: 'ACTIVE' }, ...(sectionId ? { sectionId } : {}) },
      include: {
        student: { include: { person: true } },
        section: { include: { class: true } },
        attendance: { where: { register: { submittedAt: { not: null }, voidedAt: null } }, include: { register: { select: { date: true } } } },
      },
    });
    const year = await this.db.academicYear.findUniqueOrThrow({ where: { id: academicYearId } });
    const now = day(today(this.clock));
    const calendars = new Map<string, string[]>();
    const rows: LowAttendanceRow[] = [];
    for (const e of enrollments) {
      const stage = e.section.class.stage;
      if (!calendars.has(stage)) calendars.set(stage, await workingDates(this.db, { academicYearId, stage, from: day(year.startsOn), to: now }));
      const recorded = new Map(e.attendance.map((a) => [day(a.register.date), a.status]));
      const lastDay = e.leftOn ? day(new Date(e.leftOn.getTime() - 86_400_000)) : now;
      const dates = calendars.get(stage)!.filter((d) => d >= day(e.joinedOn) && d <= lastDay);
      const statuses = dates.filter((d) => d !== now || recorded.has(d)).map((d) => recorded.get(d) ?? null);
      const { workingDays, percent } = this.percentOf(statuses, config.leaveTreatment);
      if (percent === null || percent >= below) continue;
      rows.push({
        studentId: e.studentId, firstName: e.student.person.firstName, lastName: e.student.person.lastName, admissionNo: e.student.admissionNo,
        class: e.section.class.name, section: e.section.name, workingDays, absent: statuses.filter((x) => x === 'ABSENT').length, percent,
      });
    }
    return rows.sort((a, b) => a.percent - b.percent || a.firstName.localeCompare(b.firstName));
  }

  async teachingToday(personId: string): Promise<TeachingToday> {
    const at = today(this.clock);
    const date = day(at);
    const rows = await this.db.section.findMany({
      where: {
        academicYear: { startsOn: { lte: at }, endsOn: { gte: at }, status: { not: 'CLOSED' } },
        assignments: {
          some: {
            employee: { personId, status: { in: ['ACTIVE', 'ON_NOTICE'] }, category: 'TEACHING' },
            validFrom: { lte: at },
            OR: [{ validUntil: null }, { validUntil: { gte: at } }],
          },
        },
      },
      orderBy: [{ class: { level: 'asc' } }, { name: 'asc' }],
      include: { class: true, registers: { where: { date: at, voidedAt: null } } },
    });
    const lockMs = await this.lockMs();
    const sections: TeachingToday['sections'] = [];
    for (const s of rows) {
      const school = await workingDates(this.db, { academicYearId: s.academicYearId, stage: s.class.stage, from: date, to: date });
      const r = s.registers[0];
      sections.push({
        id: s.id, class: s.class.name, section: s.name,
        register: school.length === 0 ? 'NOT_A_SCHOOL_DAY' : r ? this.statusOf(r, lockMs) : 'NOT_TAKEN',
      });
    }
    return { date, sections };
  }

  async board(date: string): Promise<AttendanceBoardRow[]> {
    const at = new Date(date);
    const rows = await this.db.section.findMany({
      where: { academicYear: { startsOn: { lte: at }, endsOn: { gte: at }, status: { not: 'CLOSED' } } },
      orderBy: [{ class: { level: 'asc' } }, { name: 'asc' }],
      include: {
        class: true,
        registers: { where: { date: at, voidedAt: null }, include: { _count: { select: { records: { where: { status: 'ABSENT' } } } } } },
        _count: { select: { enrollments: { where: { joinedOn: { lte: at }, OR: [{ leftOn: null }, { leftOn: { gt: at } }] } } } },
      },
    });
    const lockMs = await this.lockMs();
    const out: AttendanceBoardRow[] = [];
    for (const s of rows) {
      const school = await workingDates(this.db, { academicYearId: s.academicYearId, stage: s.class.stage, from: date, to: date });
      const r = s.registers[0];
      out.push({
        sectionId: s.id, class: s.class.name, section: s.name, enrolled: s._count.enrollments,
        state: school.length === 0 ? 'NOT_A_SCHOOL_DAY' : r ? this.statusOf(r, lockMs) : 'NOT_TAKEN',
        absent: school.length > 0 && r ? r._count.records : 0,
      });
    }
    return out;
  }

  async leaveRequests(studentId: string, auth: AuthContext): Promise<LeaveRequestView[]> {
    await this.assertStudent(studentId, auth, 'student_leave.read');
    const rows = await this.db.studentLeaveRequest.findMany({ where: { studentId }, orderBy: { fromDate: 'desc' } });
    return rows.map((r) => ({ id: r.id, from: day(r.fromDate), to: day(r.toDate), reason: r.reason, status: r.status }));
  }

  async requestLeave(studentId: string, input: In<typeof createLeaveRequestSchema>, auth: AuthContext, actor: Actor): Promise<LeaveRequestView> {
    await this.assertStudent(studentId, auth, 'student_leave.manage');
    return this.db.$transaction(async (tx) => {
      const r = await tx.studentLeaveRequest.create({
        data: { studentId, fromDate: new Date(input.from), toDate: new Date(input.to), reason: input.reason, createdBy: actor.userId },
      });
      // The reason can mention health or family matters, so it is not copied into the audit log.
      await audit(tx, actor, { action: 'student_leave.requested', entityType: 'student', entityId: studentId, after: { from: input.from, to: input.to } });
      return { id: r.id, ...input, status: r.status };
    });
  }

  async decideLeave(id: string, decision: In<typeof leaveDecisionSchema>['decision'], auth: AuthContext, actor: Actor): Promise<LeaveRequestView> {
    const found = await this.db.studentLeaveRequest.findUnique({ where: { id }, select: { studentId: true } });
    if (!found) throw errors.notFound();
    await this.assertStudent(found.studentId, auth, 'student_leave.manage');
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM student_leave_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const before = await tx.studentLeaveRequest.findUniqueOrThrow({ where: { id } });
      const allowed = before.status === 'PENDING' || (before.status === 'APPROVED' && decision === 'CANCELLED');
      if (!allowed) throw errors.rule('INVALID_TRANSITION', `A leave request that is ${before.status} cannot become ${decision}.`);
      const r = await tx.studentLeaveRequest.update({ where: { id }, data: { status: decision, decidedBy: actor.userId, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'student_leave.decided', entityType: 'student', entityId: r.studentId, before: { status: before.status }, after: { status: decision } });
      return { id, from: day(r.fromDate), to: day(r.toDate), reason: r.reason, status: r.status };
    });
  }

  /** 404 unless the student exists and is inside the caller's scope for this permission. */
  private async assertStudent(studentId: string, auth: AuthContext, permission: Permission) {
    const found = await this.db.student.findFirst({
      where: {
        id: studentId,
        ...(auth.permissions.has(permission)
          ? {}
          : { enrollments: { some: { status: 'ACTIVE' as const, section: this.sectionScope(auth, permission) } } }),
      },
      select: { id: true },
    });
    if (!found) throw errors.notFound();
  }

  /** A register that was never submitted stops being editable at the same distance from its date. */
  private assertWithinWindow(date: string, auth: AuthContext, lockMs: number) {
    if (auth.permissions.has('attendance.correct')) return;
    if (this.clock.now().getTime() > istEnd(date).getTime() + lockMs) {
      throw errors.rule('REGISTER_LOCKED', 'It is too late to take attendance for this date. Ask the Vice Principal.');
    }
  }

  private async assertVisible(id: string, auth: AuthContext, permission: Permission) {
    const register = await this.db.attendanceRegister.findUnique({ where: { id }, select: { date: true } });
    if (!register) throw errors.notFound();
    const found = await this.db.attendanceRegister.findFirst({
      where: { id, section: this.sectionScope(auth, permission, register.date) },
      select: { id: true },
    });
    // Outside the caller's scope looks the same as not existing.
    if (!found) throw errors.notFound();
  }

  private assertNotVoided(r: { voidedAt: Date | null }) {
    if (r.voidedAt) throw errors.rule('NOT_A_WORKING_DAY', 'A holiday has been declared for this date.');
  }

  private async lockRegister(tx: Tx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM attendance_registers WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.attendanceRegister.findUniqueOrThrow({ where: { id } });
  }

  private enrolledOn(tx: Tx | Db, sectionId: string, date: Date) {
    return tx.enrollment.findMany({
      where: { sectionId, joinedOn: { lte: date }, OR: [{ leftOn: null }, { leftOn: { gt: date } }] },
      include: { student: { include: { person: true } } },
      orderBy: [{ student: { person: { firstName: 'asc' } } }, { id: 'asc' }],
    });
  }

  private async lockMs(): Promise<number> {
    const def = SETTINGS['attendance.registerLockHours'];
    const stored = await this.db.setting.findUnique({ where: { key: 'attendance.registerLockHours' } });
    const parsed = def.schema.safeParse(stored?.value);
    return (parsed.success ? parsed.data : def.default) * 3_600_000;
  }

  /** LOCKED is derived from the submission time, so no job has to run for a register to lock. */
  private statusOf(r: { status: 'OPEN' | 'SUBMITTED' | 'LOCKED'; submittedAt: Date | null }, lockMs: number) {
    if (r.submittedAt && this.clock.now().getTime() > r.submittedAt.getTime() + lockMs) return 'LOCKED' as const;
    return r.status;
  }

  private async view(id: string): Promise<RegisterView> {
    const r = await this.db.attendanceRegister.findUniqueOrThrow({
      where: { id },
      include: { section: { include: { class: true } }, records: true },
    });
    const byEnrollment = new Map(r.records.map((x) => [x.enrollmentId, x]));
    const students = await this.enrolledOn(this.db, r.sectionId, r.date);
    const onLeave = new Set(
      (await this.db.studentLeaveRequest.findMany({
        where: { status: 'APPROVED', studentId: { in: students.map((e) => e.studentId) }, fromDate: { lte: r.date }, toDate: { gte: r.date } },
        select: { studentId: true },
      })).map((x) => x.studentId),
    );
    return {
      id, date: day(r.date), status: this.statusOf(r, await this.lockMs()),
      class: r.section.class.name, section: r.section.name,
      students: students.map((e) => ({
        enrollmentId: e.id,
        recordId: byEnrollment.get(e.id)?.id ?? null,
        firstName: e.student.person.firstName,
        lastName: e.student.person.lastName,
        admissionNo: e.student.admissionNo,
        status: byEnrollment.get(e.id)?.status ?? null,
        onLeave: onLeave.has(e.studentId),
      })),
    };
  }
}
