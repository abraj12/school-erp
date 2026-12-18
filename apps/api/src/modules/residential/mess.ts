import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, type OnModuleInit } from '@nestjs/common';
import {
  canteenItemSchema, canteenSaleSchema, mealRebateSchema, mealServeSchema, mealSubscriptionSchema, mealVenueSchema, menuSchema,
  type ChildMenuItem, type MealRebateView, type MealVenueView, type VenueToday,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { istDate } from '../calendar/working-days.js';
import { audit } from '../audit/index.js';
import { Approvals } from '../finance/approvals.js';
import { idempotent } from '../finance/idempotency.js';
import { post } from '../finance/ledger.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { fullName, isoDay, isUniqueViolation, list } from '../operations/shared.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class Mess implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
  ) {}

  onModuleInit() {
    this.approvals.register('MEAL_REBATE', {
      approve: async (tx, c) => {
        const r = await tx.mealRebate.findUnique({ where: { id: c.entityId } });
        if (!r || r.status !== 'PENDING') throw errors.rule('INVALID_TRANSITION', 'This rebate is no longer waiting for a decision.');
        await this.assertNotBilled(tx, r.studentId, isoDay(r.fromDate), isoDay(r.untilDate));
        await tx.mealRebate.update({ where: { id: r.id }, data: { status: 'APPROVED', updatedBy: c.actor.userId } });
      },
      reject: async (tx, c) => void (await tx.mealRebate.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
  }

  /**
   * Takes the same lock as an invoice run's approval, so a month cannot be billed while a rebate for it is being checked.
   * What has been invoiced is changed by the Accountant, with the usual approval.
   */
  private async assertNotBilled(tx: Tx, studentId: string, from: string, until: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('invoice_run'))`;
    const months: string[] = [];
    for (let d = new Date(`${from.slice(0, 7)}-01`); d <= new Date(until); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(d.toISOString().slice(0, 7));
    if (await tx.invoice.count({ where: { studentId, periodKey: { in: months }, status: { not: 'CANCELLED' }, lines: { some: { kind: 'CHARGE', feeHead: { kind: 'MESS' } } } } })) {
      throw errors.rule('ALREADY_BILLED', 'Meals for part of these days have already been invoiced. Ask the Accountant to adjust that invoice.');
    }
  }

  private today() {
    return istDate(this.clock.now());
  }

  async venues(): Promise<MealVenueView[]> {
    return (await this.db.mealVenue.findMany({ orderBy: { name: 'asc' } })).map((v) => ({ id: v.id, name: v.name }));
  }

  async addVenue(name: string, actor: Actor) {
    try {
      return await this.db.mealVenue.create({ data: { name, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('VENUE_EXISTS', 'A mess or canteen with this name already exists.');
      throw e;
    }
  }

  async students() {
    const rows = await this.db.student.findMany({ where: { status: 'ACTIVE' }, include: { person: true }, orderBy: { person: { firstName: 'asc' } } });
    return rows.map((s) => ({ id: s.id, name: `${fullName(s.person)} (${s.admissionNo})` }));
  }

  async today_(venueId: string): Promise<VenueToday> {
    if (!(await this.db.mealVenue.count({ where: { id: venueId } }))) throw errors.notFound();
    const date = new Date(this.today());
    const subs = await this.db.mealSubscription.findMany({ where: { venueId, validFrom: { lte: date }, OR: [{ validUntil: null }, { validUntil: { gte: date } }], student: { status: 'ACTIVE' } }, include: { student: { include: { person: true } } }, orderBy: { student: { person: { firstName: 'asc' } } } });
    const served = { BREAKFAST: 0, LUNCH: 0, SNACKS: 0, DINNER: 0 };
    for (const g of await this.db.mealAttendance.groupBy({ by: ['meal'], where: { venueId, date }, _count: true })) served[g.meal] = g._count;
    const items = await this.db.canteenItem.findMany({ where: { venueId, archivedAt: null }, orderBy: { name: 'asc' } });
    return { headcount: subs.length, served, subscribers: subs.map((x) => ({ id: x.studentId, name: fullName(x.student.person) })), items: items.map((i) => ({ id: i.id, name: i.name, price: Number(i.price) })) };
  }

  async subscribe(input: In<typeof mealSubscriptionSchema>, actor: Actor) {
    if (!(await this.db.mealVenue.count({ where: { id: input.venueId } })) || !(await this.db.student.count({ where: { id: input.studentId, status: 'ACTIVE' } }))) throw errors.notFound();
    if (await this.db.mealSubscription.count({ where: { venueId: input.venueId, studentId: input.studentId, validUntil: null } })) throw errors.conflict('ALREADY_SUBSCRIBED', 'This child is already signed up here.');
    return this.db.mealSubscription.create({ data: { ...input, validFrom: new Date(input.validFrom), createdBy: actor.userId }, select: { id: true } });
  }

  /** Days a child is away and should not be charged for meals. The Principal agrees to it, since it lowers what the family pays. */
  async addRebate(input: In<typeof mealRebateSchema>, actor: Actor) {
    if ((Date.parse(input.until) - Date.parse(input.from)) / 86_400_000 > 92) throw errors.rule('REBATE_TOO_LONG', 'A rebate can cover three months at most. Ask for another one after that.');
    return this.db.$transaction(async (tx) => {
      if (!(await tx.student.count({ where: { id: input.studentId, status: 'ACTIVE' } }))) throw errors.notFound();
      await this.assertNotBilled(tx, input.studentId, input.from, input.until);
      const r = await tx.mealRebate.create({ data: { studentId: input.studentId, fromDate: new Date(input.from), untilDate: new Date(input.until), reason: input.reason, createdBy: actor.userId }, select: { id: true } });
      await this.approvals.submit(tx, { process: 'MEAL_REBATE', entityType: 'meal_rebate', entityId: r.id, summary: `Meal rebate from ${input.from} to ${input.until}: ${input.reason}`, actor });
      await audit(tx, actor, { action: 'meal_rebate.requested', entityType: 'meal_rebate', entityId: r.id, after: { from: input.from, until: input.until } });
      return r;
    });
  }

  async rebates(): Promise<MealRebateView[]> {
    const rows = await this.db.mealRebate.findMany({ orderBy: { id: 'desc' }, take: 200, include: { student: { include: { person: true } } } });
    return rows.map((r) => ({ id: r.id, student: fullName(r.student.person), from: isoDay(r.fromDate), until: isoDay(r.untilDate), reason: r.reason, status: r.status }));
  }

  async serve(input: In<typeof mealServeSchema>, actor: Actor) {
    const date = new Date(this.today());
    if (!(await this.db.mealSubscription.count({ where: { venueId: input.venueId, studentId: input.studentId, validFrom: { lte: date }, OR: [{ validUntil: null }, { validUntil: { gte: date } }] } }))) throw errors.rule('NOT_SUBSCRIBED', 'This child is not signed up for meals here.');
    // Scanning the same child twice for the same meal is normal at a counter, and counts once.
    await this.db.mealAttendance.createMany({ data: [{ ...input, date, createdBy: actor.userId }], skipDuplicates: true });
    return { ok: true };
  }

  async setMenu(input: In<typeof menuSchema>, actor: Actor) {
    if (!(await this.db.mealVenue.count({ where: { id: input.venueId } }))) throw errors.notFound();
    const date = new Date(input.date);
    await this.db.menu.upsert({ where: { venueId_date_meal: { venueId: input.venueId, date, meal: input.meal } }, create: { ...input, date, createdBy: actor.userId }, update: { items: input.items, updatedBy: actor.userId } });
    return { ok: true };
  }

  async menuFor(personId: string, studentId: string): Promise<ChildMenuItem[]> {
    if (!(await this.db.studentGuardian.count({ where: { studentId, portalAccess: true, guardian: { personId } } }))) throw errors.notFound();
    const today = Date.parse(this.today());
    const rows = await this.db.menu.findMany({
      where: { date: { gte: new Date(today), lte: new Date(today + 6 * 86_400_000) }, venue: { mealSubscriptionVenue: { some: { studentId, OR: [{ validUntil: null }, { validUntil: { gte: new Date(today) } }] } } } },
      include: { venue: true }, orderBy: [{ date: 'asc' }, { meal: 'asc' }],
    });
    return rows.map((m) => ({ date: isoDay(m.date), meal: m.meal, venue: m.venue.name, items: m.items }));
  }

  async addItem(input: In<typeof canteenItemSchema>, actor: Actor) {
    if (!(await this.db.mealVenue.count({ where: { id: input.venueId } }))) throw errors.notFound();
    return this.db.canteenItem.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
  }

  async sell(input: In<typeof canteenSaleSchema>, key: string | undefined, auth: AuthContext, actor: Actor) {
    return idempotent(this.db, { userId: auth.userId, key, request: input }, async (tx) => {
      const items = new Map((await tx.canteenItem.findMany({ where: { id: { in: input.lines.map((l) => l.itemId) }, venueId: input.venueId, archivedAt: null } })).map((i) => [i.id, i]));
      // Prices come from the item list. Whatever the till screen thought the price was is irrelevant.
      const lines = input.lines.map((l) => {
        const item = items.get(l.itemId);
        if (!item) throw errors.notFound();
        return { name: item.name, quantity: l.quantity, price: Number(item.price) };
      });
      const total = lines.reduce((s, l) => s + l.price * l.quantity, 0);
      const sale = await tx.canteenSale.create({ data: { venueId: input.venueId, method: input.method, total, lines, createdBy: actor.userId }, select: { id: true } });
      await tx.$executeRaw`INSERT INTO ledger_accounts (code, name, type) VALUES ('CANTEEN_INCOME', 'Canteen sales', 'INCOME') ON CONFLICT (code) DO NOTHING`;
      await post(tx, {
        date: this.today(), memo: 'Canteen sale', sourceType: 'canteen_sale', sourceId: sale.id, userId: actor.userId,
        lines: [{ account: input.method === 'CASH' ? 'CASH' : 'BANK', debit: total }, { account: 'CANTEEN_INCOME', credit: total }],
      });
      return { id: sale.id, total };
    });
  }
}

@Controller()
export class MessController {
  constructor(private readonly mess: Mess) {}

  @RequirePermission('mess.manage')
  @Get('mess/rebates')
  async rebates() {
    return list(await this.mess.rebates());
  }

  @RequirePermission('mess.manage')
  @Post('mess/rebates')
  addRebate(@Body(new Valid(mealRebateSchema)) b: In<typeof mealRebateSchema>, @CurrentActor() actor: Actor) {
    return this.mess.addRebate(b, actor);
  }

  @RequirePermission('mess.manage')
  @Get('meal-venues')
  async venues() {
    return list(await this.mess.venues());
  }

  @RequirePermission('mess.manage')
  @Get('meal-students')
  async students() {
    return list(await this.mess.students());
  }

  @RequirePermission('mess.manage')
  @Post('meal-venues')
  addVenue(@Body(new Valid(mealVenueSchema)) b: In<typeof mealVenueSchema>, @CurrentActor() actor: Actor) {
    return this.mess.addVenue(b.name, actor);
  }

  @RequirePermission('mess.manage')
  @Get('meal-venues/:id/today')
  today(@Param('id', ParseUUIDPipe) id: string) {
    return this.mess.today_(id);
  }

  @RequirePermission('mess.manage')
  @Post('meal-subscriptions')
  subscribe(@Body(new Valid(mealSubscriptionSchema)) b: In<typeof mealSubscriptionSchema>, @CurrentActor() actor: Actor) {
    return this.mess.subscribe(b, actor);
  }

  @RequirePermission('mess.manage')
  @Post('meal-attendance')
  @HttpCode(200)
  serve(@Body(new Valid(mealServeSchema)) b: In<typeof mealServeSchema>, @CurrentActor() actor: Actor) {
    return this.mess.serve(b, actor);
  }

  @RequirePermission('mess.manage')
  @Put('menus')
  setMenu(@Body(new Valid(menuSchema)) b: In<typeof menuSchema>, @CurrentActor() actor: Actor) {
    return this.mess.setMenu(b, actor);
  }

  @RequirePermission('mess.manage')
  @Post('canteen/items')
  addItem(@Body(new Valid(canteenItemSchema)) b: In<typeof canteenItemSchema>, @CurrentActor() actor: Actor) {
    return this.mess.addItem(b, actor);
  }

  @RequirePermission('mess.manage')
  @Post('canteen/sales')
  sell(@Body(new Valid(canteenSaleSchema)) b: In<typeof canteenSaleSchema>, @Headers('idempotency-key') key: string | undefined, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.mess.sell(b, key, ctx, actor);
  }

  /** The week's menu at the places a linked child eats. */
  @Authenticated()
  @Get('me/children/:id/menu')
  async menu(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.mess.menuFor(ctx.personId, id));
  }
}
