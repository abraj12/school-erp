import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { approvalDecisionSchema, createDelegationSchema, type ApprovalItem } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { AccessService, today } from '../iam/application/access.service.js';
import { Authenticated } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;

export interface ApprovalContext {
  entityId: string;
  payload: Prisma.JsonValue;
  requestedBy: string;
  comment: string | null;
  actor: Actor;
}
/** What the owning module does when a request is decided. Runs in the deciding transaction. */
export interface ApprovalHandler {
  approve(tx: Tx, ctx: ApprovalContext): Promise<void>;
  reject(tx: Tx, ctx: ApprovalContext): Promise<void>;
}

/** Who may decide each process. `upTo` is in paise; a role without it has no limit. */
const CHAINS: Record<string, { role: string; upTo?: number }[]> = {
  FEE_STRUCTURE: [{ role: 'PRINCIPAL' }],
  FEE_OVERRIDE: [{ role: 'PRINCIPAL' }],
  STOP_FARE: [{ role: 'PRINCIPAL' }],
  PERIOD_UNLOCK: [{ role: 'PRINCIPAL' }],
  TIMETABLE: [{ role: 'PRINCIPAL' }],
  REPORT_CARDS: [{ role: 'PRINCIPAL' }],
  PROMOTION: [{ role: 'PRINCIPAL' }],
  CERTIFICATE: [{ role: 'PRINCIPAL' }],
  SCHOOL_DOCUMENT: [{ role: 'PRINCIPAL' }],
  JOB_OFFER: [{ role: 'PRINCIPAL' }],
  PAYROLL: [{ role: 'PRINCIPAL' }],
  REQUISITION: [{ role: 'PRINCIPAL' }, { role: 'VICE_PRINCIPAL' }],
  PURCHASE_ORDER: [{ role: 'PRINCIPAL' }],
  ASSET_DISPOSAL: [{ role: 'PRINCIPAL' }],
  HOSTEL_DEPOSIT_REFUND: [{ role: 'PRINCIPAL' }],
  MEAL_REBATE: [{ role: 'PRINCIPAL' }],
  VENDOR_BILL_MISMATCH: [{ role: 'PRINCIPAL' }],
  SCHOLARSHIP_AWARD: [{ role: 'PRINCIPAL' }, { role: 'VICE_PRINCIPAL' }],
  INVOICE_CANCEL: [{ role: 'PRINCIPAL' }],
  PAYMENT_REVERSAL: [{ role: 'PRINCIPAL' }],
  REFUND: [{ role: 'PRINCIPAL' }],
  EXPENSE: [{ role: 'PRINCIPAL' }, { role: 'VICE_PRINCIPAL', upTo: 2_500_000 }],
  EXPENSE_OVER_BUDGET: [{ role: 'PRINCIPAL' }],
  JOURNAL_VOUCHER: [{ role: 'PRINCIPAL' }],
};

