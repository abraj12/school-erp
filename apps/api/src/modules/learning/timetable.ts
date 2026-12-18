import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, type OnModuleInit } from '@nestjs/common';
import {
  assignSubstituteSchema, cancelSubstitutionsSchema, createSubstitutionsSchema, periodTemplateSchema, respondSubstitutionSchema,
  substitutionQuerySchema, timetableSchema, yearQuerySchema,
  type LessonView, type PeriodTemplateView, type SubstituteSuggestion, type SubstitutionView, type TimetableListItem,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { guardianOrSelf } from '../../common/student-access.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { Approvals } from '../finance/approvals.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const fullName = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(' ');

/** Published timetables in force on a date. */
const inForce = (date: Date) => ({
  status: 'PUBLISHED' as const,
  effectiveFrom: { lte: date },
  OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }],
});

const lessonInclude = {
  period: true,
  subject: true,
  room: true,
  employee: { include: { person: true } },
  timetable: { include: { section: { include: { class: true } } } },
} satisfies Prisma.TimetableSlotInclude;
type SlotRow = Prisma.TimetableSlotGetPayload<{ include: typeof lessonInclude }>;
const lesson = (x: SlotRow): LessonView => ({
  weekday: x.weekday, period: x.period.sequence, startsAt: x.period.startsAt, endsAt: x.period.endsAt,
  subject: x.subject.name, teacher: fullName(x.employee.person), class: x.timetable.section.class.name, section: x.timetable.section.name,
  room: x.room?.name ?? null,
});

const subInclude = {
  timetableSlot: { include: lessonInclude },
  absentEmployee: { include: { person: true } },
  substituteEmployee: { include: { person: true } },
} satisfies Prisma.SubstitutionInclude;
type SubRow = Prisma.SubstitutionGetPayload<{ include: typeof subInclude }>;
const substitutionView = (x: SubRow): SubstitutionView => ({
  id: x.id, date: day(x.date), period: x.timetableSlot.period.sequence, startsAt: x.timetableSlot.period.startsAt,
  class: x.timetableSlot.timetable.section.class.name, section: x.timetableSlot.timetable.section.name, subject: x.timetableSlot.subject.name,
  absent: fullName(x.absentEmployee.person), substitute: x.substituteEmployee ? fullName(x.substituteEmployee.person) : null, status: x.status,
});

