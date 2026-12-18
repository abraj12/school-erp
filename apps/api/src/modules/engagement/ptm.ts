import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import {
  bookSlotSchema, ptmEventSchema, ptmSlotsSchema, slotNotesSchema,
  type ChildPtmEvent, type PtmEventView, type TeacherPtmView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { fullName, list } from '../operations/shared.js';
import { Messaging } from './messaging.js';
import { linkedChild } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;
const view = (e: { id: string; name: string; date: Date }): PtmEventView => ({ id: e.id, name: e.name, date: day(e.date) });

@Injectable()
export class Ptm {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly messaging: Messaging,
    private readonly notifications: NotificationsService,
  ) {}

  async createEvent(input: In<typeof ptmEventSchema>, actor: Actor): Promise<{ id: string }> {
    if (!(await this.db.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const e = await tx.ptmEvent.create({ data: { academicYearId: input.academicYearId, name: input.name, date: new Date(input.date), createdBy: actor.userId }, select: { id: true } });
      await audit(tx, actor, { action: 'ptm.event_created', entityType: 'ptm_event', entityId: e.id, after: { date: input.date } });
      return e;
    });
  }

  async events(): Promise<PtmEventView[]> {
    return (await this.db.ptmEvent.findMany({ orderBy: { date: 'desc' }, take: 50 })).map(view);
  }

  /** Meetings from today on, for a teacher choosing when to be free. */
  async upcoming(): Promise<PtmEventView[]> {
    const today = new Date(istDate(this.clock.now()));
    return (await this.db.ptmEvent.findMany({ where: { date: { gte: today } }, orderBy: { date: 'asc' }, take: 20 })).map(view);
  }

  private async teacher(auth: AuthContext) {
    const e = await this.db.employee.findFirst({ where: { personId: auth.personId, category: 'TEACHING', status: { in: ['ACTIVE', 'ON_NOTICE'] } }, select: { id: true } });
    if (!e) throw errors.forbidden();
    return e.id;
  }

  async publish(eventId: string, input: In<typeof ptmSlotsSchema>, auth: AuthContext, actor: Actor): Promise<{ created: number }> {
    const employeeId = await this.teacher(auth);
    const event = await this.db.ptmEvent.findUnique({ where: { id: eventId } });
    if (!event) throw errors.notFound();
    const first = new Date(input.startsAt);
    const times = Array.from({ length: input.count }, (_, i) => [new Date(first.getTime() + i * input.minutes * 60_000), new Date(first.getTime() + (i + 1) * input.minutes * 60_000)] as const);
    if (times.some(([from]) => istDate(from) !== day(event.date))) throw errors.rule('WRONG_DAY', 'Meeting slots must fall on the day of the meetings.');
    return this.db.$transaction(async (tx) => {
      // One teacher publishing at a time, so two requests cannot both pass the overlap check.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ptm:${eventId}:${employeeId}`}))`;
      const last = times[times.length - 1]![1];
      const clash = await tx.ptmSlot.count({ where: { ptmEventId: eventId, employeeId, cancelledAt: null, startsAt: { lt: last }, endsAt: { gt: first } } });
      if (clash > 0) throw errors.conflict('SLOT_CLASH', 'You already have a meeting slot that overlaps these times.');
      await tx.ptmSlot.createMany({ data: times.map(([startsAt, endsAt]) => ({ ptmEventId: eventId, employeeId, startsAt, endsAt, createdBy: actor.userId })) });
      await audit(tx, actor, { action: 'ptm.slots_published', entityType: 'ptm_event', entityId: eventId, after: { count: input.count } });
      return { created: times.length };
    });
  }

  async mine(eventId: string, auth: AuthContext): Promise<TeacherPtmView> {
    const employeeId = await this.teacher(auth);
    const event = await this.db.ptmEvent.findUnique({ where: { id: eventId } });
    if (!event) throw errors.notFound();
    const slots = await this.db.ptmSlot.findMany({
      where: { ptmEventId: eventId, employeeId, cancelledAt: null }, orderBy: { startsAt: 'asc' },
      include: { student: { include: { person: true } }, bookedBy: true },
    });
    return {
      ...view(event),
      slots: slots.map((x) => ({
        id: x.id, startsAt: x.startsAt.toISOString(), endsAt: x.endsAt.toISOString(),
        student: x.student ? fullName(x.student.person) : null, guardian: x.bookedBy ? fullName(x.bookedBy) : null, notes: x.notes,
      })),
    };
  }

  /** The teacher's own slot, or it does not exist. */
  private async ownSlot(id: string, auth: AuthContext) {
    const employeeId = await this.teacher(auth).catch(() => null);
    const slot = employeeId ? await this.db.ptmSlot.findFirst({ where: { id, employeeId, cancelledAt: null }, include: { ptmEvent: true } }) : null;
    if (!slot) throw errors.notFound();
    return slot;
  }

  async cancel(id: string, auth: AuthContext, actor: Actor) {
    const slot = await this.ownSlot(id, auth);
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM ptm_slots WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.ptmSlot.update({ where: { id }, data: { cancelledAt: this.clock.now(), updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'ptm.slot_cancelled', entityType: 'ptm_slot', entityId: id });
    });
    if (slot.bookedByPersonId) {
      await this.notifications.notify({
        eventKey: 'ptm.cancelled', personId: slot.bookedByPersonId, dedupeKey: `ptm.cancelled:${id}`, channels: [],
        title: 'Your meeting slot was cancelled', body: 'The teacher has cancelled your meeting slot. Please open the parent portal to book another time.',
      });
    }
    return { id };
  }

  async notes(id: string, notes: string, auth: AuthContext, actor: Actor) {
    const slot = await this.ownSlot(id, auth);
    if (!slot.studentId) throw errors.rule('NOT_BOOKED', 'Nobody has booked this slot, so there is no meeting to make notes about.');
    await this.db.$transaction(async (tx) => {
      await tx.ptmSlot.update({ where: { id }, data: { notes, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'ptm.notes_saved', entityType: 'ptm_slot', entityId: id });
    });
    return { id };
  }

  // ---- parents

  async forChild(personId: string, studentId: string): Promise<ChildPtmEvent[]> {
    await linkedChild(this.db, personId, studentId);
    const teachers = await this.messaging.teachersOf(personId, studentId);
    if (teachers.length === 0) return [];
    const today = new Date(istDate(this.clock.now()));
    const events = await this.db.ptmEvent.findMany({ where: { date: { gte: today } }, orderBy: { date: 'asc' }, take: 10 });
    const slots = await this.db.ptmSlot.findMany({
      where: { ptmEventId: { in: events.map((e) => e.id) }, employeeId: { in: teachers.map((x) => x.id) }, cancelledAt: null },
      orderBy: { startsAt: 'asc' },
    });
    return events.map((e) => ({
      ...view(e),
      teachers: teachers.map((tch) => ({
        employeeId: tch.id, name: tch.name,
        slots: slots
          .filter((x) => x.ptmEventId === e.id && x.employeeId === tch.id)
          .map((x) => ({ id: x.id, startsAt: x.startsAt.toISOString(), endsAt: x.endsAt.toISOString(), free: x.studentId === null, mine: x.studentId === studentId })),
      })).filter((x) => x.slots.length > 0),
    }));
  }

  async book(id: string, studentId: string, auth: AuthContext, actor: Actor) {
    await linkedChild(this.db, auth.personId, studentId);
    const slot = await this.db.ptmSlot.findFirst({ where: { id, cancelledAt: null }, include: { ptmEvent: true } });
    if (!slot) throw errors.notFound();
    if (!(await this.messaging.teachersOf(auth.personId, studentId)).some((x) => x.id === slot.employeeId)) throw errors.notFound();
    if (day(slot.ptmEvent.date) < istDate(this.clock.now()) || slot.endsAt.getTime() < this.clock.now().getTime()) throw errors.rule('EVENT_OVER', 'These meetings are over.');
    return this.db.$transaction(async (tx) => {
      // The row lock makes the second of two parents booking at once see the slot as taken.
      await tx.$executeRaw`SELECT 1 FROM ptm_slots WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ptm-child:${slot.ptmEventId}:${slot.employeeId}:${studentId}`}))`;
      const now = await tx.ptmSlot.findUniqueOrThrow({ where: { id } });
      if (now.cancelledAt) throw errors.notFound();
      if (now.studentId) throw errors.conflict('SLOT_TAKEN', 'Someone else has just booked this slot. Please choose another.');
      if (await tx.ptmSlot.count({ where: { ptmEventId: slot.ptmEventId, employeeId: slot.employeeId, studentId, cancelledAt: null } })) {
        throw errors.conflict('ALREADY_BOOKED', 'You already have a slot with this teacher. Release it first to choose another.');
      }
      await tx.ptmSlot.update({ where: { id }, data: { studentId, bookedByPersonId: auth.personId, bookedAt: this.clock.now(), updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'ptm.slot_booked', entityType: 'ptm_slot', entityId: id, after: { studentId } });
      return { id };
    });
  }

  async release(id: string, auth: AuthContext, actor: Actor) {
    // Still the child's guardian with portal access, or the booking is not theirs to give up.
    const own = await this.db.ptmSlot.findFirst({ where: { id, bookedByPersonId: auth.personId, cancelledAt: null }, select: { studentId: true } });
    if (!own?.studentId) throw errors.notFound();
    await linkedChild(this.db, auth.personId, own.studentId);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM ptm_slots WHERE id = ${id}::uuid FOR UPDATE`;
      const slot = await tx.ptmSlot.findFirst({ where: { id, bookedByPersonId: auth.personId, cancelledAt: null } });
      if (!slot?.studentId) throw errors.notFound();
      // A meeting that has started or been written up is a record, not a booking: the teacher's notes stay.
      if (slot.startsAt.getTime() <= this.clock.now().getTime() || slot.notes !== null) {
        throw errors.rule('MEETING_HELD', 'This meeting has already started, so the booking can no longer be given up.');
      }
      await tx.ptmSlot.update({ where: { id }, data: { studentId: null, bookedByPersonId: null, bookedAt: null, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'ptm.slot_released', entityType: 'ptm_slot', entityId: id });
      return { id };
    });
  }
}

