import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { calendarQuerySchema, eventSchema, updateEventSchema, yearQuerySchema, type CalendarItem, type EventView } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import { randomToken, sha256 } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AppRequest, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate, istEnd, istStart, stagesOf } from '../calendar/working-days.js';
import { Authenticated, Public, RequirePermission } from '../iam/http/decorators.js';
import { RateLimiter } from '../iam/infra/rate-limiter.js';
import { emit } from '../platform/events/outbox.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });

const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsTime = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsDate = (date: string) => date.replace(/-/g, '');

@Injectable()
export class Events {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async all(yearId: string): Promise<EventView[]> {
    const rows = await this.db.calendarEvent.findMany({ where: { academicYearId: yearId, kind: 'EVENT' }, orderBy: { startsAt: 'desc' } });
    return rows.map((e) => ({ id: e.id, title: e.title, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt.toISOString(), status: e.status, audience: e.audience as EventView['audience'] }));
  }

  async create(input: In<typeof eventSchema>, actor: Actor) {
    if (!(await this.db.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
    return this.db.calendarEvent.create({
      data: { academicYearId: input.academicYearId, title: input.title, kind: 'EVENT', startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), allDay: false, audience: input.audience as Prisma.InputJsonObject, createdBy: actor.userId },
      select: { id: true },
    });
  }

  /** An event can be changed until it is cancelled, whether or not it has been published. */
  async update(id: string, input: In<typeof updateEventSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.calendarEvent.updateMany({
        where: { id, kind: 'EVENT', status: { in: ['DRAFT', 'PUBLISHED'] } },
        data: { title: input.title, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), audience: input.audience as Prisma.InputJsonObject, updatedBy: actor.userId },
      });
      if (r.count === 0) {
        if (!(await tx.calendarEvent.count({ where: { id, kind: 'EVENT' } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'A cancelled event cannot be changed.');
      }
      await emit(tx, { type: 'event.changed', aggregateType: 'calendar_event', aggregateId: id, payload: {} });
      await audit(tx, actor, { action: 'event.updated', entityType: 'calendar_event', entityId: id });
      return { id };
    });
  }

  async move(id: string, to: 'PUBLISHED' | 'CANCELLED', actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.calendarEvent.updateMany({ where: { id, kind: 'EVENT', status: to === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED' }, data: { status: to, updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.calendarEvent.count({ where: { id, kind: 'EVENT' } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', to === 'PUBLISHED' ? 'Only a draft event can be published.' : 'Only a published event can be cancelled.');
      }
      await emit(tx, { type: 'event.changed', aggregateType: 'calendar_event', aggregateId: id, payload: {} });
      await audit(tx, actor, { action: `event.${to.toLowerCase()}`, entityType: 'calendar_event', entityId: id });
      return { id, status: to };
    });
  }

