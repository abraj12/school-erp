import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Put, type OnModuleInit } from '@nestjs/common';
import { stopFareSchema, type StopFareView } from '@erp/contracts';
import type { z } from 'zod';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { Approvals } from './approvals.js';

/**
 * Which fee head a bus stop is charged under. The amounts live in approved fee structures, but moving a stop
 * to another fee changes what families pay just as much, so it waits for the Principal too.
 */
@Controller('transport-fares')
export class TransportFaresController implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: Approvals,
  ) {}

  onModuleInit() {
    this.approvals.register('STOP_FARE', {
      approve: async (tx, c) => {
        const { feeHeadId } = c.payload as { feeHeadId: string | null };
        // Checked again here: the stop or the fee may have changed while the request waited.
        const { stop, head } = await this.check(tx, c.entityId, feeHeadId);
        if (head && !head.stopFare) await tx.feeHead.update({ where: { id: head.id }, data: { stopFare: true, updatedBy: c.actor.userId } });
        await tx.routeStop.update({ where: { id: stop.id }, data: { feeHeadId, updatedBy: c.actor.userId } });
        await audit(tx, c.actor, { action: 'route_stop.fare_set', entityType: 'route_stop', entityId: stop.id, before: { feeHeadId: stop.feeHeadId }, after: { feeHeadId } });
      },
      reject: async () => undefined,
    });
  }

  private async check(tx: Tx, stopId: string, feeHeadId: string | null) {
    await tx.$executeRaw`SELECT 1 FROM route_stops WHERE id = ${stopId}::uuid FOR UPDATE`;
    const stop = await tx.routeStop.findUnique({ where: { id: stopId }, include: { feeHead: true } });
    if (!stop) throw errors.notFound();
    if (!feeHeadId) return { stop, head: null };
    const head = await tx.feeHead.findFirst({ where: { id: feeHeadId, archivedAt: null } });
    if (!head) throw errors.notFound();
    if (head.kind !== 'TRANSPORT') throw errors.rule('NOT_A_TRANSPORT_FEE', 'Choose a fee head of the kind Transport.');
    if (!head.stopFare && (await tx.feeStructureItem.count({ where: { feeHeadId, feeStructure: { status: { in: ['SUBMITTED', 'APPROVED'] } } } }))) {
      throw errors.rule('FEE_CHARGED_TO_ALL_RIDERS', `${head.name} is already in a fee structure as the bus fee for every rider. Add a new Transport fee head for this fare, choose it here, and then put it in the fee structure.`);
    }
    return { stop, head };
  }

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
      const { stop, head } = await this.check(tx, stopId, b.feeHeadId);
      const general = 'the general bus fee';
      await this.approvals.submit(tx, {
        process: 'STOP_FARE', entityType: 'route_stop', entityId: stopId, payload: { feeHeadId: b.feeHeadId },
        summary: `Bus fare at ${stop.name}: ${head?.name ?? general} instead of ${stop.feeHead?.name ?? general}`, actor,
      });
      return { stopId };
    });
  }
}