@Injectable()
export class Approvals {
  private readonly handlers = new Map<string, ApprovalHandler>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly access: AccessService,
  ) {}

  register(process: string, handler: ApprovalHandler) {
    this.handlers.set(process, handler);
  }

  /** Raises a request in the caller's transaction. */
  async submit(
    tx: Tx,
    r: { process: string; entityType: string; entityId: string; summary: string; amount?: number; payload?: Prisma.InputJsonObject; actor: Actor },
  ): Promise<void> {
    const chain = CHAINS[r.process];
    if (!chain || !r.actor.userId) throw new Error(`Cannot raise approval ${r.process}`);
    const roles = chain.filter((c) => c.upTo === undefined || (r.amount ?? 0) <= c.upTo).map((c) => c.role);
    try {
      await tx.approvalRequest.create({
        data: {
          processKey: r.process, entityType: r.entityType, entityId: r.entityId, requestedBy: r.actor.userId,
          summary: r.summary, amount: r.amount ?? null, payload: r.payload ?? {}, approverRoles: roles, createdBy: r.actor.userId,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw errors.conflict('ALREADY_AWAITING_APPROVAL', 'This is already waiting for a decision.');
      }
      throw e;
    }
  }

  /** The caller's own roles, and separately the roles of each person who has delegated to them today. */
  private async authorityOf(userId: string): Promise<{ own: string[]; delegated: { from: string; roles: string[] }[] }> {
    const own = (await this.access.forUser(userId)).roles;
    const delegated: { from: string; roles: string[] }[] = [];
    const now = today(this.clock);
    const from = await this.db.approvalDelegation.findMany({
      where: { toUserId: userId, validFrom: { lte: now }, validUntil: { gte: now } },
      select: { fromUserId: true },
    });
    for (const d of from) {
      // Looked up live: a delegator who has lost the role, or been disabled, passes nothing on.
      const user = await this.db.user.findUnique({ where: { id: d.fromUserId }, select: { status: true } });
      if (user?.status !== 'ACTIVE') continue;
      delegated.push({ from: d.fromUserId, roles: (await this.access.forUser(d.fromUserId)).roles });
    }
    return { own, delegated };
  }

  /**
   * Maker is never checker, directly or by proxy: nobody decides their own request, and authority
   * delegated by the person who raised a request does not count towards deciding it.
   */
  private mayDecide(
    r: { requestedBy: string; approverRoles: string[] },
    userId: string,
    authority: { own: string[]; delegated: { from: string; roles: string[] }[] },
  ): boolean {
    if (r.requestedBy === userId) return false;
    const usable = [...authority.own, ...authority.delegated.filter((d) => d.from !== r.requestedBy).flatMap((d) => d.roles)];
    return r.approverRoles.some((role) => usable.includes(role));
  }

  async inbox(auth: AuthContext): Promise<ApprovalItem[]> {
    const authority = await this.authorityOf(auth.userId);
    const roles = [...new Set([...authority.own, ...authority.delegated.flatMap((d) => d.roles)])];
    if (roles.length === 0) return [];
    const rows = (
      await this.db.approvalRequest.findMany({
        where: { status: 'PENDING', requestedBy: { not: auth.userId }, approverRoles: { hasSome: roles } },
        orderBy: { id: 'asc' },
        take: 200,
      })
    ).filter((r) => this.mayDecide(r, auth.userId, authority));
    const users = await this.db.user.findMany({
      where: { id: { in: rows.map((r) => r.requestedBy) } },
      select: { id: true, person: { select: { firstName: true, lastName: true } } },
    });
    const names = new Map(users.map((u) => [u.id, [u.person.firstName, u.person.lastName].filter(Boolean).join(' ')]));
    return rows.map((r) => ({
      id: r.id, process: r.processKey, summary: r.summary, amount: r.amount === null ? null : Number(r.amount),
      requestedBy: names.get(r.requestedBy) ?? '', requestedAt: r.createdAt.toISOString(),
    }));
  }

  async decide(id: string, input: In<typeof approvalDecisionSchema>, auth: AuthContext, actor: Actor) {
    const authority = await this.authorityOf(auth.userId);
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM approval_requests WHERE id = ${id}::uuid FOR UPDATE`;
        const r = await tx.approvalRequest.findUnique({ where: { id } });
        if (!r) throw errors.notFound();
        if (!this.mayDecide(r, auth.userId, authority)) throw errors.forbidden();
        if (r.status !== 'PENDING') throw errors.rule('ALREADY_DECIDED', 'Someone has already decided this.');
        const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        await tx.approvalRequest.update({ where: { id }, data: { status, updatedBy: auth.userId } });
        await tx.approvalDecision.create({ data: { approvalRequestId: id, decidedBy: auth.userId, decision: input.decision, comment: input.comment ?? null } });
        const handler = this.handlers.get(r.processKey);
        if (!handler) throw new Error(`No handler for approval process ${r.processKey}`);
        const ctx: ApprovalContext = { entityId: r.entityId, payload: r.payload, requestedBy: r.requestedBy, comment: input.comment ?? null, actor };
        await (status === 'APPROVED' ? handler.approve(tx, ctx) : handler.reject(tx, ctx));
        await audit(tx, actor, {
          action: `approval.${status.toLowerCase()}`, entityType: r.entityType, entityId: r.entityId,
          after: { process: r.processKey }, ...(input.comment ? { reason: input.comment } : {}),
        });
        return { id, status };
      },
      { timeout: 30_000 },
    );
  }

  async delegate(input: In<typeof createDelegationSchema>, auth: AuthContext, actor: Actor) {
    if (input.toUserId === auth.userId) throw errors.rule('CANNOT_DELEGATE_TO_SELF', 'Choose someone else.');
    if (!(await this.db.user.count({ where: { id: input.toUserId, status: 'ACTIVE' } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const d = await tx.approvalDelegation.create({
        data: { fromUserId: auth.userId, toUserId: input.toUserId, validFrom: new Date(input.validFrom), validUntil: new Date(input.validUntil), createdBy: auth.userId },
        select: { id: true },
      });
      await audit(tx, actor, { action: 'approval.delegated', entityType: 'user', entityId: input.toUserId, after: { validFrom: input.validFrom, validUntil: input.validUntil } });
      return d;
    });
  }
}

/** Eligibility is decided per request from the caller's roles, so these need a session and no permission key. */
@Controller()
export class ApprovalsController {
  constructor(private readonly approvals: Approvals) {}

  @Authenticated()
  @Get('me/approvals')
  async inbox(@Auth() ctx: AuthContext) {
    return { items: await this.approvals.inbox(ctx), nextCursor: null };
  }

  @Authenticated()
  @Post('approval-requests/:id/decisions')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(approvalDecisionSchema)) b: In<typeof approvalDecisionSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.approvals.decide(id, b, ctx, actor);
  }

  @Authenticated()
  @Post('approval-delegations')
  delegate(@Body(new Valid(createDelegationSchema)) b: In<typeof createDelegationSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.approvals.delegate(b, ctx, actor);
  }
}
