import { Body, Controller, Get, HttpCode, Inject, Injectable, Post, Query } from '@nestjs/common';
import {
  homeQuerySchema, onlineConfirmationSchema, onlineOrderSchema, settlementSchema,
  type OnlineOrder, type PortalFees,
} from '@erp/contracts';
import { createHmac, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { safeEqual } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { AppError, errors } from '../../common/errors.js';
import { Auth, CurrentActor, Req, type Actor, type AppRequest, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { Authenticated, Public, RequirePermission } from '../iam/http/decorators.js';
import { advanceBalance, invoiceItem, lockStudent } from './invoices.js';
import { post } from './ledger.js';
import { Payments } from './payments.js';

type In<S extends z.ZodType> = z.output<S>;

const hmac = (secret: string, message: string | Buffer) => createHmac('sha256', secret).update(message).digest('hex');

interface GatewayPayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
}

/** The only code that talks to Razorpay. */
@Injectable()
export class Razorpay {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  get enabled(): boolean {
    return Boolean(this.config.RAZORPAY_KEY_ID && this.config.RAZORPAY_KEY_SECRET && this.config.RAZORPAY_WEBHOOK_SECRET);
  }
  get keyId(): string {
    return this.config.RAZORPAY_KEY_ID ?? '';
  }

  private async call<T>(path: string, init: { method: string; body?: object }): Promise<T> {
    if (!this.enabled) throw errors.unavailable('INTEGRATION_NOT_CONFIGURED', 'Online payment is not available yet. Please pay at the school office.');
    let res: Response;
    try {
      res = await fetch(`${this.config.RAZORPAY_BASE_URL}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.config.RAZORPAY_KEY_ID}:${this.config.RAZORPAY_KEY_SECRET}`).toString('base64')}`,
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw errors.unavailable('GATEWAY_UNREACHABLE', 'The payment service could not be reached. Try again in a few minutes.');
    }
    if (!res.ok) throw errors.unavailable('GATEWAY_ERROR', 'The payment service did not accept the request. Try again in a few minutes.');
    return (await res.json()) as T;
  }

  createOrder(amount: number, receipt: string) {
    return this.call<{ id: string }>('/v1/orders', { method: 'POST', body: { amount, currency: 'INR', receipt } });
  }
  fetchPayment(id: string) {
    return this.call<GatewayPayment>(`/v1/payments/${encodeURIComponent(id)}`, { method: 'GET' });
  }
  async paymentsForOrder(orderId: string): Promise<GatewayPayment[]> {
    return (await this.call<{ items: GatewayPayment[] }>(`/v1/orders/${encodeURIComponent(orderId)}/payments`, { method: 'GET' })).items;
  }
  checkoutSignatureValid(orderId: string, paymentId: string, signature: string): boolean {
    const secret = this.config.RAZORPAY_KEY_SECRET;
    return Boolean(secret) && safeEqual(hmac(secret!, `${orderId}|${paymentId}`), signature);
  }
  webhookSignatureValid(raw: Buffer, signature: string): boolean {
    const secret = this.config.RAZORPAY_WEBHOOK_SECRET;
    return Boolean(secret) && safeEqual(hmac(secret!, raw), signature);
  }
}

@Injectable()
export class OnlinePayments {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly gateway: Razorpay,
    private readonly payments: Payments,
  ) {}

  /** The caller's guardian id for this student, or 404. Checked on every request. */
  private async linked(personId: string, studentId: string): Promise<string> {
    const link = await this.db.studentGuardian.findFirst({
      where: { studentId, portalAccess: true, guardian: { personId } },
      select: { guardianId: true },
    });
    if (!link) throw errors.notFound();
    return link.guardianId;
  }

  async fees(personId: string, studentId: string): Promise<PortalFees> {
    await this.linked(personId, studentId);
    const invoices = await this.db.invoice.findMany({
      where: { studentId, status: { not: 'CANCELLED' } },
      orderBy: [{ dueDate: 'desc' }, { id: 'desc' }],
      take: 60,
      include: { student: { include: { person: true } }, lines: { include: { feeHead: true }, orderBy: { id: 'asc' } } },
    });
    const sums = await this.db.invoice.aggregate({ where: { studentId, status: { not: 'CANCELLED' } }, _sum: { total: true, paid: true } });
    const receipts = await this.db.payment.findMany({ where: { studentId, status: 'CAPTURED' }, orderBy: { id: 'desc' }, take: 60 });
    return {
      outstanding: Number((sums._sum.total ?? 0n) - (sums._sum.paid ?? 0n)),
      advance: await advanceBalance(this.db, studentId),
      onlinePayments: this.gateway.enabled,
      invoices: invoices.map((i) => ({
        ...invoiceItem(i),
        lines: i.lines.map((l) => ({ id: l.id, head: l.feeHead.name, kind: l.kind, amount: Number(l.amount), description: l.description })),
      })),
      receipts: receipts.map((p) => ({ id: p.id, receiptNo: p.receiptNo!, amount: Number(p.amount), receivedOn: day(p.receivedOn!) })),
    };
  }

  async createOrder(input: In<typeof onlineOrderSchema>, auth: AuthContext): Promise<OnlineOrder> {
    const guardianId = await this.linked(auth.personId, input.studentId);
    if (!this.gateway.enabled) throw errors.unavailable('INTEGRATION_NOT_CONFIGURED', 'Online payment is not available yet. Please pay at the school office.');
    const open = await this.db.invoice.findMany({
      where: { studentId: input.studentId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] }, ...(input.invoiceIds.length ? { id: { in: input.invoiceIds } } : {}) },
      select: { id: true, total: true, paid: true },
    });
    if (input.invoiceIds.length && open.length !== new Set(input.invoiceIds).size) throw errors.notFound();
    // The amount is always worked out here from open balances. Nothing the browser says about money is used.
    const amount = open.reduce((s, i) => s + Number(i.total - i.paid), 0);
    if (amount <= 0) throw errors.rule('NOTHING_TO_PAY', 'There is nothing to pay at the moment.');
    const p = await this.db.payment.create({
      data: { studentId: input.studentId, payerGuardianId: guardianId, method: 'ONLINE', amount, intendedInvoiceIds: input.invoiceIds, status: 'INITIATED', createdBy: auth.userId },
    });
    const order = await this.gateway.createOrder(amount, p.id);
    await this.db.payment.update({ where: { id: p.id }, data: { status: 'PENDING', providerOrderId: order.id } });
    return { paymentId: p.id, orderId: order.id, amount, keyId: this.gateway.keyId };
  }

  /**
   * Completes a payment from evidence that has already been authenticated (a verified webhook, or a
   * verified checkout signature plus the gateway's own record). Safe to call any number of times.
   */
  async complete(evidence: GatewayPayment, actor: Actor): Promise<'CAPTURED' | 'PENDING' | 'UNKNOWN'> {
    const found = await this.db.payment.findUnique({ where: { providerOrderId: evidence.order_id }, select: { id: true, studentId: true } });
    if (!found) return 'UNKNOWN';
    try {
      return await this.apply(found, evidence, actor);
    } catch (e) {
      // The gateway has the money and we could not book it. Put that in front of the office, then let the caller retry.
      if (evidence.status === 'captured') {
        await this.db.payment.updateMany({
          where: { id: found.id, status: { in: ['PENDING', 'EXPIRED'] } },
          data: { status: 'PENDING', issue: e instanceof AppError ? e.code : 'CAPTURE_FAILED' },
        });
      }
      throw e;
    }
  }

  private async apply(found: { id: string; studentId: string }, evidence: GatewayPayment, actor: Actor): Promise<'CAPTURED' | 'PENDING'> {
    return this.db.$transaction(
      async (tx) => {
        await lockStudent(tx, found.studentId);
        const p = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
        if (p.status === 'CAPTURED') return 'CAPTURED';
        // EXPIRED is included: if we gave up on a checkout and the money arrives after all, it is still the family's payment.
        if ((p.status !== 'PENDING' && p.status !== 'EXPIRED') || evidence.status !== 'captured') return 'PENDING';
        if (evidence.amount !== Number(p.amount) || evidence.currency !== 'INR') {
          await tx.payment.update({ where: { id: p.id }, data: { issue: 'AMOUNT_MISMATCH' } });
          await audit(tx, actor, { action: 'payment.amount_mismatch', entityType: 'payment', entityId: p.id, after: { expected: Number(p.amount), reported: evidence.amount } });
          return 'PENDING';
        }
        await tx.payment.update({ where: { id: p.id }, data: { providerPaymentId: evidence.id, issue: null } });
        await this.payments.capture(tx, p.id, istDate(this.clock.now()), actor);
        return 'CAPTURED';
      },
      { timeout: 30_000, maxWait: 15_000 },
    );
  }

  /**
   * Asks the gateway about every checkout that has sat unfinished for over 15 minutes (doc 17, section 7).
   * Completes the ones that were paid, and expires the ones nobody paid within a day.
   */
  async sweep(): Promise<{ captured: number; expired: number }> {
    const out = { captured: 0, expired: 0 };
    if (!this.gateway.enabled) return out;
    const now = this.clock.now().getTime();
    const stale = await this.db.payment.findMany({
      where: { method: 'ONLINE', status: 'PENDING', providerOrderId: { not: null }, createdAt: { lt: new Date(now - 15 * 60_000) } },
      orderBy: { id: 'asc' },
      take: 200,
    });
    const system: Actor = { userId: null, requestId: 'payment-sweep', ip: null };
    for (const p of stale) {
      let attempts: GatewayPayment[];
      try {
        attempts = await this.gateway.paymentsForOrder(p.providerOrderId!);
      } catch {
        continue; // Unknown is not the same as unpaid. Ask again next time.
      }
      const paid = attempts.find((a) => a.status === 'captured');
      if (paid) {
        try {
          if ((await this.complete(paid, system)) === 'CAPTURED') out.captured++;
        } catch {
          // complete() has flagged it for the office; the next sweep tries again.
        }
      } else if (p.createdAt.getTime() < now - 86_400_000 && !attempts.some((a) => a.status === 'authorized')) {
        out.expired += (await this.db.payment.updateMany({ where: { id: p.id, status: 'PENDING' }, data: { status: 'EXPIRED' } })).count;
      }
    }
    return out;
  }

  async confirm(input: In<typeof onlineConfirmationSchema>, auth: AuthContext, actor: Actor) {
    const p = await this.db.payment.findUnique({ where: { providerOrderId: input.orderId }, select: { studentId: true } });
    if (!p) throw errors.notFound();
    await this.linked(auth.personId, p.studentId);
    if (!this.gateway.checkoutSignatureValid(input.orderId, input.paymentId, input.signature)) {
      throw new AppError(400, 'INVALID_SIGNATURE', 'The payment could not be verified. If money has left your account, please contact the school office.');
    }
    const evidence = await this.gateway.fetchPayment(input.paymentId);
    if (evidence.order_id !== input.orderId) throw new AppError(400, 'INVALID_SIGNATURE', 'The payment could not be verified. If money has left your account, please contact the school office.');
    const status = await this.complete(evidence, actor);
    return { status: status === 'CAPTURED' ? 'CAPTURED' : 'PENDING' };
  }

  async webhook(raw: Buffer, signature: string, eventId: string, actor: Actor) {
    if (!this.gateway.enabled) throw errors.unavailable('INTEGRATION_NOT_CONFIGURED', 'This integration is not configured.');
    if (!this.gateway.webhookSignatureValid(raw, signature)) {
      // Kept for operators, without the unauthenticated body.
      await this.db.webhookEvent.create({ data: { provider: 'RAZORPAY', externalId: `invalid:${randomUUID()}`, payload: {}, signatureValid: false, status: 'IGNORED' } });
      throw new AppError(400, 'INVALID_SIGNATURE', 'The signature could not be verified.');
    }
    const event = JSON.parse(raw.toString('utf8')) as { event?: string; payload?: { payment?: { entity?: GatewayPayment } } };
    const entity = event.payload?.payment?.entity;
    if (event.event === 'payment.captured' && entity) await this.complete(entity, actor);
    // Recorded only after processing succeeded, so a failure is retried by the gateway.
    try {
      await this.db.webhookEvent.create({
        data: { provider: 'RAZORPAY', externalId: eventId || randomUUID(), payload: { event: event.event ?? null, paymentId: entity?.id ?? null, orderId: entity?.order_id ?? null }, signatureValid: true, status: 'PROCESSED', processedAt: new Date() },
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
    return { received: true };
  }

  async settle(input: In<typeof settlementSchema>, actor: Actor) {
    const ids = [...new Set(input.providerPaymentIds)];
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('settlements'))`;
      if (await tx.settlement.count({ where: { providerSettlementId: input.providerSettlementId } })) throw errors.conflict('ALREADY_RECORDED', 'This settlement has already been recorded.');
      const payments = await tx.payment.findMany({ where: { providerPaymentId: { in: ids }, status: 'CAPTURED', settlementId: null } });
      const found = new Set(payments.map((p) => p.providerPaymentId));
      const missing = ids.filter((id) => !found.has(id));
      if (missing.length) throw errors.rule('SETTLEMENT_UNMATCHED', `These payments are not captured here, or are already settled: ${missing.slice(0, 20).join(', ')}`);
      const gross = payments.reduce((s, p) => s + Number(p.amount), 0);
      if (gross !== input.amount + input.fees + input.tax) throw errors.rule('SETTLEMENT_MISMATCH', 'The bank amount plus fees and tax does not equal the total of these payments. Check the settlement report.');
      const s = await tx.settlement.create({
        data: { provider: 'RAZORPAY', providerSettlementId: input.providerSettlementId, amount: input.amount, fees: input.fees, tax: input.tax, settledOn: new Date(input.settledOn), utr: input.utr ?? null, createdBy: actor.userId },
        select: { id: true },
      });
      await tx.payment.updateMany({ where: { id: { in: payments.map((p) => p.id) } }, data: { settlementId: s.id } });
      await post(tx, {
        date: input.settledOn, memo: `Settlement ${input.providerSettlementId}`, sourceType: 'settlement', sourceId: s.id, userId: actor.userId,
        lines: [
          { account: 'BANK', debit: input.amount },
          { account: 'GATEWAY_CHARGES', debit: input.fees + input.tax },
          { account: 'GATEWAY_CLEARING', credit: gross },
        ],
      });
      await audit(tx, actor, { action: 'settlement.recorded', entityType: 'settlement', entityId: s.id, after: { payments: payments.length } });
      return s;
    });
  }
}