@Controller()
export class PtmController {
  constructor(private readonly ptm: Ptm) {}

  @RequirePermission('events.manage')
  @Post('ptm-events')
  create(@Body(new Valid(ptmEventSchema)) b: In<typeof ptmEventSchema>, @CurrentActor() actor: Actor) {
    return this.ptm.createEvent(b, actor);
  }

  @RequirePermission('events.manage')
  @Get('ptm-events')
  async all() {
    return list(await this.ptm.events());
  }

  /** The service checks that the caller is an active teacher. */
  @Authenticated()
  @Get('me/ptm-events')
  async upcoming() {
    return list(await this.ptm.upcoming());
  }

  @Authenticated()
  @Get('me/ptm-events/:id')
  mine(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.ptm.mine(id, ctx);
  }

  @Authenticated()
  @Post('me/ptm-events/:id/slots')
  @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(ptmSlotsSchema)) b: In<typeof ptmSlotsSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.ptm.publish(id, b, ctx, actor);
  }

  @Authenticated()
  @Post('me/ptm-slots/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.ptm.cancel(id, ctx, actor);
  }

  @Authenticated()
  @Put('me/ptm-slots/:id/notes')
  notes(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(slotNotesSchema)) b: In<typeof slotNotesSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.ptm.notes(id, b.notes, ctx, actor);
  }

  @Authenticated()
  @Get('me/children/:id/ptm')
  async forChild(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.ptm.forChild(ctx.personId, id));
  }

  @Authenticated()
  @Post('me/ptm-slots/:id/book')
  book(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(bookSlotSchema)) b: In<typeof bookSlotSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.ptm.book(id, b.studentId, ctx, actor);
  }

  @Authenticated()
  @Post('me/ptm-slots/:id/release')
  @HttpCode(200)
  release(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.ptm.release(id, ctx, actor);
  }
}