  /** Everything on one person's calendar: events addressed to them, holidays, and their children's exams. */
  async forUser(userId: string, personId: string, from: string, to: string): Promise<CalendarItem[]> {
    const isStaff = (await this.db.userRole.count({ where: { userId, status: 'ACTIVE', role: { key: { notIn: ['PARENT', 'STUDENT'] } } } })) > 0;
    const children = await this.db.enrollment.findMany({
      where: { status: 'ACTIVE', student: { status: 'ACTIVE', guardians: { some: { portalAccess: true, guardian: { personId } } } } },
      select: { section: { select: { classId: true, class: { select: { stage: true } } } } },
    });
    const classIds = new Set(children.map((c) => c.section.classId));
    const stages = new Set(children.map((c) => c.section.class.stage));

    const rows = await this.db.calendarEvent.findMany({
      where: { status: 'PUBLISHED', kind: { in: ['EVENT', 'HOLIDAY'] }, startsAt: { lte: istEnd(to) }, endsAt: { gte: istStart(from) } },
    });
    const items: CalendarItem[] = [];
    for (const e of rows) {
      if (e.kind === 'HOLIDAY') {
        const only = stagesOf(e.audience);
        if (!isStaff && only && !only.some((x) => stages.has(x))) continue;
        items.push({ id: e.id, kind: 'HOLIDAY', title: e.title, startsAt: istDate(e.startsAt), endsAt: istDate(e.endsAt), allDay: true });
        continue;
      }
      const a = e.audience as EventView['audience'];
      const forParents = a.guardians && classIds.size > 0 && ('all' in a.guardians || a.guardians.classIds.some((c) => classIds.has(c)));
      if (!(forParents || (a.staff && isStaff))) continue;
      items.push({ id: e.id, kind: 'EVENT', title: e.title, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt.toISOString(), allDay: false });
    }
    if (classIds.size > 0 || isStaff) {
      const papers = await this.db.examPaper.findMany({
        where: {
          date: { gte: new Date(from), lte: new Date(to) },
          exam: { status: { notIn: ['DRAFT'] } },
          ...(isStaff ? {} : { classSubject: { classId: { in: [...classIds] } } }),
        },
        include: { exam: true, classSubject: { include: { subject: true, class: true } } },
      });
      for (const p of papers) {
        const start = new Date(`${day(p.date)}T${p.startsAt}:00+05:30`);
        items.push({ id: p.id, kind: 'EXAM', title: `${p.exam.name}: ${p.classSubject.subject.name}, ${p.classSubject.class.name}`, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + p.durationMin * 60_000).toISOString(), allDay: false });
      }
    }
    return items.sort((x, y) => x.startsAt.localeCompare(y.startsAt));
  }

  /** Issues a new private subscription link and switches off any earlier one. */
  async newFeed(auth: AuthContext): Promise<{ path: string }> {
    const token = randomToken();
    await this.db.$transaction([
      this.db.calendarFeedToken.updateMany({ where: { userId: auth.userId, revokedAt: null }, data: { revokedAt: this.clock.now() } }),
      this.db.calendarFeedToken.create({ data: { userId: auth.userId, tokenHash: sha256(token) } }),
    ]);
    return { path: `/api/v1/public/calendar-feed/${token}` };
  }

  async revokeFeed(auth: AuthContext): Promise<void> {
    await this.db.calendarFeedToken.updateMany({ where: { userId: auth.userId, revokedAt: null }, data: { revokedAt: this.clock.now() } });
  }

  async feed(token: string): Promise<string> {
    const row = await this.db.calendarFeedToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.revokedAt) throw errors.notFound();
    const user = await this.db.user.findFirst({ where: { id: row.userId, status: 'ACTIVE' }, select: { id: true, personId: true } });
    if (!user) throw errors.notFound();
    const now = this.clock.now().getTime();
    const items = await this.forUser(user.id, user.personId, istDate(new Date(now - 30 * 86_400_000)), istDate(new Date(now + 330 * 86_400_000)));
    const stamp = icsTime(this.clock.now().toISOString());
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//School ERP//EN', 'CALSCALE:GREGORIAN'];
    for (const i of items) {
      lines.push('BEGIN:VEVENT', `UID:${i.id}@school-erp`, `DTSTAMP:${stamp}`);
      if (i.allDay) {
        lines.push(`DTSTART;VALUE=DATE:${icsDate(i.startsAt)}`, `DTEND;VALUE=DATE:${icsDate(day(new Date(Date.parse(i.endsAt) + 86_400_000)))}`);
      } else {
        lines.push(`DTSTART:${icsTime(i.startsAt)}`, `DTEND:${icsTime(i.endsAt)}`);
      }
      lines.push(`SUMMARY:${icsText(i.title)}`, 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }
}

@Controller()
export class EventsController {
  constructor(
    private readonly events: Events,
    private readonly limiter: RateLimiter,
  ) {}

  @RequirePermission('events.manage')
  @Get('events')
  async all(@Query(new Valid(yearQuerySchema)) q: In<typeof yearQuerySchema>) {
    return list(await this.events.all(q.academicYearId));
  }

  @RequirePermission('events.manage')
  @Post('events')
  create(@Body(new Valid(eventSchema)) b: In<typeof eventSchema>, @CurrentActor() actor: Actor) {
    return this.events.create(b, actor);
  }

  @RequirePermission('events.manage')
  @Patch('events/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateEventSchema)) b: In<typeof updateEventSchema>, @CurrentActor() actor: Actor) {
    return this.events.update(id, b, actor);
  }

  @RequirePermission('events.manage')
  @Post('events/:id/publish')
  @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.events.move(id, 'PUBLISHED', actor);
  }

  @RequirePermission('events.manage')
  @Post('events/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.events.move(id, 'CANCELLED', actor);
  }

  /** Only what is addressed to the caller. */
  @Authenticated()
  @Get('me/calendar')
  async mine(@Query(new Valid(calendarQuerySchema)) q: In<typeof calendarQuerySchema>, @Auth() ctx: AuthContext) {
    return list(await this.events.forUser(ctx.userId, ctx.personId, q.from, q.to));
  }

  @Authenticated()
  @Post('me/calendar-feed')
  newFeed(@Auth() ctx: AuthContext) {
    return this.events.newFeed(ctx);
  }

  @Authenticated()
  @Delete('me/calendar-feed')
  @HttpCode(204)
  async revokeFeed(@Auth() ctx: AuthContext) {
    await this.events.revokeFeed(ctx);
  }

  /** Calendar apps cannot sign in, so the unguessable token in the path is the credential. */
  @Public()
  @Get('public/calendar-feed/:token')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  async feed(@Param('token') token: string, @Req() req: AppRequest) {
    await this.limiter.hit(`calendar-feed:${req.ip}`, 120, 10);
    return this.events.feed(token.slice(0, 200));
  }
}
