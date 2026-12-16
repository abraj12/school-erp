import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { assignWorkSchema, workOrderSchema, workProgressSchema, type WorkOrderView } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { Prisma, WorkOrderStatus } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { fullName, list, myEmployee, nextNumber } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;
type To = In<typeof workProgressSchema>['to'];

const FROM: Record<To, readonly WorkOrderStatus[]> = {
  IN_PROGRESS: ['ASSIGNED', 'WAITING'],
  WAITING: ['ASSIGNED', 'IN_PROGRESS'],
  DONE: ['ASSIGNED', 'IN_PROGRESS', 'WAITING'],
};

@Injectable()
export class Maintenance {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private async views(where: Prisma.WorkOrderWhereInput): Promise<WorkOrderView[]> {
    const rows = await this.db.workOrder.findMany({ where, orderBy: { id: 'desc' }, take: 300, include: { assignee: { include: { person: true } } } });
    return rows.map((w) => ({ id: w.id, woNo: w.woNo, description: w.description, priority: w.priority, status: w.status, assignee: w.assignee ? fullName(w.assignee.person) : null }));
  }

  all() {
    return this.views({});
  }

  mine(personId: string) {
    return this.views({ assignee: { personId }, status: { notIn: ['VERIFIED', 'CANCELLED'] } });
  }

  async create(input: In<typeof workOrderSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (input.roomId && !(await tx.room.count({ where: { id: input.roomId } }))) throw errors.notFound();
      if (input.assetId && !(await tx.asset.count({ where: { id: input.assetId } }))) throw errors.notFound();
      return tx.workOrder.create({ data: { woNo: await nextNumber(tx, 'WO', istDate(this.clock.now())), description: input.description, priority: input.priority, roomId: input.roomId ?? null, assetId: input.assetId ?? null, raisedBy: actor.userId!, createdBy: actor.userId }, select: { id: true } });
    });
  }

  async assign(id: string, employeeId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.employee.count({ where: { id: employeeId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) throw errors.notFound();
      await tx.$executeRaw`SELECT 1 FROM work_orders WHERE id = ${id}::uuid FOR UPDATE`;
      const w = await tx.workOrder.findUnique({ where: { id }, include: { asset: true } });
      if (!w) throw errors.notFound();
      if (['DONE', 'VERIFIED', 'CANCELLED'].includes(w.status)) throw errors.rule('INVALID_TRANSITION', `A repair that is ${w.status} cannot be given to somebody.`);
      let before = w.assetStatusBefore;
      if (w.asset && !before && (w.asset.status === 'IN_STORE' || w.asset.status === 'ASSIGNED')) {
        before = w.asset.status;
        await tx.asset.update({ where: { id: w.asset.id }, data: { status: 'IN_REPAIR', updatedBy: actor.userId } });
      }
      await tx.workOrder.update({ where: { id }, data: { assigneeId: employeeId, status: 'ASSIGNED', assetStatusBefore: before, updatedBy: actor.userId } });
      await tx.workOrderEvent.create({ data: { workOrderId: id, note: 'Assigned', toStatus: 'ASSIGNED', createdBy: actor.userId } });
      return { id, status: 'ASSIGNED' as const };
    });
  }

  async progress(id: string, input: In<typeof workProgressSchema>, auth: AuthContext) {
    const me = await myEmployee(this.db, auth.personId);
    return this.db.$transaction(async (tx) => {
      const w = await tx.workOrder.findFirst({ where: { id, assigneeId: me.id }, select: { status: true } });
      if (!w) throw errors.notFound();
      const r = await tx.workOrder.updateMany({ where: { id, assigneeId: me.id, status: { in: [...FROM[input.to]] } }, data: { status: input.to, updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', `A repair that is ${w.status} cannot become ${input.to}.`);
      await tx.workOrderEvent.create({ data: { workOrderId: id, note: input.note, toStatus: input.to, createdBy: auth.userId } });
      return { id, status: input.to };
    });
  }

  async verify(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.workOrder.updateMany({ where: { id, status: 'DONE' }, data: { status: 'VERIFIED', updatedBy: actor.userId } });
      const w = await tx.workOrder.findUnique({ where: { id } });
      if (!w) throw errors.notFound();
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'A repair can be signed off once the person doing it has marked it as done.');
      if (w.assetId && w.assetStatusBefore) await tx.asset.updateMany({ where: { id: w.assetId, status: 'IN_REPAIR' }, data: { status: w.assetStatusBefore, updatedBy: actor.userId } });
      await tx.workOrderEvent.create({ data: { workOrderId: id, note: 'Checked and closed', toStatus: 'VERIFIED', createdBy: actor.userId } });
      await audit(tx, actor, { action: 'work_order.verified', entityType: 'work_order', entityId: id });
      return { id, status: 'VERIFIED' as const };
    });
  }
}

@Controller()
export class MaintenanceController {
  constructor(private readonly maintenance: Maintenance) {}

  @RequirePermission('maintenance.manage')
  @Get('work-orders')
  async all() {
    return list(await this.maintenance.all());
  }

  @RequirePermission('maintenance.request')
  @Post('work-orders')
  create(@Body(new Valid(workOrderSchema)) b: In<typeof workOrderSchema>, @CurrentActor() actor: Actor) {
    return this.maintenance.create(b, actor);
  }

  @RequirePermission('maintenance.manage')
  @Post('work-orders/:id/assign')
  @HttpCode(200)
  assign(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(assignWorkSchema)) b: In<typeof assignWorkSchema>, @CurrentActor() actor: Actor) {
    return this.maintenance.assign(id, b.employeeId, actor);
  }

  @RequirePermission('maintenance.manage')
  @Post('work-orders/:id/verify')
  @HttpCode(200)
  verify(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.maintenance.verify(id, actor);
  }

  /** Only repairs given to the caller. */
  @Authenticated()
  @Get('me/work-orders')
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.maintenance.mine(ctx.personId));
  }

  @Authenticated()
  @Post('me/work-orders/:id/status')
  @HttpCode(200)
  progress(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(workProgressSchema)) b: In<typeof workProgressSchema>, @Auth() ctx: AuthContext) {
    return this.maintenance.progress(id, b, ctx);
  }
}
