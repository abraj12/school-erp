import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  boardingSchema, createTripSchema, endSeatSchema, endTripSchema, locationSchema, routeSchema, transportAllocationSchema, tripTemplateSchema, vehicleSchema,
  type ChildBus, type FleetBus, type RiderView, type RouteView, type TransportOptions, type TripTemplateView, type TripView, type VehicleView,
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
import { fullName, isoDay, isUniqueViolation, list, myEmployee } from '../operations/shared.js';
import { emit } from '../platform/events/outbox.js';

type In<S extends z.ZodType> = z.output<S>;
const onStaff = { status: { in: ['ACTIVE', 'ON_NOTICE'] as ('ACTIVE' | 'ON_NOTICE')[] } };
const activeOn = (date: Date) => ({ validFrom: { lte: date }, OR: [{ validUntil: null }, { validUntil: { gte: date } }] });

@Injectable()
export class Transport {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  private assertFit(v: { status: string; insuranceUntil: Date; fitnessUntil: Date; registrationNo: string }, date: string) {
    if (v.status !== 'ACTIVE') throw errors.rule('VEHICLE_NOT_FIT', `${v.registrationNo} is not in service.`);
    if (isoDay(v.insuranceUntil) < date) throw errors.rule('VEHICLE_NOT_FIT', `The insurance on ${v.registrationNo} ran out on ${isoDay(v.insuranceUntil)}. It cannot carry children until it is renewed.`);
    if (isoDay(v.fitnessUntil) < date) throw errors.rule('VEHICLE_NOT_FIT', `The fitness certificate of ${v.registrationNo} ran out on ${isoDay(v.fitnessUntil)}. It cannot carry children until it is renewed.`);
  }

  async vehicles(): Promise<VehicleView[]> {
    const today = this.today();
    const rows = await this.db.vehicle.findMany({ orderBy: { registrationNo: 'asc' } });
    return rows.map((v) => ({ id: v.id, registrationNo: v.registrationNo, capacity: v.capacity, insuranceUntil: isoDay(v.insuranceUntil), fitnessUntil: isoDay(v.fitnessUntil), fit: v.status === 'ACTIVE' && isoDay(v.insuranceUntil) >= today && isoDay(v.fitnessUntil) >= today }));
  }

  async addVehicle(input: In<typeof vehicleSchema>, actor: Actor) {
    try {
      return await this.db.vehicle.create({ data: { ...input, insuranceUntil: new Date(input.insuranceUntil), fitnessUntil: new Date(input.fitnessUntil), createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('VEHICLE_EXISTS', 'A vehicle with this registration number already exists.');
      throw e;
    }
  }

  async routes(): Promise<RouteView[]> {
    const rows = await this.db.transportRoute.findMany({ orderBy: { code: 'asc' }, include: { routeStopRoute: { orderBy: { sequence: 'asc' } } } });
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, stops: r.routeStopRoute.map((x) => ({ id: x.id, name: x.name })) }));
  }

