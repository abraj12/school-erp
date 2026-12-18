import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  complaintMessageSchema, complaintReplySchema, complaintSchema, complaintStatusSchema, healthProfileSchema, healthVisitSchema, searchQuerySchema,
  type ComplaintListItem, type ComplaintView, type HealthProfileData, type HealthStudentOption, type HealthVisitView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { FieldCrypto } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { ComplaintStatus, Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { today } from '../iam/application/access.service.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { fullName, list, nextNumber } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class Health {
  private readonly crypto: FieldCrypto;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) config: Config,
  ) {
    this.crypto = new FieldCrypto(config.FIELD_ENCRYPTION_KEY);
  }

  async find(q: string): Promise<HealthStudentOption[]> {
    const rows = await this.db.student.findMany({
      where: { status: 'ACTIVE', OR: [{ admissionNo: { startsWith: q, mode: 'insensitive' } }, { person: { firstName: { startsWith: q, mode: 'insensitive' } } }] },
      include: { person: true }, take: 20, orderBy: { person: { firstName: 'asc' } },
    });
    return rows.map((s) => ({ id: s.id, name: fullName(s.person), admissionNo: s.admissionNo }));
  }

  async profile(studentId: string, actor: Actor): Promise<HealthProfileData | null> {
    if (!(await this.db.student.count({ where: { id: studentId } }))) throw errors.notFound();
    // Logged before anything is returned: if the read cannot be recorded, it does not happen.
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'health_profile.viewed', entityType: 'student', entityId: studentId }));
    const p = await this.db.healthProfile.findUnique({ where: { studentId } });
    return p ? (JSON.parse(this.crypto.decrypt(p.dataEncrypted)) as HealthProfileData) : null;
  }

  async saveProfile(studentId: string, input: HealthProfileData, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.student.count({ where: { id: studentId } }))) throw errors.notFound();
      const data = { dataEncrypted: this.crypto.encrypt(JSON.stringify(input)), summaryEncrypted: input.emergencySummary ? this.crypto.encrypt(input.emergencySummary) : null };
      await tx.healthProfile.upsert({ where: { studentId }, create: { studentId, ...data, createdBy: actor.userId }, update: { ...data, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'health_profile.saved', entityType: 'student', entityId: studentId });
      return { studentId };
    });
  }

  async summary(studentId: string, auth: AuthContext, actor: Actor): Promise<{ summary: string | null }> {
    if (!auth.permissions.has('health.summary.read')) {
      const now = today(this.clock);
      const teaches = await this.db.enrollment.count({
        where: { studentId, status: 'ACTIVE', section: { assignments: { some: { employee: { personId: auth.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } }, validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gte: now } }] } } } },
      });
      if (!teaches) throw errors.notFound();
    }
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'health_summary.viewed', entityType: 'student', entityId: studentId }));
    const p = await this.db.healthProfile.findUnique({ where: { studentId }, select: { summaryEncrypted: true } });
    return { summary: p?.summaryEncrypted ? this.crypto.decrypt(p.summaryEncrypted) : null };
  }

  async visits(studentId: string, actor: Actor): Promise<HealthVisitView[]> {
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'health_visits.viewed', entityType: 'student', entityId: studentId }));
    const rows = await this.db.healthVisit.findMany({ where: { studentId }, orderBy: { visitedAt: 'desc' }, take: 200 });
    return rows.map((v) => {
      const d = JSON.parse(this.crypto.decrypt(v.detailsEncrypted)) as { complaint: string; treatment: string };
      return { id: v.id, visitedAt: v.visitedAt.toISOString(), complaint: d.complaint, treatment: d.treatment, outcome: v.outcome };
    });
  }

  async addVisit(studentId: string, input: In<typeof healthVisitSchema>, actor: Actor) {
    if (!(await this.db.student.count({ where: { id: studentId } }))) throw errors.notFound();
    return this.db.healthVisit.create({ data: { studentId, visitedAt: this.clock.now(), outcome: input.outcome, detailsEncrypted: this.crypto.encrypt(JSON.stringify({ complaint: input.complaint, treatment: input.treatment })), createdBy: actor.userId }, select: { id: true } });
  }
}

const COMPLAINT_FROM: Record<'IN_PROGRESS' | 'RESOLVED' | 'CLOSED', readonly ComplaintStatus[]> = {
  IN_PROGRESS: ['OPEN', 'RESOLVED'],
  RESOLVED: ['OPEN', 'IN_PROGRESS'],
  CLOSED: ['RESOLVED'],
};

@Injectable()
export class Complaints {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  private item(c: { id: string; ticketNo: string; category: ComplaintListItem['category']; subject: string; status: ComplaintStatus; confidential: boolean; dueAt: Date }): ComplaintListItem {
    const open = c.status === 'OPEN' || c.status === 'IN_PROGRESS';
    return { id: c.id, ticketNo: c.ticketNo, category: c.category, subject: c.subject, status: c.status, confidential: c.confidential, overdue: open && c.dueAt < this.clock.now() };
  }