@Controller()
export class OnlinePaymentsController {
  constructor(private readonly online: OnlinePayments) {}

  /** The /me routes are limited, on every call, to students linked to the caller with portal access. */
  @Authenticated()
  @Get('me/fees')
  fees(@Query(new Valid(homeQuerySchema)) q: In<typeof homeQuerySchema>, @Auth() ctx: AuthContext) {
    return this.online.fees(ctx.personId, q.student);
  }

  @Authenticated()
  @Post('me/payments/online-orders')
  order(@Body(new Valid(onlineOrderSchema)) b: In<typeof onlineOrderSchema>, @Auth() ctx: AuthContext) {
    return this.online.createOrder(b, ctx);
  }

  @Authenticated()
  @Post('me/payments/online-confirmations')
  @HttpCode(200)
  confirm(@Body(new Valid(onlineConfirmationSchema)) b: In<typeof onlineConfirmationSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.online.confirm(b, ctx, actor);
  }

  @Public()
  @Post('webhooks/razorpay')
  @HttpCode(200)
  webhook(@Req() req: AppRequest & { rawBody?: Buffer }, @CurrentActor() actor: Actor) {
    return this.online.webhook(req.rawBody ?? Buffer.alloc(0), req.get('x-razorpay-signature') ?? '', req.get('x-razorpay-event-id') ?? '', actor);
  }

  @RequirePermission('ledger.manage')
  @Post('settlements')
  settle(@Body(new Valid(settlementSchema)) b: In<typeof settlementSchema>, @CurrentActor() actor: Actor) {
    return this.online.settle(b, actor);
  }
}