  async addRoute(input: In<typeof routeSchema>, actor: Actor) {
    try {
      return await this.db.transportRoute.create({ data: { code: input.code, name: input.name, createdBy: actor.userId, routeStopRoute: { create: input.stops.map((name, i) => ({ name, sequence: i + 1, createdBy: actor.userId })) } }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('ROUTE_EXISTS', 'A route with this code already exists.');
      throw e;
    }
  }

  async templates(): Promise<TripTemplateView[]> {
    const today = new Date(this.today());
    const rows = await this.db.tripTemplate.findMany({
      orderBy: { startsAt: 'asc' },
      include: { route: true, vehicle: true, driver: { include: { person: true } }, _count: { select: { transportAllocationTripTemplate: { where: activeOn(today) } } } },
    });
    return rows.map((x) => ({ id: x.id, route: x.route.name, routeId: x.routeId, direction: x.direction, vehicle: x.vehicle.registrationNo, driver: fullName(x.driver.person), startsAt: x.startsAt, students: x._count.transportAllocationTripTemplate, capacity: x.vehicle.capacity }));
  }

  async options(): Promise<TransportOptions> {
    const staff = await this.db.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] } }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    const students = await this.db.student.findMany({ where: { status: 'ACTIVE' }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    return { staff: staff.map((e) => ({ id: e.id, name: fullName(e.person) })), students: students.map((x) => ({ id: x.id, name: `${fullName(x.person)} (${x.admissionNo})` })) };
  }

  async addTemplate(input: In<typeof tripTemplateSchema>, actor: Actor) {
    const v = await this.db.vehicle.findUnique({ where: { id: input.vehicleId } });
    if (!v || !(await this.db.transportRoute.count({ where: { id: input.routeId } }))) throw errors.notFound();
    const staff = [input.driverId, ...(input.attendantId ? [input.attendantId] : [])];
    if ((await this.db.employee.count({ where: { id: { in: staff }, status: { in: ['ACTIVE', 'ON_NOTICE'] } } })) !== new Set(staff).size) throw errors.notFound();
    this.assertFit(v, this.today());
    return this.db.tripTemplate.create({ data: { ...input, attendantId: input.attendantId ?? null, createdBy: actor.userId }, select: { id: true } });
  }

  async allocate(input: In<typeof transportAllocationSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      // The run's row is the lock for its seats.
      await tx.$executeRaw`SELECT 1 FROM trip_templates WHERE id = ${input.tripTemplateId}::uuid FOR UPDATE`;
      const template = await tx.tripTemplate.findUnique({ where: { id: input.tripTemplateId }, include: { vehicle: true } });
      if (!template) throw errors.notFound();
      if (!(await tx.routeStop.count({ where: { id: input.stopId, routeId: template.routeId } }))) throw errors.notFound();
      if (!(await tx.student.count({ where: { id: input.studentId, status: 'ACTIVE' } }))) throw errors.notFound();
      const from = new Date(input.validFrom);
      const open = { OR: [{ validUntil: null }, { validUntil: { gte: from } }] };
      if (await tx.transportAllocation.count({ where: { studentId: input.studentId, ...open, tripTemplate: { direction: template.direction } } })) throw errors.rule('ALREADY_ALLOCATED', 'This child already has a seat in this direction. End that one first.');
      const taken = await tx.transportAllocation.count({ where: { tripTemplateId: template.id, ...open } });
      if (taken >= template.vehicle.capacity) throw errors.rule('BUS_FULL', `All ${template.vehicle.capacity} seats on ${template.vehicle.registrationNo} are taken for this run.`);
      return tx.transportAllocation.create({ data: { ...input, validFrom: from, createdBy: actor.userId }, select: { id: true } });
    });
  }

  async riders(templateId: string): Promise<RiderView[]> {
    if (!(await this.db.tripTemplate.count({ where: { id: templateId } }))) throw errors.notFound();
    const rows = await this.db.transportAllocation.findMany({
      where: { tripTemplateId: templateId, OR: [{ validUntil: null }, { validUntil: { gte: new Date(this.today()) } }] },
      orderBy: { student: { person: { firstName: 'asc' } } },
      include: { stop: true, student: { include: { person: true } } },
    });
    return rows.map((a) => ({ id: a.id, student: fullName(a.student.person), stop: a.stop.name, validFrom: isoDay(a.validFrom), validUntil: a.validUntil ? isoDay(a.validUntil) : null }));
  }

  /** Records a child's last day on a run. An end date can be brought earlier, never pushed later: that is a new seat. */
  async endSeat(id: string, lastDay: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM transport_allocations WHERE id = ${id}::uuid FOR UPDATE`;
      const a = await tx.transportAllocation.findUnique({ where: { id } });
      if (!a) throw errors.notFound();
      if (lastDay < isoDay(a.validFrom)) throw errors.rule('BEFORE_SEAT_BEGAN', `This seat begins on ${isoDay(a.validFrom)}. The last day cannot be before that.`);
      // A date in the past would take days that are already owed off the invoice run.
      if (lastDay < this.today()) throw errors.rule('LAST_DAY_IN_THE_PAST', 'The last day on the bus cannot be before today. If a child stopped riding earlier, ask the Accountant to adjust their fees.');
      if (a.validUntil && lastDay > isoDay(a.validUntil)) throw errors.rule('SEAT_ALREADY_ENDED', `This seat already ends on ${isoDay(a.validUntil)}. To keep the child on the bus for longer, give them a new seat from the day after.`);
      await tx.transportAllocation.update({ where: { id }, data: { validUntil: new Date(lastDay), updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'transport_allocation.ended', entityType: 'transport_allocation', entityId: id, before: { lastDay: a.validUntil ? isoDay(a.validUntil) : null }, after: { lastDay } });
      return { id };
    });
  }

  async addTrip(input: In<typeof createTripSchema>, actor: Actor) {
    const template = await this.db.tripTemplate.findUnique({ where: { id: input.tripTemplateId }, include: { vehicle: true } });
    if (!template) throw errors.notFound();
    this.assertFit(template.vehicle, input.date);
    const date = new Date(input.date);
    return this.db.trip.upsert({
      where: { tripTemplateId_date: { tripTemplateId: template.id, date } },
      create: { tripTemplateId: template.id, date, vehicleId: template.vehicleId, driverId: template.driverId, attendantId: template.attendantId, createdBy: actor.userId },
      update: {},
      select: { id: true },
    });
  }

  private async views(where: Prisma.TripWhereInput): Promise<TripView[]> {
    const rows = await this.db.trip.findMany({
      where, orderBy: [{ date: 'desc' }, { id: 'asc' }], take: 100,
      include: { vehicle: true, boardingEventTrip: true, tripTemplate: { include: { route: true, transportAllocationTripTemplate: { include: { stop: true, student: { include: { person: true } } } } } } },
    });
    return rows.map((x) => {
      const marks = new Map(x.boardingEventTrip.map((e) => [e.studentId, e.kind]));
      const riding = x.tripTemplate.transportAllocationTripTemplate.filter((a) => a.validFrom <= x.date && (!a.validUntil || a.validUntil >= x.date));
      return {
        id: x.id, date: isoDay(x.date), route: x.tripTemplate.route.name, direction: x.tripTemplate.direction, vehicle: x.vehicle.registrationNo, startsAt: x.tripTemplate.startsAt, status: x.status,
        students: riding.map((a) => ({ id: a.studentId, name: fullName(a.student.person), stop: a.stop.name, mark: marks.get(a.studentId) ?? null })).sort((a, b) => a.name.localeCompare(b.name)),
      };
    });
  }

  today_() {
    return this.views({ date: new Date(this.today()) });
  }

  mine(personId: string) {
    return this.views({ date: new Date(this.today()), OR: [{ driver: { personId, ...onStaff } }, { attendant: { personId, ...onStaff } }] });
  }

  private async own(tx: Db | Tx, id: string, personId: string) {
    const me = await myEmployee(tx, personId);
    const trip = await tx.trip.findFirst({ where: { id, OR: [{ driverId: me.id }, { attendantId: me.id }] } });
    if (!trip) throw errors.notFound();
    return trip;
  }

  async start(id: string, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await this.own(tx, id, auth.personId);
      const r = await tx.trip.updateMany({ where: { id, status: 'SCHEDULED' }, data: { status: 'LIVE', startedAt: this.clock.now(), updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This trip has already been started or cancelled.');
      await audit(tx, actor, { action: 'trip.started', entityType: 'trip', entityId: id });
      return { id, status: 'LIVE' as const };
    });
  }

  async mark(id: string, input: In<typeof boardingSchema>, auth: AuthContext) {
    return this.db.$transaction(async (tx) => {
      const trip = await this.own(tx, id, auth.personId);
      if (trip.status !== 'LIVE') throw errors.rule('TRIP_NOT_LIVE', 'Start the trip before marking children.');
      if (!(await tx.transportAllocation.count({ where: { studentId: input.studentId, tripTemplateId: trip.tripTemplateId, ...activeOn(trip.date) } }))) throw errors.notFound();
      const now = this.clock.now();
      const before = await tx.boardingEvent.findUnique({ where: { tripId_studentId: { tripId: id, studentId: input.studentId } } });
      if (before?.kind === input.kind) return { id: before.id };
      const e = await tx.boardingEvent.upsert({
        where: { tripId_studentId: { tripId: id, studentId: input.studentId } },
        create: { tripId: id, studentId: input.studentId, kind: input.kind, occurredAt: now, createdBy: auth.userId },
        update: { kind: input.kind, occurredAt: now, updatedBy: auth.userId },
        select: { id: true },
      });
      await emit(tx, { type: 'boarding.recorded', aggregateType: 'trip_boarding_event', aggregateId: e.id, payload: {} });
      return e;
    });
  }

  async end(id: string, busChecked: boolean, auth: AuthContext, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM trips WHERE id = ${id}::uuid FOR UPDATE`;
      const trip = await this.own(tx, id, auth.personId);
      if (trip.status !== 'LIVE') throw errors.rule('TRIP_NOT_LIVE', 'This trip is not running.');
      const marked = (await tx.boardingEvent.findMany({ where: { tripId: id }, select: { studentId: true } })).map((e) => e.studentId);
      const missing = await tx.transportAllocation.findMany({ where: { tripTemplateId: trip.tripTemplateId, ...activeOn(trip.date), studentId: { notIn: marked } }, include: { student: { include: { person: true } } } });
      if (missing.length) throw errors.rule('CHILDREN_UNACCOUNTED', `Mark every child before ending the trip. Still to mark: ${missing.map((a) => fullName(a.student.person)).join(', ')}.`);
      if (!busChecked) throw errors.rule('BUS_NOT_CHECKED', 'Walk to the back of the bus and check that no child is still on it, then confirm.');
      // The position goes with the trip: nobody needs to know where this bus was once it is over.
      await tx.trip.update({ where: { id }, data: { status: 'COMPLETED', endedAt: this.clock.now(), lat: null, lng: null, locatedAt: null, updatedBy: auth.userId } });
      await audit(tx, actor, { action: 'trip.completed', entityType: 'trip', entityId: id });
      return { id, status: 'COMPLETED' as const };
    });
  }

  async locate(id: string, input: In<typeof locationSchema>, auth: AuthContext) {
    await this.own(this.db, id, auth.personId);
    const r = await this.db.trip.updateMany({ where: { id, status: 'LIVE' }, data: { lat: input.lat, lng: input.lng, locatedAt: this.clock.now() } });
    if (r.count === 0) throw errors.rule('TRIP_NOT_LIVE', 'Location is shared only while the trip is running.');
    return { ok: true };
  }

  /** Every bus on the road now, for the transport manager. Positions are live only: they are cleared when a trip ends. */
  async fleet(): Promise<FleetBus[]> {
    const now = this.clock.now().getTime();
    const trips = await this.db.trip.findMany({
      where: { status: 'LIVE' }, orderBy: { startedAt: 'asc' },
      include: { vehicle: true, driver: { include: { person: true } }, tripTemplate: { include: { route: true, _count: { select: { transportAllocationTripTemplate: true } } } } },
    });
    return trips.map((x) => {
      const heard = x.locatedAt ?? x.startedAt;
      return {
        tripId: x.id, route: x.tripTemplate.route.name, direction: x.tripTemplate.direction, vehicle: x.vehicle.registrationNo, driver: fullName(x.driver.person),
        riders: x.tripTemplate._count.transportAllocationTripTemplate, lat: x.lat, lng: x.lng, lastHeardAt: x.locatedAt?.toISOString() ?? null,
        quiet: !!heard && now - heard.getTime() > 5 * 60_000,
      };
    });
  }

  async busFor(personId: string, studentId: string): Promise<ChildBus> {
    if (!(await this.db.studentGuardian.count({ where: { studentId, portalAccess: true, guardian: { personId } } }))) throw errors.notFound();
    const date = new Date(this.today());
    const trip = await this.db.trip.findFirst({
      where: { date, status: 'LIVE', lat: { not: null }, tripTemplate: { transportAllocationTripTemplate: { some: { studentId, ...activeOn(date) } } } },
      include: { vehicle: true },
    });
    if (!trip || trip.lat === null || trip.lng === null || !trip.locatedAt) return { bus: null };
    return { bus: { registrationNo: trip.vehicle.registrationNo, lat: trip.lat, lng: trip.lng, at: trip.locatedAt.toISOString() } };
  }
}

