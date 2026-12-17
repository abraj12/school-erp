import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { stopFareSchema, type StopFareView } from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { RequirePermission } from '../iam/http/decorators.js';

/** Which fee head a bus stop is charged under. The amounts themselves live in approved fee structures. */
@Controller('transport-fares')
export class TransportFaresController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @RequirePermission('fees.read')
  @Get()
  async list(): Promise<{ items: StopFareView[]; nextCursor: null }> {
    const rows = await this.db.routeStop.findMany({ orderBy: [{ route: { code: 'asc' } }, { sequence: 'asc' }], include: { route: true } });
    return { items: rows.map((s) => ({ stopId: s.id, route: s.route.name, stop: s.name, feeHeadId: s.feeHeadId })), nextCursor: null };
  }

  @RequirePermission('fees.manage')
  @Put(':stopId')
  async set(@Param('stopId', ParseUUIDPipe) stopId: string, @Body(new Valid(stopFareSchema)) b: z.output<typeof stopFareSchema>, @CurrentActor() actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM route_stops WHERE id = ${stopId}::uuid FOR UPDATE`;
      const stop = await tx.routeStop.findUnique({ where: { id: stopId } });
      if (!stop) throw errors.notFound();
      if (b.feeHeadId) {
        const head = await tx.feeHead.findFirst({ where: { id: b.feeHeadId, archivedAt: null } });
        if (!head) throw errors.notFound();
        if (head.kind !== 'TRANSPORT') throw errors.rule('NOT_A_TRANSPORT_FEE', 'Choose a fee head of the kind Transport.');
        if (!head.stopFare) await tx.feeHead.update({ where: { id: head.id }, data: { stopFare: true, updatedBy: actor.userId } });
      }
      await tx.routeStop.update({ where: { id: stopId }, data: { feeHeadId: b.feeHeadId, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'route_stop.fare_set', entityType: 'route_stop', entityId: stopId, before: { feeHeadId: stop.feeHeadId }, after: { feeHeadId: b.feeHeadId } });
      return { stopId, feeHeadId: b.feeHeadId };
    });
  }
}
