import { Body, Controller, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  bookingDecisionSchema, createBookingSchema, createBuildingSchema, createRoomSchema,
  type BookingView, type BuildingView, type RoomView,
} from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

@Controller()
export class FacilitiesController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @RequirePermission('rooms.read')
  @Get('buildings')
  async buildings() {
    const rows: BuildingView[] = await this.db.building.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' }, select: { id: true, code: true, name: true, kind: true } });
    return list(rows);
  }

  @RequirePermission('rooms.manage')
  @Post('buildings')
  async createBuilding(@Body(new Valid(createBuildingSchema)) b: In<typeof createBuildingSchema>, @CurrentActor() actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.building.create({ data: { ...b, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'building.created', entityType: 'building', entityId: row.id, after: b });
        return row;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('CODE_TAKEN', 'That building code is already in use.');
      throw e;
    }
  }

  @RequirePermission('rooms.read')
  @Get('rooms')
  async rooms() {
    const rows = await this.db.room.findMany({ where: { archivedAt: null }, orderBy: [{ building: { name: 'asc' } }, { code: 'asc' }], include: { building: true } });
    return list(rows.map((r): RoomView => ({ id: r.id, code: r.code, name: r.name, building: r.building.name, floor: r.floor, kind: r.kind, capacity: r.capacity })));
  }

  @RequirePermission('rooms.manage')
  @Post('rooms')
  async createRoom(@Body(new Valid(createRoomSchema)) b: In<typeof createRoomSchema>, @CurrentActor() actor: Actor) {
    if (!(await this.db.building.count({ where: { id: b.buildingId } }))) throw errors.notFound();
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.room.create({ data: { ...b, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'room.created', entityType: 'room', entityId: row.id, after: b });
        return row;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('CODE_TAKEN', 'That room code is already in use in this building.');
      throw e;
    }
  }

  @RequirePermission('rooms.read')
  @Get('facility-bookings')
  async bookings() {
    const rows = await this.db.facilityBooking.findMany({ orderBy: { startsAt: 'desc' }, take: 200, include: { room: true } });
    return list(rows.map((r): BookingView => ({ id: r.id, room: r.room.name, purpose: r.purpose, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), status: r.status })));
  }

  @RequirePermission('facility_bookings.request')
  @Post('facility-bookings')
  async request(@Body(new Valid(createBookingSchema)) b: In<typeof createBookingSchema>, @CurrentActor() actor: Actor) {
    if (!(await this.db.room.count({ where: { id: b.roomId, archivedAt: null } }))) throw errors.notFound();
    return this.db.facilityBooking.create({
      data: { roomId: b.roomId, purpose: b.purpose, startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), createdBy: actor.userId },
      select: { id: true },
    });
  }

  @RequirePermission('facility_bookings.decide')
  @Post('facility-bookings/:id/decision')
  @HttpCode(200)
  async decide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(bookingDecisionSchema)) b: In<typeof bookingDecisionSchema>, @CurrentActor() actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM facility_bookings WHERE id = ${id}::uuid FOR UPDATE`;
        const before = await tx.facilityBooking.findUnique({ where: { id } });
        if (!before) throw errors.notFound();
        const allowed = before.status === 'PENDING' || (before.status === 'APPROVED' && b.decision === 'CANCELLED');
        if (!allowed) throw errors.rule('INVALID_TRANSITION', `A booking that is ${before.status} cannot become ${b.decision}.`);
        await tx.facilityBooking.update({ where: { id }, data: { status: b.decision, decidedBy: actor.userId, updatedBy: actor.userId } });
        await audit(tx, actor, { action: 'facility_booking.decided', entityType: 'facility_booking', entityId: id, before: { status: before.status }, after: { status: b.decision } });
        return { id, status: b.decision };
      });
    } catch (e) {
      // The exclusion constraint is what guarantees no double booking, including under concurrency.
      if (e instanceof Error && /facility_bookings_no_overlap|23P01|exclusion constraint/i.test(`${e.message} ${JSON.stringify((e as { meta?: unknown }).meta ?? '')}`)) {
        throw errors.conflict('ROOM_ALREADY_BOOKED', 'This room already has an approved booking at that time.');
      }
      throw e;
    }
  }
}

@Module({ controllers: [FacilitiesController] })
export class FacilitiesModule {}
