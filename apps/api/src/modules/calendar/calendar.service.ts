import { Inject, Injectable } from '@nestjs/common';
import type {
  HolidayView, SessionConfigView, TermView,
  createHolidaySchema, createTermSchema, workingDaysQuerySchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import type { AcademicYear } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate, istEnd, istStart, stagesOf, workingDates } from './working-days.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class CalendarService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async sessionConfig(yearId: string): Promise<SessionConfigView> {
    const c = await this.db.sessionConfig.findUnique({ where: { academicYearId: yearId } });
    if (!c) throw errors.notFound();
    return { weeklyOff: c.weeklyOff, leaveTreatment: c.leaveTreatment };
  }

  async saveSessionConfig(yearId: string, input: SessionConfigView, actor: Actor): Promise<SessionConfigView> {
    return this.db.$transaction(async (tx) => {
      await this.lockOpenYear(tx, yearId);
      const before = await tx.sessionConfig.findUniqueOrThrow({ where: { academicYearId: yearId } });
      await tx.sessionConfig.update({ where: { academicYearId: yearId }, data: { ...input, updatedBy: actor.userId } });
      await audit(tx, actor, {
        action: 'session_config.updated', entityType: 'academic_year', entityId: yearId,
        before: { weeklyOff: before.weeklyOff, leaveTreatment: before.leaveTreatment }, after: input,
      });
      return input;
    });
  }

  async terms(yearId: string): Promise<TermView[]> {
    const rows = await this.db.term.findMany({ where: { academicYearId: yearId }, orderBy: { startsOn: 'asc' } });
    return rows.map((r) => ({ id: r.id, name: r.name, startsOn: day(r.startsOn), endsOn: day(r.endsOn) }));
  }

  async createTerm(yearId: string, input: In<typeof createTermSchema>, actor: Actor): Promise<TermView> {
    return this.db.$transaction(async (tx) => {
      // The year row lock serialises term changes, which is what makes the overlap check safe.
      const year = await this.lockOpenYear(tx, yearId);
      this.assertInside(year, input.startsOn, input.endsOn);
      const clash = await tx.term.findFirst({
        where: { academicYearId: yearId, startsOn: { lte: new Date(input.endsOn) }, endsOn: { gte: new Date(input.startsOn) } },
      });
      if (clash) throw errors.conflict('TERM_OVERLAP', `These dates overlap ${clash.name}.`);
      const t = await tx.term.create({
        data: { academicYearId: yearId, name: input.name, startsOn: new Date(input.startsOn), endsOn: new Date(input.endsOn), createdBy: actor.userId },
      });
      await audit(tx, actor, { action: 'term.created', entityType: 'term', entityId: t.id, after: input });
      return { id: t.id, ...input };
    });
  }

  async deleteTerm(id: string, actor: Actor): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const t = await tx.term.findUnique({ where: { id } });
      if (!t) throw errors.notFound();
      await this.lockOpenYear(tx, t.academicYearId);
      await tx.term.delete({ where: { id } });
      await audit(tx, actor, { action: 'term.deleted', entityType: 'term', entityId: id, before: { name: t.name } });
    });
  }

  async workingDays(q: In<typeof workingDaysQuerySchema>): Promise<{ dates: string[] }> {
    const cls = await this.db.schoolClass.findUnique({ where: { id: q.classId } });
    if (!cls) throw errors.notFound();
    const years = await this.db.academicYear.findMany({
      where: { startsOn: { lte: new Date(q.to) }, endsOn: { gte: new Date(q.from) } },
      orderBy: { startsOn: 'asc' },
    });
    const all = new Set<string>();
    for (const y of years) {
      for (const d of await workingDates(this.db, { academicYearId: y.id, stage: cls.stage, from: q.from, to: q.to })) all.add(d);
    }
    return { dates: [...all].sort() };
  }

  async holidays(yearId: string): Promise<HolidayView[]> {
    const rows = await this.db.calendarEvent.findMany({
      where: { academicYearId: yearId, status: 'PUBLISHED', kind: { in: ['HOLIDAY', 'WORKING_DAY'] } },
      orderBy: { startsAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id, kind: r.kind as HolidayView['kind'], title: r.title,
      from: istDate(r.startsAt), to: istDate(r.endsAt), stages: stagesOf(r.audience),
    }));
  }

  async declare(input: In<typeof createHolidaySchema>, actor: Actor): Promise<HolidayView> {
    return this.db.$transaction(async (tx) => {
      const year = await this.lockOpenYear(tx, input.academicYearId);
      this.assertInside(year, input.from, input.to);
      if (input.kind === 'HOLIDAY') {
        const registers = await tx.attendanceRegister.findMany({
          where: {
            voidedAt: null,
            date: { gte: new Date(input.from), lte: new Date(input.to) },
            section: {
              academicYearId: input.academicYearId,
              ...(input.stages ? { class: { stage: { in: input.stages } } } : {}),
            },
          },
          select: { id: true },
        });
        if (registers.length > 0 && !input.confirmVoid) {
          throw errors.conflict('ATTENDANCE_EXISTS', registers.length === 1
            ? 'Attendance has already been taken for 1 register on these dates. Confirm to set it aside.'
            : `Attendance has already been taken for ${registers.length} registers on these dates. Confirm to set them aside.`);
        }
        if (registers.length > 0) {
          await tx.attendanceRegister.updateMany({
            where: { id: { in: registers.map((r) => r.id) } },
            data: { voidedAt: this.clock.now(), updatedBy: actor.userId },
          });
          for (const r of registers) {
            await audit(tx, actor, { action: 'attendance.voided', entityType: 'attendance_register', entityId: r.id, reason: input.title });
          }
        }
      }
      const e = await tx.calendarEvent.create({
        data: {
          academicYearId: input.academicYearId, title: input.title, kind: input.kind,
          startsAt: istStart(input.from), endsAt: istEnd(input.to),
          audience: input.stages ? { stages: input.stages } : {},
          affectsAttendance: true, status: 'PUBLISHED', createdBy: actor.userId,
        },
      });
      await audit(tx, actor, { action: 'holiday.declared', entityType: 'calendar_event', entityId: e.id, after: { kind: input.kind, title: input.title, from: input.from, to: input.to } });
      return { id: e.id, kind: input.kind, title: input.title, from: input.from, to: input.to, stages: input.stages ?? null };
    });
  }

  async cancel(id: string, actor: Actor): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const e = await tx.calendarEvent.findFirst({ where: { id, status: 'PUBLISHED', kind: { in: ['HOLIDAY', 'WORKING_DAY'] } } });
      if (!e) throw errors.notFound();
      await this.lockOpenYear(tx, e.academicYearId);
      await tx.calendarEvent.update({ where: { id }, data: { status: 'CANCELLED', updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'holiday.cancelled', entityType: 'calendar_event', entityId: id, before: { title: e.title } });
    });
  }

  private assertInside(year: AcademicYear, from: string, to: string) {
    if (from < day(year.startsOn) || to > day(year.endsOn)) {
      throw errors.rule('OUTSIDE_ACADEMIC_YEAR', `These dates are outside ${year.name}.`);
    }
  }

  private async lockOpenYear(tx: Tx, id: string): Promise<AcademicYear> {
    await tx.$executeRaw`SELECT 1 FROM academic_years WHERE id = ${id}::uuid FOR UPDATE`;
    const year = await tx.academicYear.findUnique({ where: { id } });
    if (!year) throw errors.notFound();
    if (year.status === 'CLOSED') throw errors.rule('YEAR_CLOSED', 'This academic year is closed and can no longer be changed.');
    return year;
  }
}
