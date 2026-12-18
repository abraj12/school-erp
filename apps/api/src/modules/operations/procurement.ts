import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, type OnModuleInit } from '@nestjs/common';
import {
  assignAssetSchema, bankAccountSchema, closeOrderSchema, disposeAssetSchema, goodsReceiptSchema, inventoryItemSchema, itemRequestSchema, purchaseOrderSchema, requisitionSchema, stockCountSchema,
  vendorBillSchema, vendorSchema, vendorStatusSchema,
  type AssetView, type InventoryItemView, type ItemRequestView, type PurchaseOrderListItem, type PurchaseOrderView, type RequisitionView, type StockVariance, type VendorBillView, type VendorView,
} from '@erp/contracts';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { FieldCrypto } from '../../common/crypto.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Approvals } from '../finance/approvals.js';
import { idempotent } from '../finance/idempotency.js';
import { post } from '../finance/ledger.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { fullName, isoDay, isUniqueViolation, list, nextNumber } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class Procurement implements OnModuleInit {
  private readonly crypto: FieldCrypto;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) config: Config,
    private readonly approvals: Approvals,
  ) {
    this.crypto = new FieldCrypto(config.FIELD_ENCRYPTION_KEY);
  }

  onModuleInit() {
    this.approvals.register('REQUISITION', {
      approve: async (tx, c) => void (await tx.purchaseRequisition.update({ where: { id: c.entityId }, data: { status: 'APPROVED', updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.purchaseRequisition.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
    this.approvals.register('PURCHASE_ORDER', {
      approve: async (tx, c) => void (await tx.purchaseOrder.update({ where: { id: c.entityId }, data: { status: 'APPROVED', approvedBy: c.actor.userId, updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.purchaseOrder.update({ where: { id: c.entityId }, data: { status: 'CANCELLED', closeReason: c.comment, updatedBy: c.actor.userId } })),
    });
    this.approvals.register('ASSET_DISPOSAL', {
      approve: async (tx, c) => {
        const r = await tx.asset.updateMany({ where: { id: c.entityId, status: { in: ['IN_STORE', 'IN_REPAIR', 'LOST'] } }, data: { status: 'DISPOSED', updatedBy: c.actor.userId } });
        if (r.count === 0) throw errors.rule('NOT_DISPOSABLE', 'This asset is no longer in a state where it can be disposed of.');
        await audit(tx, c.actor, { action: 'asset.disposed', entityType: 'asset', entityId: c.entityId, reason: (c.payload as { reason?: string } | null)?.reason ?? 'Approved' });
      },
      reject: async () => undefined,
    });
    this.approvals.register('VENDOR_BILL_MISMATCH', {
      approve: async (tx, c) => {
        const bill = await tx.vendorBill.update({ where: { id: c.entityId }, data: { status: 'MATCHED', updatedBy: c.actor.userId } });
        await this.postBill(tx, bill, c.actor);
      },
      reject: async (tx, c) => void (await tx.vendorBill.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
  }

  private today() {
    return istDate(this.clock.now());
  }

  // ---- vendors

  async vendors(): Promise<VendorView[]> {
    const rows = await this.db.vendor.findMany({ orderBy: { name: 'asc' } });
    return rows.map((v) => ({ id: v.id, code: v.code, name: v.name, status: v.status, bankLast4: v.bankLast4, bankConfirmed: v.bankConfirmedBy !== null }));
  }

  async createVendor(input: In<typeof vendorSchema>, actor: Actor) {
    try {
      return await this.db.vendor.create({ data: { code: input.code, name: input.name, gstin: input.gstin ?? null, phone: input.phone ?? null, email: input.email ?? null, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('VENDOR_EXISTS', 'A vendor with this code already exists.');
      throw e;
    }
  }

  async setVendorStatus(id: string, input: In<typeof vendorStatusSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const status = input.blocked ? 'BLOCKED' as const : 'ACTIVE' as const;
      const r = await tx.vendor.updateMany({ where: { id }, data: { status, blockReason: input.blocked ? input.reason! : null, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: `vendor.${status.toLowerCase()}`, entityType: 'vendor', entityId: id, ...(input.reason ? { reason: input.reason } : {}) });
      return { id, status };
    });
  }

  async setVendorBank(id: string, input: In<typeof bankAccountSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const last4 = input.accountNumber.slice(-4);
      const r = await tx.vendor.updateMany({ where: { id }, data: { bankEncrypted: this.crypto.encrypt(JSON.stringify(input)), bankLast4: last4, bankChangedBy: actor.userId, bankConfirmedBy: null, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'vendor.bank_changed', entityType: 'vendor', entityId: id, after: { last4 } });
      return { bankLast4: last4, bankConfirmed: false };
    });
  }

  async confirmVendorBank(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const v = await tx.vendor.findUnique({ where: { id } });
      if (!v || !v.bankEncrypted) throw errors.notFound();
      if (v.bankChangedBy === actor.userId) throw errors.rule('SEPARATION_OF_DUTIES', 'A change to bank details has to be confirmed by somebody other than the person who made it.');
      const r = await tx.vendor.updateMany({ where: { id, bankEncrypted: v.bankEncrypted }, data: { bankConfirmedBy: actor.userId, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.conflict('CHANGED', 'These bank details have just changed again. Look at them again.');
      await audit(tx, actor, { action: 'vendor.bank_confirmed', entityType: 'vendor', entityId: id });
      return { bankLast4: v.bankLast4, bankConfirmed: true };
    });
  }

  // ---- requisitions

  async requisitions(): Promise<RequisitionView[]> {
    const rows = await this.db.purchaseRequisition.findMany({ orderBy: { id: 'desc' }, take: 300 });
    return rows.map((r) => ({ id: r.id, reqNo: r.reqNo, items: r.items as RequisitionView['items'], justification: r.justification, status: r.status }));
  }

  async requisition(input: In<typeof requisitionSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const reqNo = await nextNumber(tx, 'PR', this.today());
      const r = await tx.purchaseRequisition.create({ data: { reqNo, items: input.items, justification: input.justification, requestedBy: actor.userId!, createdBy: actor.userId }, select: { id: true } });
      await this.approvals.submit(tx, { process: 'REQUISITION', entityType: 'purchase_requisition', entityId: r.id, summary: `${reqNo}: ${input.items.map((i) => `${i.quantity} x ${i.description}`).join(', ').slice(0, 300)}`, actor });
      return r;
    });
  }

  // ---- orders and deliveries

  async orders(): Promise<PurchaseOrderListItem[]> {
    const rows = await this.db.purchaseOrder.findMany({ orderBy: { id: 'desc' }, take: 300, include: { vendor: true } });
    return rows.map((o) => ({ id: o.id, poNo: o.poNo, vendor: o.vendor.name, total: Number(o.total), status: o.status }));
  }

  async order(id: string): Promise<PurchaseOrderView> {
    const o = await this.db.purchaseOrder.findUnique({
      where: { id },
      include: { vendor: true, purchaseOrderLineOrder: { orderBy: { id: 'asc' }, include: { item: true, goodsReceiptLineOrderLine: true } } },
    });
    if (!o) throw errors.notFound();
    return {
      id, poNo: o.poNo, vendor: o.vendor.name, total: Number(o.total), status: o.status,
      lines: o.purchaseOrderLineOrder.map((l) => ({ id: l.id, item: l.item.name, unit: l.item.unit, quantity: l.quantity, unitPrice: Number(l.unitPrice), received: l.goodsReceiptLineOrderLine.reduce((s, r) => s + r.accepted, 0) })),
    };
  }

  async createOrder(input: In<typeof purchaseOrderSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const vendor = await tx.vendor.findUnique({ where: { id: input.vendorId } });
      if (!vendor) throw errors.notFound();
      if (vendor.status !== 'ACTIVE') throw errors.rule('VENDOR_BLOCKED', `${vendor.name} is blocked and cannot be given new orders.`);
      const items = [...new Set(input.lines.map((l) => l.itemId))];
      if ((await tx.inventoryItem.count({ where: { id: { in: items }, archivedAt: null } })) !== items.length) throw errors.notFound();
      if (input.requisitionId) {
        const r = await tx.purchaseRequisition.updateMany({ where: { id: input.requisitionId, status: 'APPROVED' }, data: { status: 'ORDERED', updatedBy: actor.userId } });
        if (r.count === 0) throw errors.rule('REQUISITION_NOT_APPROVED', 'An order can be raised against a request once the request has been approved.');
      }
      const total = input.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
      const poNo = await nextNumber(tx, 'PO', this.today());
      const o = await tx.purchaseOrder.create({
        data: { poNo, vendorId: input.vendorId, requisitionId: input.requisitionId ?? null, total, createdBy: actor.userId, purchaseOrderLineOrder: { create: input.lines.map((l) => ({ ...l, createdBy: actor.userId })) } },
        select: { id: true },
      });
      await this.approvals.submit(tx, { process: 'PURCHASE_ORDER', entityType: 'purchase_order', entityId: o.id, amount: total, summary: `${poNo} to ${vendor.name}`, actor });
      return o;
    });
  }

  async receive(id: string, input: In<typeof goodsReceiptSchema>, key: string | undefined, auth: AuthContext, actor: Actor) {
    return idempotent(this.db, { userId: auth.userId, key, request: { id, ...input } }, async (tx) => {
      // One delivery at a time per order, so two receipts cannot both fit under the ordered quantity.
      await tx.$executeRaw`SELECT 1 FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
      const o = await tx.purchaseOrder.findUnique({ where: { id }, include: { purchaseOrderLineOrder: { include: { item: true, goodsReceiptLineOrderLine: true } } } });
      if (!o) throw errors.notFound();
      if (o.status !== 'APPROVED' && o.status !== 'PARTIALLY_RECEIVED') throw errors.rule('INVALID_TRANSITION', `Deliveries cannot be recorded against an order that is ${o.status}.`);
      if (o.approvedBy === actor.userId) throw errors.rule('SEPARATION_OF_DUTIES', 'A delivery has to be recorded by somebody other than the person who approved the order.');
      const remaining = new Map(o.purchaseOrderLineOrder.map((l) => [l.id, l.quantity - l.goodsReceiptLineOrderLine.reduce((s, r) => s + r.accepted, 0)]));
      for (const l of input.lines) {
        const left = remaining.get(l.orderLineId);
        if (left === undefined) throw errors.notFound();
        if (l.accepted > left) throw errors.rule('OVER_DELIVERY', `Only ${left} more were ordered on this line. Reject the extra, or raise another order.`);
        remaining.set(l.orderLineId, left - l.accepted);
      }
      const grn = await tx.goodsReceipt.create({
        data: { grnNo: await nextNumber(tx, 'GRN', this.today()), orderId: id, receivedOn: new Date(input.receivedOn), receivedBy: actor.userId!, createdBy: actor.userId, goodsReceiptLineReceipt: { create: input.lines.map((l) => ({ ...l, createdBy: actor.userId })) } },
        select: { id: true },
      });
      for (const l of input.lines) {
        if (l.accepted === 0) continue;
        const line = o.purchaseOrderLineOrder.find((x) => x.id === l.orderLineId)!;
        if (line.item.kind === 'CONSUMABLE') {
          await tx.stockMovement.create({ data: { itemId: line.itemId, quantity: l.accepted, reason: 'RECEIPT', sourceType: 'goods_receipt', sourceId: grn.id, createdBy: actor.userId } });
        } else {
          if (l.accepted > 500) throw errors.rule('TOO_MANY_ASSETS', 'Record at most 500 tagged items in one delivery.');
          for (let i = 0; i < l.accepted; i++) {
            await tx.asset.create({ data: { assetTag: await nextNumber(tx, 'AST', this.today()), itemId: line.itemId, orderId: id, cost: line.unitPrice, acquiredOn: new Date(input.receivedOn), createdBy: actor.userId } });
          }
        }
      }
      const complete = [...remaining.values()].every((left) => left === 0);
      await tx.purchaseOrder.update({ where: { id }, data: { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED', updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'goods_receipt.recorded', entityType: 'purchase_order', entityId: id });
      return { id: grn.id };
    });
  }

  async close(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.purchaseOrder.updateMany({ where: { id, status: { in: ['APPROVED', 'PARTIALLY_RECEIVED'] } }, data: { status: 'CLOSED', closeReason: reason, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'Only an open, approved order can be closed short.');
      await audit(tx, actor, { action: 'purchase_order.closed', entityType: 'purchase_order', entityId: id, reason });
      return { id, status: 'CLOSED' as const };
    });
  }

  // ---- bills

  private async postBill(tx: Tx, bill: { id: string; billNo: string; amount: bigint; ledgerAccountId: string }, actor: Actor) {
    await post(tx, {
      date: this.today(), memo: `Vendor bill ${bill.billNo}`, sourceType: 'vendor_bill', sourceId: bill.id, userId: actor.userId,
      lines: [{ account: `id:${bill.ledgerAccountId}`, debit: bill.amount }, { account: 'ACCOUNTS_PAYABLE', credit: bill.amount }],
    });
  }

  async bills(): Promise<VendorBillView[]> {
    const rows = await this.db.vendorBill.findMany({ orderBy: { id: 'desc' }, take: 300, include: { order: { include: { vendor: true } } } });
    return rows.map((b) => ({ id: b.id, billNo: b.billNo, vendor: b.order.vendor.name, poNo: b.order.poNo, amount: Number(b.amount), status: b.status }));
  }

  async addBill(orderId: string, input: In<typeof vendorBillSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM purchase_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const o = await tx.purchaseOrder.findUnique({ where: { id: orderId }, include: { vendor: true, purchaseOrderLineOrder: { include: { goodsReceiptLineOrderLine: true } }, vendorBillOrder: true } });
      if (!o) throw errors.notFound();
      if (['PENDING_APPROVAL', 'DRAFT', 'CANCELLED'].includes(o.status)) throw errors.rule('INVALID_TRANSITION', 'A bill can be recorded against an approved order.');
      if (o.vendorBillOrder.some((b) => b.billNo === input.billNo)) throw errors.conflict('BILL_EXISTS', `Bill ${input.billNo} has already been recorded against this order.`);
      const delivered = o.purchaseOrderLineOrder.reduce((s, l) => s + l.unitPrice * BigInt(l.goodsReceiptLineOrderLine.reduce((n, r) => n + r.accepted, 0)), 0n);
      const billed = o.vendorBillOrder.filter((b) => b.status !== 'REJECTED').reduce((s, b) => s + b.amount, 0n);
      const matched = BigInt(input.amount) <= delivered - billed;
      const [code, label, type] = input.kind === 'ASSETS' ? ['FIXED_ASSETS', 'Furniture and equipment', 'ASSET'] : ['SUPPLIES_EXPENSE', 'School supplies', 'EXPENSE'];
      await tx.$executeRaw`INSERT INTO ledger_accounts (code, name, type) VALUES (${code}, ${label}, ${type}::"AccountType") ON CONFLICT (code) DO NOTHING`;
      const account = await tx.ledgerAccount.findUniqueOrThrow({ where: { code }, select: { id: true } });
      const bill = await tx.vendorBill.create({ data: { orderId, billNo: input.billNo, amount: input.amount, billedOn: new Date(input.billedOn), status: matched ? 'MATCHED' : 'HELD', ledgerAccountId: account.id, createdBy: actor.userId } });
      if (matched) await this.postBill(tx, bill, actor);
      else await this.approvals.submit(tx, { process: 'VENDOR_BILL_MISMATCH', entityType: 'vendor_bill', entityId: bill.id, amount: input.amount, summary: `Bill ${input.billNo} from ${o.vendor.name} is more than has been delivered on ${o.poNo}`, actor });
      return { id: bill.id, status: bill.status };
    });
  }

  async payBill(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const b = await tx.vendorBill.findUnique({ where: { id }, include: { order: true } });
      if (!b) throw errors.notFound();
      // Held for the rest of the transaction, so bank details cannot change between the check and the posting.
      await tx.$executeRaw`SELECT 1 FROM vendors WHERE id = ${b.order.vendorId}::uuid FOR UPDATE`;
      const v = await tx.vendor.findUniqueOrThrow({ where: { id: b.order.vendorId } });
      if (v.status !== 'ACTIVE') throw errors.rule('VENDOR_BLOCKED', `${v.name} is blocked. Unblock the vendor before paying them.`);
      if (v.bankEncrypted && !v.bankConfirmedBy) throw errors.rule('BANK_CHANGE_UNCONFIRMED', `The bank details of ${v.name} were changed and nobody has confirmed them yet. Confirm them with the vendor by phone first.`);
      const r = await tx.vendorBill.updateMany({ where: { id, status: 'MATCHED' }, data: { status: 'PAID', updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', `A bill that is ${b.status} cannot be paid.`);
      await post(tx, {
        date: this.today(), memo: `Payment of bill ${b.billNo} to ${v.name}`, sourceType: 'vendor_bill', sourceId: id, userId: actor.userId,
        lines: [{ account: 'ACCOUNTS_PAYABLE', debit: b.amount }, { account: 'BANK', credit: b.amount }],
      });
      await audit(tx, actor, { action: 'vendor_bill.paid', entityType: 'vendor_bill', entityId: id });
      return { id, status: 'PAID' as const };
    });
  }

  // ---- stock

  async items(): Promise<InventoryItemView[]> {
    const rows = await this.db.inventoryItem.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' } });
    const sums = new Map((await this.db.stockMovement.groupBy({ by: ['itemId'], _sum: { quantity: true } })).map((g) => [g.itemId, g._sum.quantity ?? 0]));
    return rows.map((i) => {
      const onHand = sums.get(i.id) ?? 0;
      return { id: i.id, sku: i.sku, name: i.name, unit: i.unit, kind: i.kind, reorderLevel: i.reorderLevel, onHand, low: i.kind === 'CONSUMABLE' && onHand < i.reorderLevel };
    });
  }

  async createItem(input: In<typeof inventoryItemSchema>, actor: Actor) {
    try {
      return await this.db.inventoryItem.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('ITEM_EXISTS', 'An item with this code already exists.');
      throw e;
    }
  }

  async requestItem(input: In<typeof itemRequestSchema>, actor: Actor) {
    if (!(await this.db.inventoryItem.count({ where: { id: input.itemId, kind: 'CONSUMABLE', archivedAt: null } }))) throw errors.notFound();
    return this.db.itemRequest.create({ data: { ...input, requestedBy: actor.userId!, createdBy: actor.userId }, select: { id: true } });
  }

  async itemRequests(): Promise<ItemRequestView[]> {
    const rows = await this.db.itemRequest.findMany({ where: { status: 'PENDING' }, orderBy: { id: 'asc' }, take: 300, include: { item: true } });
    return rows.map((r) => ({ id: r.id, item: r.item.name, unit: r.item.unit, quantity: r.quantity, purpose: r.purpose }));
  }

  async decideItemRequest(id: string, issue: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const found = await tx.itemRequest.findUnique({ where: { id } });
      if (!found) throw errors.notFound();
      // The item row is the lock: two issues of the last units take turns.
      await tx.$executeRaw`SELECT 1 FROM inventory_items WHERE id = ${found.itemId}::uuid FOR UPDATE`;
      const status = issue ? 'ISSUED' as const : 'REJECTED' as const;
      const r = await tx.itemRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('ALREADY_DECIDED', 'Someone has already dealt with this request.');
      if (issue) {
        const sum = await tx.stockMovement.aggregate({ where: { itemId: found.itemId }, _sum: { quantity: true } });
        const available = sum._sum.quantity ?? 0;
        if (found.quantity > available) throw errors.rule('INSUFFICIENT_STOCK', `Only ${available} in stock, and this request is for ${found.quantity}.`);
        await tx.stockMovement.create({ data: { itemId: found.itemId, quantity: -found.quantity, reason: 'ISSUE', sourceType: 'item_request', sourceId: id, createdBy: actor.userId } });
      }
      return { id, status };
    });
  }

  // ---- assets

  async assets(): Promise<AssetView[]> {
    const rows = await this.db.asset.findMany({
      orderBy: { assetTag: 'asc' },
      take: 1000,
      include: { item: true, assetAssignmentAsset: { where: { returnedOn: null }, include: { employee: { include: { person: true } }, room: true } } },
    });
    return rows.map((a) => {
      const open = a.assetAssignmentAsset[0];
      return { id: a.id, assetTag: a.assetTag, item: a.item.name, status: a.status, holder: open?.employee ? fullName(open.employee.person) : (open?.room?.name ?? null) };
    });
  }

  /** Counts the shelf: each difference becomes an adjustment, so the books match what is physically there. */
  async stockCount(input: In<typeof stockCountSchema>, actor: Actor): Promise<{ variances: StockVariance[] }> {
    return this.db.$transaction(async (tx) => {
      const ids = input.lines.map((l) => l.itemId).sort();
      const items = await tx.inventoryItem.findMany({ where: { id: { in: ids }, kind: 'CONSUMABLE', archivedAt: null } });
      if (items.length !== ids.length) throw errors.notFound();
      const countId = randomUUID();
      const variances: StockVariance[] = [];
      // Locked in a fixed order, so two counts cannot wait on each other.
      for (const id of ids) {
        await tx.$executeRaw`SELECT 1 FROM inventory_items WHERE id = ${id}::uuid FOR UPDATE`;
        const item = items.find((i) => i.id === id)!;
        const counted = input.lines.find((l) => l.itemId === id)!.counted;
        const before = (await tx.stockMovement.aggregate({ where: { itemId: id }, _sum: { quantity: true } }))._sum.quantity ?? 0;
        if (counted === before) continue;
        await tx.stockMovement.create({ data: { itemId: id, quantity: counted - before, reason: 'ADJUSTMENT', sourceType: 'stock_count', sourceId: countId, note: input.note, createdBy: actor.userId } });
        variances.push({ itemId: id, item: item.name, before, counted, difference: counted - before });
      }
      await audit(tx, actor, { action: 'stock.counted', entityType: 'inventory_item', entityId: ids[0]!, reason: input.note, after: { items: ids.length, variances: variances.length } });
      return { variances };
    });
  }

  async requestDisposal(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const a = await tx.asset.findUnique({ where: { id }, include: { item: true } });
      if (!a) throw errors.notFound();
      if (!['IN_STORE', 'IN_REPAIR', 'LOST'].includes(a.status)) {
        throw errors.rule('NOT_DISPOSABLE', a.status === 'ASSIGNED' ? 'This asset is with somebody. Record its return first.' : 'This asset has already been disposed of.');
      }
      await this.approvals.submit(tx, { process: 'ASSET_DISPOSAL', entityType: 'asset', entityId: id, amount: Number(a.cost), payload: { reason }, summary: `Dispose of ${a.assetTag} (${a.item.name}): ${reason}`, actor });
      return { id };
    });
  }

  async assignAsset(id: string, input: In<typeof assignAssetSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (input.employeeId && !(await tx.employee.count({ where: { id: input.employeeId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } }))) throw errors.notFound();
      if (input.roomId && !(await tx.room.count({ where: { id: input.roomId } }))) throw errors.notFound();
      const r = await tx.asset.updateMany({ where: { id, status: 'IN_STORE' }, data: { status: 'ASSIGNED', updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.asset.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only something that is in the store can be given out. Record its return first.');
      }
      await tx.assetAssignment.create({ data: { assetId: id, employeeId: input.employeeId ?? null, roomId: input.roomId ?? null, assignedOn: new Date(this.today()), createdBy: actor.userId } });
      await audit(tx, actor, { action: 'asset.assigned', entityType: 'asset', entityId: id, after: input });
      return { id, status: 'ASSIGNED' as const };
    });
  }

  async returnAsset(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.asset.updateMany({ where: { id, status: 'ASSIGNED' }, data: { status: 'IN_STORE', updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This item is not with anybody at the moment.');
      await tx.assetAssignment.updateMany({ where: { assetId: id, returnedOn: null }, data: { returnedOn: new Date(isoDay(new Date(this.today()))), updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'asset.returned', entityType: 'asset', entityId: id });
      return { id, status: 'IN_STORE' as const };
    });
  }
}

@Controller()
export class ProcurementController {
  constructor(private readonly p: Procurement) {}

  @RequirePermission('purchases.read')
  @Get('vendors')
  async vendors() {
    return list(await this.p.vendors());
  }

  @RequirePermission('vendors.manage')
  @Post('vendors')
  createVendor(@Body(new Valid(vendorSchema)) b: In<typeof vendorSchema>, @CurrentActor() actor: Actor) {
    return this.p.createVendor(b, actor);
  }

  @RequirePermission('vendors.manage')
  @Post('vendors/:id/status')
  @HttpCode(200)
  vendorStatus(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(vendorStatusSchema)) b: In<typeof vendorStatusSchema>, @CurrentActor() actor: Actor) {
    return this.p.setVendorStatus(id, b, actor);
  }

  @RequirePermission('vendors.manage')
  @Put('vendors/:id/bank')
  vendorBank(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(bankAccountSchema)) b: In<typeof bankAccountSchema>, @CurrentActor() actor: Actor) {
    return this.p.setVendorBank(id, b, actor);
  }

  @RequirePermission('vendors.bank.confirm')
  @Post('vendors/:id/bank/confirm')
  @HttpCode(200)
  confirmBank(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.p.confirmVendorBank(id, actor);
  }

  @RequirePermission('purchases.read')
  @Get('purchase-requisitions')
  async requisitions() {
    return list(await this.p.requisitions());
  }

  @RequirePermission('requisitions.create')
  @Post('purchase-requisitions')
  requisition(@Body(new Valid(requisitionSchema)) b: In<typeof requisitionSchema>, @CurrentActor() actor: Actor) {
    return this.p.requisition(b, actor);
  }

  @RequirePermission('purchases.read')
  @Get('purchase-orders')
  async orders() {
    return list(await this.p.orders());
  }

  @RequirePermission('purchases.read')
  @Get('purchase-orders/:id')
  order(@Param('id', ParseUUIDPipe) id: string) {
    return this.p.order(id);
  }

  @RequirePermission('purchases.manage')
  @Post('purchase-orders')
  createOrder(@Body(new Valid(purchaseOrderSchema)) b: In<typeof purchaseOrderSchema>, @CurrentActor() actor: Actor) {
    return this.p.createOrder(b, actor);
  }

  @RequirePermission('inventory.manage')
  @Post('purchase-orders/:id/receipts')
  receive(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(goodsReceiptSchema)) b: In<typeof goodsReceiptSchema>, @Headers('idempotency-key') key: string | undefined, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.p.receive(id, b, key, ctx, actor);
  }

  @RequirePermission('purchases.manage')
  @Post('purchase-orders/:id/close')
  @HttpCode(200)
  close(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(closeOrderSchema)) b: In<typeof closeOrderSchema>, @CurrentActor() actor: Actor) {
    return this.p.close(id, b.reason, actor);
  }

  @RequirePermission('purchases.read')
  @Get('vendor-bills')
  async bills() {
    return list(await this.p.bills());
  }

  @RequirePermission('purchases.manage')
  @Post('purchase-orders/:id/bills')
  addBill(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(vendorBillSchema)) b: In<typeof vendorBillSchema>, @CurrentActor() actor: Actor) {
    return this.p.addBill(id, b, actor);
  }

  @RequirePermission('purchases.manage')
  @Post('vendor-bills/:id/pay')
  @HttpCode(200)
  payBill(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.p.payBill(id, actor);
  }

  /** Any member of staff may see what is in stock, so they can ask for some. */
  @RequirePermission('requisitions.create')
  @Get('inventory-items')
  async items() {
    return list(await this.p.items());
  }

  @RequirePermission('inventory.manage')
  @Post('inventory-items')
  createItem(@Body(new Valid(inventoryItemSchema)) b: In<typeof inventoryItemSchema>, @CurrentActor() actor: Actor) {
    return this.p.createItem(b, actor);
  }

  @RequirePermission('requisitions.create')
  @Post('item-requests')
  requestItem(@Body(new Valid(itemRequestSchema)) b: In<typeof itemRequestSchema>, @CurrentActor() actor: Actor) {
    return this.p.requestItem(b, actor);
  }

  @RequirePermission('inventory.manage')
  @Get('item-requests')
  async itemRequests() {
    return list(await this.p.itemRequests());
  }

  @RequirePermission('inventory.manage')
  @Post('item-requests/:id/issue')
  @HttpCode(200)
  issue(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.p.decideItemRequest(id, true, actor);
  }

  @RequirePermission('inventory.manage')
  @Post('item-requests/:id/reject')
  @HttpCode(200)
  rejectItem(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.p.decideItemRequest(id, false, actor);
  }

  @RequirePermission('inventory.manage')
  @Get('assets')
  async assets() {
    return list(await this.p.assets());
  }

  @RequirePermission('inventory.manage')
  @Post('assets/:id/assign')
  @HttpCode(200)
  assignAsset(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(assignAssetSchema)) b: In<typeof assignAssetSchema>, @CurrentActor() actor: Actor) {
    return this.p.assignAsset(id, b, actor);
  }

  @RequirePermission('inventory.manage')
  @Post('stock-counts')
  @HttpCode(200)
  stockCount(@Body(new Valid(stockCountSchema)) b: In<typeof stockCountSchema>, @CurrentActor() actor: Actor) {
    return this.p.stockCount(b, actor);
  }

  @RequirePermission('inventory.manage')
  @Post('assets/:id/dispose')
  @HttpCode(200)
  dispose(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(disposeAssetSchema)) b: In<typeof disposeAssetSchema>, @CurrentActor() actor: Actor) {
    return this.p.requestDisposal(id, b.reason, actor);
  }

  @RequirePermission('inventory.manage')
  @Post('assets/:id/return')
  @HttpCode(200)
  returnAsset(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.p.returnAsset(id, actor);
  }
}