  /**
   * What the caller may see as a handler: confidential tickets need their own permission. A hostel warden handles
   * hostel complaints only, and never a confidential one.
   */
  private handled(auth: AuthContext, as: 'office' | 'warden' = 'office'): Prisma.ComplaintWhereInput {
    if (as === 'warden') return { category: 'HOSTEL', confidential: false };
    return auth.permissions.has('complaints.confidential') ? {} : { confidential: false };
  }

  /** Wardens (and whoever manages the hostels) may work on hostel complaints. */
  async assertWarden(auth: AuthContext) {
    if (auth.permissions.has('hostels.manage')) return;
    if (!(await this.db.hostelWarden.count({ where: { employee: { personId: auth.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } } }))) throw errors.notFound();
  }

  async list(auth: AuthContext, as: 'office' | 'warden' = 'office') {
    if (as === 'warden') await this.assertWarden(auth);
    const rows = await this.db.complaint.findMany({ where: this.handled(auth, as), orderBy: { id: 'desc' }, take: 300 });
    return rows.map((c) => this.item(c));
  }

  private async view(where: Prisma.ComplaintWhereInput, includeInternal: boolean): Promise<ComplaintView> {
    const c = await this.db.complaint.findFirst({ where, include: { complaintMessageComplaint: { where: includeInternal ? {} : { internal: false }, orderBy: { id: 'asc' } } } });
    if (!c) throw errors.notFound();
    return { ...this.item(c), description: c.description, messages: c.complaintMessageComplaint.map((m) => ({ id: m.id, body: m.body, internal: m.internal, fromStaff: m.fromStaff, at: m.createdAt.toISOString() })) };
  }

  async get(id: string, auth: AuthContext, as: 'office' | 'warden' = 'office') {
    if (as === 'warden') await this.assertWarden(auth);
    return this.view({ id, ...this.handled(auth, as) }, true);
  }

  async reply(id: string, input: In<typeof complaintMessageSchema>, auth: AuthContext, as: 'office' | 'warden' = 'office') {
    if (as === 'warden') await this.assertWarden(auth);
    if (!(await this.db.complaint.count({ where: { id, ...this.handled(auth, as) } }))) throw errors.notFound();
    return this.db.complaintMessage.create({ data: { complaintId: id, body: input.body, internal: input.internal, fromStaff: true, createdBy: auth.userId }, select: { id: true } });
  }