@Controller()
export class TransportController {
  constructor(private readonly transport: Transport) {}

  @RequirePermission('transport.manage')
  @Get('transport/vehicles')
  async vehicles() {
    return list(await this.transport.vehicles());
  }

  @RequirePermission('transport.manage')
  @Post('transport/vehicles')
  addVehicle(@Body(new Valid(vehicleSchema)) b: In<typeof vehicleSchema>, @CurrentActor() actor: Actor) {
    return this.transport.addVehicle(b, actor);
  }

  @RequirePermission('transport.manage')
  @Get('transport/routes')
  async routes() {
    return list(await this.transport.routes());
  }

  @RequirePermission('transport.manage')
  @Post('transport/routes')
  addRoute(@Body(new Valid(routeSchema)) b: In<typeof routeSchema>, @CurrentActor() actor: Actor) {
    return this.transport.addRoute(b, actor);
  }

  @RequirePermission('transport.manage')
  @Get('transport/options')
  options() {
    return this.transport.options();
  }

  @RequirePermission('transport.manage')
  @Get('transport/trip-templates')
  async templates() {
    return list(await this.transport.templates());
  }

  @RequirePermission('transport.manage')
  @Post('transport/trip-templates')
  addTemplate(@Body(new Valid(tripTemplateSchema)) b: In<typeof tripTemplateSchema>, @CurrentActor() actor: Actor) {
    return this.transport.addTemplate(b, actor);
  }

