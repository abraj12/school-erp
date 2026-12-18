import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';
import { approveSchema, materialPassSchema, type GateScanView, type MaterialPassView } from '@erp/contracts';
import QRCode from 'qrcode';
import { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { MaterialPass, MaterialPassStatus } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { GatePasses } from './campus.js';
import { list, nextNumber } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;
const scanSchema = z.object({ code: z.string().trim().min(1).max(40) });

const view = (m: MaterialPass): MaterialPassView => ({
  id: m.id, passNo: m.passNo, direction: m.direction, description: m.description, carriedBy: m.carriedBy, returnable: m.returnable, reason: m.reason,
  validFrom: m.validFrom.toISOString(), validUntil: m.validUntil.toISOString(), status: m.status,
});

/** Goods through the gate. Somebody asks, somebody else approves, and the guard records the movement. */
@Injectable()
export class MaterialPasses {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly people: GatePasses,
  ) {}

  async all(): Promise<MaterialPassView[]> {
    return (await this.db.materialPass.findMany({ orderBy: { id: 'desc' }, take: 300 })).map(view);
  }

  async request(input: In<typeof materialPassSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) =>
      tx.materialPass.create({
        data: { ...input, validFrom: new Date(input.validFrom), validUntil: new Date(input.validUntil), passNo: await nextNumber(tx, 'MP', istDate(this.clock.now())), requestedBy: actor.userId!, createdBy: actor.userId },
        select: { id: true },
      }));
  }

  async decide(id: string, approve: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const m = await tx.materialPass.findUnique({ where: { id }, select: { requestedBy: true } });
      if (!m) throw errors.notFound();
      if (m.requestedBy === actor.userId) throw errors.rule('SELF_APPROVAL', 'Somebody other than the person who asked for this pass has to approve it.');
      const status = approve ? 'APPROVED' as const : 'REJECTED' as const;
      const r = await tx.materialPass.updateMany({ where: { id, status: 'REQUESTED' }, data: { status, approvedBy: actor.userId, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('ALREADY_DECIDED', 'Someone has already decided this.');
      await audit(tx, actor, { action: `material_pass.${status.toLowerCase()}`, entityType: 'material_pass', entityId: id });
      return { id, status };
    });
  }

  /**
   * The gate records goods leaving (OUT passes) or arriving (IN passes), and returnable goods coming back.
   * Returnable goods stay open until they are back; everything else is closed when it has gone through.
   */
  async move(id: string, step: 'out' | 'in', actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const m = await tx.materialPass.findUnique({ where: { id } });
      if (!m) throw errors.notFound();
      const now = this.clock.now();
      const comingBack = step === 'in' && m.direction === 'OUT';
      const first = (step === 'out' && m.direction === 'OUT') || (step === 'in' && m.direction === 'IN');
      const from: MaterialPassStatus = comingBack ? 'OUT' : 'APPROVED';
      if ((!first && !comingBack) || m.status !== from || (comingBack && !m.returnable)) {
        throw errors.rule('INVALID_TRANSITION', comingBack ? 'Nothing is out on this pass to come back.' : 'This pass is not approved, or has been used already.');
      }
      if (first && (now < m.validFrom || now > m.validUntil)) throw errors.rule('PASS_NOT_VALID_NOW', 'This pass is not valid at this time. Call the office.');
      const to: MaterialPassStatus = comingBack ? 'RETURNED' : m.direction === 'OUT' && m.returnable ? 'OUT' : 'CLOSED';
      const r = await tx.materialPass.updateMany({ where: { id, status: from }, data: { status: to, ...(comingBack ? { returnedAt: now } : { movedAt: now }), updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This pass was just used at another gate.');
      await audit(tx, actor, { action: `material_pass.${comingBack ? 'returned' : m.direction === 'OUT' ? 'out' : 'received'}`, entityType: 'material_pass', entityId: id });
      return { id, status: to };
    });
  }

  async qr(id: string): Promise<Buffer> {
    const m = await this.db.materialPass.findUnique({ where: { id }, select: { passNo: true } });
    if (!m) throw errors.notFound();
    return QRCode.toBuffer(m.passNo, { type: 'png', margin: 2, width: 300 });
  }

  /** What a scanned code points to: a person's pass or a goods pass. */
  async scan(code: string): Promise<GateScanView> {
    const person = await this.people.byNumber(code);
    if (person) return { type: 'PERSON', pass: person };
    // Only goods the gate could act on, for the same reason as person passes.
    const goods = await this.db.materialPass.findFirst({ where: { passNo: code, OR: [{ status: 'APPROVED', validUntil: { gte: this.clock.now() } }, { status: 'OUT' }] } });
    if (goods) return { type: 'MATERIAL', pass: view(goods) };
    throw errors.notFound();
  }
}

@Controller()
export class MaterialPassController {
  constructor(private readonly passes: MaterialPasses) {}

  @RequirePermission('gate_passes.request')
  @Get('material-passes')
  async all() {
    return list(await this.passes.all());
  }

  @RequirePermission('gate_passes.request')
  @Post('material-passes')
  request(@Body(new Valid(materialPassSchema)) b: In<typeof materialPassSchema>, @CurrentActor() actor: Actor) {
    return this.passes.request(b, actor);
  }

  @RequirePermission('gate_passes.approve')
  @Post('material-passes/:id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(approveSchema)) b: In<typeof approveSchema>, @CurrentActor() actor: Actor) {
    return this.passes.decide(id, b.approve, actor);
  }

  @RequirePermission('gate_passes.request')
  @Get('material-passes/:id/qr')
  async qr(@Param('id', ParseUUIDPipe) id: string) {
    return new StreamableFile(await this.passes.qr(id), { type: 'image/png' });
  }

  @RequirePermission('gate_passes.verify')
  @Get('gate/scan')
  scan(@Query(new Valid(scanSchema)) q: In<typeof scanSchema>) {
    return this.passes.scan(q.code);
  }

  @RequirePermission('gate_passes.verify')
  @Post('gate/material-passes/:id/out')
  @HttpCode(200)
  out(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.passes.move(id, 'out', actor);
  }

  @RequirePermission('gate_passes.verify')
  @Post('gate/material-passes/:id/in')
  @HttpCode(200)
  back(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.passes.move(id, 'in', actor);
  }
}