  async move(id: string, to: In<typeof complaintStatusSchema>['to'], auth: AuthContext, actor: Actor, as: 'office' | 'warden' = 'office') {
    if (as === 'warden') await this.assertWarden(auth);
    return this.db.$transaction(async (tx) => {
      if (!(await tx.complaint.count({ where: { id, ...this.handled(auth, as) } }))) throw errors.notFound();
      const r = await tx.complaint.updateMany({ where: { id, status: { in: [...COMPLAINT_FROM[to]] } }, data: { status: to, updatedBy: auth.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This complaint cannot be moved to that stage from where it is now.');
      await audit(tx, actor, { action: `complaint.${to.toLowerCase()}`, entityType: 'complaint', entityId: id });
      return { id, status: to };
    });
  }

  async raise(input: In<typeof complaintSchema>, auth: AuthContext) {
    const made = await this.db.$transaction(async (tx) => {
      const now = this.clock.now();
      const hours = input.category === 'SAFETY' ? 24 : 7 * 24;
      return tx.complaint.create({
        data: {
          ...input,
          // A complaint about a member of staff must not land in front of that person's colleagues by default.
          confidential: input.confidential || input.category === 'STAFF_CONDUCT',
          ticketNo: await nextNumber(tx, 'GR', istDate(now)), createdAt: now, dueAt: new Date(now.getTime() + hours * 3_600_000),
          raisedByPersonId: auth.personId, createdBy: auth.userId,
        },
        select: { id: true, ticketNo: true },
      });
    });
    // A hostel complaint goes to the wardens as well as the office. A confidential one stays with the office.
    if (input.category === 'HOSTEL' && !input.confidential) {
      const wardens = await this.db.hostelWarden.findMany({ where: { employee: { status: { in: ['ACTIVE', 'ON_NOTICE'] } } }, select: { employee: { select: { personId: true } } } });
      for (const personId of new Set(wardens.map((w) => w.employee.personId))) {
        await this.notifications.notify({
          eventKey: 'complaint.hostel', personId, dedupeKey: `complaint.hostel:${made.id}:${personId}`, channels: ['EMAIL'],
          title: `New hostel complaint ${made.ticketNo}`, body: `A hostel complaint, ${made.ticketNo}, has been raised. Please look at it under Hostel complaints.`,
        });
      }
    }
    return made;
  }

  async mine(personId: string) {
    const rows = await this.db.complaint.findMany({ where: { raisedByPersonId: personId }, orderBy: { id: 'desc' }, take: 100 });
    return rows.map((c) => this.item(c));
  }

  myView(id: string, personId: string) {
    return this.view({ id, raisedByPersonId: personId }, false);
  }

  async myReply(id: string, body: string, auth: AuthContext) {
    if (!(await this.db.complaint.count({ where: { id, raisedByPersonId: auth.personId } }))) throw errors.notFound();
    return this.db.complaintMessage.create({ data: { complaintId: id, body, fromStaff: false, createdBy: auth.userId }, select: { id: true } });
  }
}

@Controller()
export class CareController {
  constructor(
    private readonly health: Health,
    private readonly complaints: Complaints,
  ) {}

  @RequirePermission('health.manage')
  @Get('health/students')
  async find(@Query(new Valid(searchQuerySchema)) q: In<typeof searchQuerySchema>) {
    return list(await this.health.find(q.q));
  }

  @RequirePermission('health.manage')
  @Get('students/:id/health-profile')
  async profile(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return { profile: await this.health.profile(id, actor) };
  }

  @RequirePermission('health.manage')
  @Put('students/:id/health-profile')
  saveProfile(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(healthProfileSchema)) b: In<typeof healthProfileSchema>, @CurrentActor() actor: Actor) {
    return this.health.saveProfile(id, b, actor);
  }

  /** ASSIGNED callers are limited by the service to students in classes they teach. */
  @RequirePermission('health.summary.read', { scopes: ['ALL', 'ASSIGNED'] })
  @Get('students/:id/emergency-summary')
  summary(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.health.summary(id, ctx, actor);
  }

  @RequirePermission('health.manage')
  @Get('students/:id/health-visits')
  async visits(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return list(await this.health.visits(id, actor));
  }

  @RequirePermission('health.manage')
  @Post('students/:id/health-visits')
  addVisit(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(healthVisitSchema)) b: In<typeof healthVisitSchema>, @CurrentActor() actor: Actor) {
    return this.health.addVisit(id, b, actor);
  }

  @RequirePermission('complaints.handle')
  @Get('complaints')
  async all(@Auth() ctx: AuthContext) {
    return list(await this.complaints.list(ctx));
  }

  @RequirePermission('complaints.handle')
  @Get('complaints/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.complaints.get(id, ctx);
  }

  @RequirePermission('complaints.handle')
  @Post('complaints/:id/messages')
  reply(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(complaintMessageSchema)) b: In<typeof complaintMessageSchema>, @Auth() ctx: AuthContext) {
    return this.complaints.reply(id, b, ctx);
  }

  @RequirePermission('complaints.handle')
  @Post('complaints/:id/status')
  @HttpCode(200)
  status(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(complaintStatusSchema)) b: In<typeof complaintStatusSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.complaints.move(id, b.to, ctx, actor);
  }

  /** Anyone signed in may raise a complaint, and sees only their own. */
  @RequirePermission('hostels.operate')
  @Get('hostel-complaints')
  async hostelList(@Auth() ctx: AuthContext) {
    return list(await this.complaints.list(ctx, 'warden'));
  }

  @RequirePermission('hostels.operate')
  @Get('hostel-complaints/:id')
  hostelGet(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.complaints.get(id, ctx, 'warden');
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-complaints/:id/messages')
  hostelReply(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(complaintMessageSchema)) b: In<typeof complaintMessageSchema>, @Auth() ctx: AuthContext) {
    return this.complaints.reply(id, b, ctx, 'warden');
  }

  @RequirePermission('hostels.operate')
  @Post('hostel-complaints/:id/status')
  @HttpCode(200)
  hostelMove(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(complaintStatusSchema)) b: In<typeof complaintStatusSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.complaints.move(id, b.to, ctx, actor, 'warden');
  }

  @Authenticated()
  @Post('me/complaints')
  raise(@Body(new Valid(complaintSchema)) b: In<typeof complaintSchema>, @Auth() ctx: AuthContext) {
    return this.complaints.raise(b, ctx);
  }

  @Authenticated()
  @Get('me/complaints')
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.complaints.mine(ctx.personId));
  }

  @Authenticated()
  @Get('me/complaints/:id')
  myView(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.complaints.myView(id, ctx.personId);
  }

  @Authenticated()
  @Post('me/complaints/:id/messages')
  myReply(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(complaintReplySchema)) b: In<typeof complaintReplySchema>, @Auth() ctx: AuthContext) {
    return this.complaints.myReply(id, b.body, ctx);
  }
}