@Injectable()
export class Timetables implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
    private readonly notifications: NotificationsService,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  onModuleInit() {
    this.approvals.register('TIMETABLE', {
      approve: (tx, c) => this.publishNow(tx, c.entityId, c.actor),
      reject: async (tx, c) => void (await tx.timetable.update({ where: { id: c.entityId }, data: { status: 'DRAFT', updatedBy: c.actor.userId } })),
    });
  }

  async templates(yearId: string): Promise<PeriodTemplateView[]> {
    const rows = await this.db.periodTemplate.findMany({ where: { academicYearId: yearId }, orderBy: { name: 'asc' }, include: { periods: { orderBy: { sequence: 'asc' } } } });
    return rows.map((t) => ({ id: t.id, name: t.name, days: t.days, periods: t.periods.map((p) => ({ id: p.id, sequence: p.sequence, startsAt: p.startsAt, endsAt: p.endsAt, isBreak: p.isBreak })) }));
  }

  async createTemplate(input: In<typeof periodTemplateSchema>, actor: Actor) {
    if (!(await this.db.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
    try {
      return await this.db.$transaction(async (tx) => {
        const t = await tx.periodTemplate.create({
          data: { academicYearId: input.academicYearId, name: input.name, days: input.days, createdBy: actor.userId, periods: { create: input.periods.map((p, i) => ({ ...p, sequence: i + 1 })) } },
          select: { id: true },
        });
        await audit(tx, actor, { action: 'period_template.created', entityType: 'period_template', entityId: t.id });
        return t;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw errors.conflict('NAME_TAKEN', 'That name is already in use.');
      throw e;
    }
  }

  async create(input: In<typeof timetableSchema>, actor: Actor) {
    const section = await this.db.section.findUnique({ where: { id: input.sectionId }, include: { academicYear: true } });
    const template = await this.db.periodTemplate.findUnique({ where: { id: input.periodTemplateId }, include: { periods: true } });
    if (!section || !template || template.academicYearId !== section.academicYearId) throw errors.notFound();
    if (section.academicYear.status === 'CLOSED') throw errors.rule('YEAR_CLOSED', 'This academic year is closed and can no longer be changed.');
    const periodIds = new Set(template.periods.map((p) => p.id));
    if (input.slots.some((x) => !periodIds.has(x.periodId))) throw errors.notFound();
    const ids = (pick: (x: (typeof input.slots)[number]) => string | undefined) => [...new Set(input.slots.map(pick).filter((x): x is string => !!x))];
    const [employees, subjects, rooms] = [ids((x) => x.employeeId), ids((x) => x.subjectId), ids((x) => x.roomId)];
    if ((await this.db.employee.count({ where: { id: { in: employees } } })) !== employees.length) throw errors.notFound();
    if ((await this.db.subject.count({ where: { id: { in: subjects } } })) !== subjects.length) throw errors.notFound();
    if ((await this.db.room.count({ where: { id: { in: rooms } } })) !== rooms.length) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const t = await tx.timetable.create({
        data: {
          academicYearId: section.academicYearId, sectionId: input.sectionId, periodTemplateId: input.periodTemplateId, effectiveFrom: new Date(input.effectiveFrom), createdBy: actor.userId,
          slots: { create: input.slots.map((x) => ({ ...x, roomId: x.roomId ?? null })) },
        },
        select: { id: true },
      });
      await audit(tx, actor, { action: 'timetable.drafted', entityType: 'timetable', entityId: t.id });
      return t;
    });
  }

  async all(yearId: string): Promise<TimetableListItem[]> {
    const rows = await this.db.timetable.findMany({
      where: { academicYearId: yearId },
      orderBy: { id: 'desc' },
      include: { section: { include: { class: true } }, _count: { select: { slots: true } } },
    });
    return rows.map((t) => ({ id: t.id, sectionId: t.sectionId, class: t.section.class.name, section: t.section.name, effectiveFrom: day(t.effectiveFrom), effectiveTo: t.effectiveTo ? day(t.effectiveTo) : null, status: t.status, lessons: t._count.slots }));
  }

  async lessons(id: string): Promise<LessonView[]> {
    const rows = await this.db.timetableSlot.findMany({ where: { timetableId: id }, include: lessonInclude, orderBy: [{ weekday: 'asc' }, { period: { sequence: 'asc' } }] });
    return rows.map(lesson);
  }

  /** Everything that would stop this timetable from being published, in words a person can act on. */
  async problems(db: Db | Tx, id: string): Promise<string[]> {
    const t = await db.timetable.findUnique({
      where: { id },
      include: { section: { include: { class: true } }, slots: { include: lessonInclude, orderBy: [{ weekday: 'asc' }, { period: { sequence: 'asc' } }] } },
    });
    if (!t) throw errors.notFound();
    const out = new Set<string>();
    const from = t.effectiveFrom;
    const assignments = await db.teachingAssignment.findMany({
      where: { sectionId: t.sectionId, validFrom: { lte: from }, OR: [{ validUntil: null }, { validUntil: { gte: from } }], employee: { status: 'ACTIVE' } },
      select: { employeeId: true, subjectId: true },
    });
    const allowed = new Set(assignments.map((a) => `${a.employeeId}:${a.subjectId}`));
    // Other sections' timetables that are, or will be, in force on or after this one starts.
    const others = await db.timetableSlot.findMany({
      where: {
        timetable: { status: 'PUBLISHED', academicYearId: t.academicYearId, sectionId: { not: t.sectionId }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }] },
      },
      include: lessonInclude,
    });
    const overlaps = (a: SlotRow, b: SlotRow) => a.weekday === b.weekday && a.period.startsAt < b.period.endsAt && b.period.startsAt < a.period.endsAt;
    for (const slot of t.slots) {
      if (slot.period.isBreak) out.add(`Period ${slot.period.sequence} is a break, so it cannot have a lesson in it.`);
      if (!allowed.has(`${slot.employeeId}:${slot.subjectId}`)) out.add(`${fullName(slot.employee.person)} is not assigned to teach ${slot.subject.name} to ${t.section.class.name} ${t.section.name}.`);
      for (const o of others) {
        if (!overlaps(slot, o)) continue;
        const where = `${o.timetable.section.class.name} ${o.timetable.section.name}`;
        if (o.employeeId === slot.employeeId) out.add(`${fullName(slot.employee.person)} is already teaching ${where} on ${WEEKDAYS[slot.weekday]} in period ${o.period.sequence}.`);
        if (slot.roomId && o.roomId === slot.roomId) out.add(`${slot.room!.name} is already used by ${where} on ${WEEKDAYS[slot.weekday]} in period ${o.period.sequence}.`);
      }
    }
    return [...out];
  }

  problemsFor(id: string) {
    return this.problems(this.db, id);
  }
  suggestionsFor(id: string) {
    return this.suggestions(this.db, id);
  }

  async submit(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const t = await tx.timetable.findUnique({ where: { id }, include: { section: { include: { class: true } } } });
      if (!t) throw errors.notFound();
      if (day(t.effectiveFrom) < this.today()) throw errors.rule('EFFECTIVE_DATE_PASSED', 'Choose a start date that is today or later.');
      const problems = await this.problems(tx, id);
      if (problems.length) throw errors.rule('TIMETABLE_HAS_PROBLEMS', problems.join(' '), problems);
      const r = await tx.timetable.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SUBMITTED', updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'Only a draft timetable can be sent for approval.');
      await this.approvals.submit(tx, { process: 'TIMETABLE', entityType: 'timetable', entityId: id, summary: `Timetable for ${t.section.class.name} ${t.section.name} from ${day(t.effectiveFrom)}`, actor });
      return { id, status: 'SUBMITTED' as const };
    });
  }

  private async publishNow(tx: Tx, id: string, actor: Actor): Promise<void> {
    const found = await tx.timetable.findUniqueOrThrow({ where: { id } });
    // One publication at a time per year, so the clash check below sees every other published timetable.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`timetable:${found.academicYearId}`}))`;
    const problems = await this.problems(tx, id);
    if (problems.length) throw errors.rule('TIMETABLE_HAS_PROBLEMS', problems.join(' '), problems);
    const from = found.effectiveFrom;
    await tx.timetable.updateMany({
      where: { sectionId: found.sectionId, status: 'PUBLISHED', effectiveFrom: { gte: from } },
      data: { status: 'SUPERSEDED', updatedBy: actor.userId },
    });
    await tx.timetable.updateMany({
      where: { sectionId: found.sectionId, status: 'PUBLISHED', effectiveFrom: { lt: from }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }] },
      data: { effectiveTo: new Date(from.getTime() - 86_400_000), updatedBy: actor.userId },
    });
    await tx.timetable.update({ where: { id }, data: { status: 'PUBLISHED', updatedBy: actor.userId } });
  }

  async forTeacher(personId: string): Promise<LessonView[]> {
    const rows = await this.db.timetableSlot.findMany({
      where: { employee: { personId }, timetable: inForce(new Date(this.today())) },
      include: lessonInclude,
      orderBy: [{ weekday: 'asc' }, { period: { sequence: 'asc' } }],
    });
    return rows.map(lesson);
  }

  async forChild(personId: string, studentId: string): Promise<LessonView[]> {
    if (!(await guardianOrSelf(this.db, personId, studentId))) throw errors.notFound();
    const rows = await this.db.timetableSlot.findMany({
      where: { timetable: { ...inForce(new Date(this.today())), section: { enrollments: { some: { studentId, status: 'ACTIVE' } } } } },
      include: lessonInclude,
      orderBy: [{ weekday: 'asc' }, { period: { sequence: 'asc' } }],
    });
    return rows.map(lesson);
  }

  // ---- substitution

  async markAbsent(input: In<typeof createSubstitutionsSchema>, actor: Actor): Promise<{ opened: number }> {
    if (!(await this.db.employee.count({ where: { id: input.employeeId } }))) throw errors.notFound();
    const date = new Date(input.date);
    return this.db.$transaction(async (tx) => {
      const slots = await tx.timetableSlot.findMany({
        where: { employeeId: input.employeeId, weekday: date.getUTCDay(), timetable: inForce(date), substitutions: { none: { date, status: { not: 'CANCELLED' } } } },
        select: { id: true },
      });
      const r = await tx.substitution.createMany({
        data: slots.map((x) => ({ date, timetableSlotId: x.id, absentEmployeeId: input.employeeId, reason: input.reason, createdBy: actor.userId })),
        skipDuplicates: true,
      });
      // The reason can be a health matter, so it is not copied into the audit log.
      await audit(tx, actor, { action: 'substitution.opened', entityType: 'employee', entityId: input.employeeId, after: { date: input.date, lessons: r.count } });
      return { opened: r.count };
    });
  }

  async cancelAbsence(input: In<typeof cancelSubstitutionsSchema>, actor: Actor): Promise<{ cancelled: number }> {
    return this.db.$transaction(async (tx) => {
      const r = await tx.substitution.updateMany({
        where: { absentEmployeeId: input.employeeId, date: new Date(input.date), status: { in: ['OPEN', 'ASSIGNED', 'ACCEPTED', 'DECLINED'] } },
        data: { status: 'CANCELLED', updatedBy: actor.userId },
      });
      await audit(tx, actor, { action: 'substitution.cancelled', entityType: 'employee', entityId: input.employeeId, after: { date: input.date, lessons: r.count } });
      return { cancelled: r.count };
    });
  }

  async board(date: string): Promise<SubstitutionView[]> {
    const rows = await this.db.substitution.findMany({
      where: { date: new Date(date), status: { not: 'CANCELLED' } },
      include: subInclude,
      orderBy: [{ timetableSlot: { period: { sequence: 'asc' } } }, { id: 'asc' }],
    });
    return rows.map(substitutionView);
  }

  /** Active teachers who have nothing else in that period on that date, best fit first. */
  async suggestions(db: Db | Tx, id: string): Promise<SubstituteSuggestion[]> {
    const sub = await db.substitution.findUnique({ where: { id }, include: subInclude });
    if (!sub) throw errors.notFound();
    const { date } = sub;
    const slot = sub.timetableSlot;
    const sameTime = { startsAt: { lt: slot.period.endsAt }, endsAt: { gt: slot.period.startsAt } };
    const candidates = await db.employee.findMany({
      where: {
        status: 'ACTIVE', category: 'TEACHING', id: { not: sub.absentEmployeeId },
        slots: { none: { weekday: date.getUTCDay(), period: sameTime, timetable: inForce(date) } },
        covers: { none: { date, status: { in: ['ASSIGNED', 'ACCEPTED'] }, timetableSlot: { period: sameTime } } },
        absences: { none: { date, status: { not: 'CANCELLED' } } },
      },
      include: {
        person: true,
        assignments: { where: { subjectId: slot.subjectId }, select: { id: true } },
        _count: { select: { slots: { where: { weekday: date.getUTCDay(), timetable: inForce(date) } } } },
      },
    });
    return candidates
      .map((e) => ({ employeeId: e.id, name: fullName(e.person), teachesSubject: e.assignments.length > 0, lessonsThatDay: e._count.slots }))
      .sort((a, b) => Number(b.teachesSubject) - Number(a.teachesSubject) || a.lessonsThatDay - b.lessonsThatDay || a.name.localeCompare(b.name));
  }

  async assign(id: string, employeeId: string, actor: Actor): Promise<SubstitutionView> {
    const view = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('substitution_assign'))`;
      const sub = await tx.substitution.findUnique({ where: { id } });
      if (!sub) throw errors.notFound();
      if (sub.status !== 'OPEN' && sub.status !== 'DECLINED') throw errors.rule('INVALID_TRANSITION', `A lesson that is ${sub.status} cannot be given to someone else.`);
      if (!(await this.suggestions(tx, id)).some((x) => x.employeeId === employeeId)) throw errors.rule('TEACHER_NOT_FREE', 'That teacher is not free in this period on this date.');
      const updated = await tx.substitution.update({ where: { id }, data: { substituteEmployeeId: employeeId, status: 'ASSIGNED', updatedBy: actor.userId }, include: subInclude });
      await audit(tx, actor, { action: 'substitution.assigned', entityType: 'substitution', entityId: id, after: { employeeId } });
      return updated;
    });
    const v = substitutionView(view);
    await this.notifications.notify({
      eventKey: 'substitution.assigned', personId: view.substituteEmployee!.personId, dedupeKey: `substitution.assigned:${id}:${employeeId}:${view.updatedAt.toISOString()}`,
      title: 'Can you cover a lesson?', body: `${v.subject} for ${v.class} ${v.section} on ${v.date} at ${v.startsAt}. Please accept or decline under Timetable.`, channels: [],
    });
    return v;
  }

  async mine(personId: string): Promise<SubstitutionView[]> {
    const rows = await this.db.substitution.findMany({
      where: { substituteEmployee: { personId }, status: { in: ['ASSIGNED', 'ACCEPTED'] }, date: { gte: new Date(this.today()) } },
      include: subInclude,
      orderBy: [{ date: 'asc' }, { timetableSlot: { period: { sequence: 'asc' } } }],
    });
    return rows.map(substitutionView);
  }

  async respond(id: string, accept: boolean, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const sub = await tx.substitution.findFirst({ where: { id, substituteEmployee: { personId: auth.personId } } });
      if (!sub) throw errors.notFound();
      const status = accept ? 'ACCEPTED' : 'DECLINED';
      const r = await tx.substitution.updateMany({ where: { id, status: 'ASSIGNED' }, data: { status, updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This request has already been answered or withdrawn.');
      await audit(tx, actor, { action: `substitution.${status.toLowerCase()}`, entityType: 'substitution', entityId: id });
      return { id, status };
    });
  }
}

@Controller()
export class TimetablesController {
  constructor(private readonly timetables: Timetables) {}

  @RequirePermission('timetables.read')
  @Get('period-templates')
  async templates(@Query(new Valid(yearQuerySchema)) q: In<typeof yearQuerySchema>) {
    return list(await this.timetables.templates(q.academicYearId));
  }

  @RequirePermission('timetables.manage')
  @Post('period-templates')
  createTemplate(@Body(new Valid(periodTemplateSchema)) b: In<typeof periodTemplateSchema>, @CurrentActor() actor: Actor) {
    return this.timetables.createTemplate(b, actor);
  }

  @RequirePermission('timetables.read')
  @Get('timetables')
  async all(@Query(new Valid(yearQuerySchema)) q: In<typeof yearQuerySchema>) {
    return list(await this.timetables.all(q.academicYearId));
  }

  @RequirePermission('timetables.manage')
  @Post('timetables')
  create(@Body(new Valid(timetableSchema)) b: In<typeof timetableSchema>, @CurrentActor() actor: Actor) {
    return this.timetables.create(b, actor);
  }

  @RequirePermission('timetables.read')
  @Get('timetables/:id/lessons')
  async lessons(@Param('id', ParseUUIDPipe) id: string) {
    return list(await this.timetables.lessons(id));
  }

  @RequirePermission('timetables.manage')
  @Get('timetables/:id/problems')
  async problems(@Param('id', ParseUUIDPipe) id: string) {
    return list(await this.timetables.problemsFor(id));
  }

  @RequirePermission('timetables.manage')
  @Post('timetables/:id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.timetables.submit(id, actor);
  }

  /** Only the caller's own lessons. */
  @Authenticated()
  @Get('me/timetable')
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.timetables.forTeacher(ctx.personId));
  }

  /** Only for a student the caller is linked to with portal access. */
  @Authenticated()
  @Get('me/children/:id/timetable')
  async child(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.timetables.forChild(ctx.personId, id));
  }

  @RequirePermission('substitutions.manage')
  @Get('substitutions')
  async board(@Query(new Valid(substitutionQuerySchema)) q: In<typeof substitutionQuerySchema>) {
    return list(await this.timetables.board(q.date));
  }

  @RequirePermission('substitutions.manage')
  @Post('substitutions')
  absent(@Body(new Valid(createSubstitutionsSchema)) b: In<typeof createSubstitutionsSchema>, @CurrentActor() actor: Actor) {
    return this.timetables.markAbsent(b, actor);
  }

  @RequirePermission('substitutions.manage')
  @Post('substitutions/cancel')
  @HttpCode(200)
  cancel(@Body(new Valid(cancelSubstitutionsSchema)) b: In<typeof cancelSubstitutionsSchema>, @CurrentActor() actor: Actor) {
    return this.timetables.cancelAbsence(b, actor);
  }

  @RequirePermission('substitutions.manage')
  @Get('substitutions/:id/suggestions')
  async suggestions(@Param('id', ParseUUIDPipe) id: string) {
    return list(await this.timetables.suggestionsFor(id));
  }

  @RequirePermission('substitutions.manage')
  @Post('substitutions/:id/assign')
  @HttpCode(200)
  assign(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(assignSubstituteSchema)) b: In<typeof assignSubstituteSchema>, @CurrentActor() actor: Actor) {
    return this.timetables.assign(id, b.employeeId, actor);
  }

  /** Only substitutions addressed to the caller. */
  @Authenticated()
  @Get('me/substitutions')
  async myCovers(@Auth() ctx: AuthContext) {
    return list(await this.timetables.mine(ctx.personId));
  }

  @Authenticated()
  @Post('substitutions/:id/respond')
  @HttpCode(200)
  respond(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(respondSubstitutionSchema)) b: In<typeof respondSubstitutionSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.timetables.respond(id, b.accept, ctx, actor);
  }
}