  @RequirePermission('transport.manage')
  @Post('transport/allocations')
  allocate(@Body(new Valid(transportAllocationSchema)) b: In<typeof transportAllocationSchema>, @CurrentActor() actor: Actor) {
    return this.transport.allocate(b, actor);
  }

  @RequirePermission('transport.manage')
  @Get('transport/trip-templates/:id/riders')
  async riders(@Param('id', ParseUUIDPipe) id: string) {
    return list(await this.transport.riders(id));
  }

  @RequirePermission('transport.manage')
  @Post('transport/allocations/:id/end')
  @HttpCode(200)
  endSeat(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(endSeatSchema)) b: In<typeof endSeatSchema>, @CurrentActor() actor: Actor) {
    return this.transport.endSeat(id, b.lastDay, actor);
  }

  @RequirePermission('transport.manage')
  @Get('transport/fleet')
  async fleet() {
    return list(await this.transport.fleet());
  }

  @RequirePermission('transport.manage')
  @Get('transport/trips')
  async trips() {
    return list(await this.transport.today_());
  }

  @RequirePermission('transport.manage')
  @Post('transport/trips')
  addTrip(@Body(new Valid(createTripSchema)) b: In<typeof createTripSchema>, @CurrentActor() actor: Actor) {
    return this.transport.addTrip(b, actor);
  }

  /** Only trips on which the caller is the driver or the attendant. */
  @Authenticated()
  @Get('me/trips')
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.transport.mine(ctx.personId));
  }

  @Authenticated()
  @Post('me/trips/:id/start')
  @HttpCode(200)
  start(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.transport.start(id, ctx, actor);
  }

  @Authenticated()
  @Post('me/trips/:id/boarding')
  @HttpCode(200)
  mark(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(boardingSchema)) b: In<typeof boardingSchema>, @Auth() ctx: AuthContext) {
    return this.transport.mark(id, b, ctx);
  }

  @Authenticated()
  @Post('me/trips/:id/location')
  @HttpCode(200)
  locate(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(locationSchema)) b: In<typeof locationSchema>, @Auth() ctx: AuthContext) {
    return this.transport.locate(id, b, ctx);
  }

  @Authenticated()
  @Post('me/trips/:id/end')
  @HttpCode(200)
  end(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(endTripSchema)) b: In<typeof endTripSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.transport.end(id, b.busChecked, ctx, actor);
  }

  /** Where the bus is, only for a linked child and only while that child's trip is running. */
  @Authenticated()
  @Get('me/children/:id/bus')
  bus(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.transport.busFor(ctx.personId, id);
  }
}
