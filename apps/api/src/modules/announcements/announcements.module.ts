import { Body, Controller, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { announcementSchema, attachFileSchema, audiencePreviewSchema, scheduleAnnouncementSchema, type AckSummary, type AttachedFileView, type Audience, type AnnouncementView, type MyAnnouncement } from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { CLOCK, type Clock } from '../../common/clock.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { AnnouncementStatus, Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { FilesService } from '../files/application/files.service.js';
import { FilesModule } from '../files/files.module.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { emit } from '../platform/events/outbox.js';
import { resolveAudience } from './audience.js';
import { ScheduledAnnouncements } from './scheduled.js';

type In<S extends z.ZodType> = z.output<S>;
const FILE_OWNER = 'announcement';

@Controller('announcements')
export class AnnouncementsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    // Staff who manage announcements always; everyone else only while it is published and addressed to them.
    this.files.registerOwner(FILE_OWNER, async (id, auth) => {
      if (auth.permissions.has('announcements.manage')) return true;
      const a = await this.db.announcement.findUnique({ where: { id }, select: { status: true, audience: true } });
      if (a?.status !== 'PUBLISHED') return false;
      return (await resolveAudience(this.db, a.audience as unknown as Audience)).includes(auth.personId);
    });
  }

  @RequirePermission('announcements.manage')
  @Get(':id/files')
  async attached(@Param('id', ParseUUIDPipe) id: string) {
    if (!(await this.db.announcement.count({ where: { id } }))) throw errors.notFound();
    const rows = await this.db.file.findMany({ where: { ownerType: FILE_OWNER, ownerId: id }, orderBy: { linkedAt: 'asc' } });
    return { items: rows.map((f): AttachedFileView => ({ id: f.id, name: f.originalName, scan: f.scanStatus })), nextCursor: null };
  }

  @RequirePermission('announcements.manage')
  @Post(':id/files')
  async attach(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(attachFileSchema)) b: In<typeof attachFileSchema>, @CurrentActor() actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const a = await tx.announcement.findUnique({ where: { id }, select: { status: true } });
      if (!a) throw errors.notFound();
      if (a.status !== 'DRAFT') throw errors.rule('INVALID_TRANSITION', 'Files can be added only while the announcement is a draft.');
      await this.files.attach(tx, b.fileId, { type: FILE_OWNER, id, classification: 'CONFIDENTIAL' }, actor);
      await audit(tx, actor, { action: 'announcement.file_attached', entityType: 'announcement', entityId: id });
      return { fileId: b.fileId };
    });
  }

  @RequirePermission('announcements.manage')
  @Get()
  async list() {
    const rows = await this.db.announcement.findMany({ orderBy: { id: 'desc' }, take: 100 });
    return {
      items: rows.map((r): AnnouncementView => ({ id: r.id, title: r.title, body: r.body, audience: r.audience as unknown as Audience, status: r.status, publishAt: r.publishAt?.toISOString() ?? null, requiresAck: r.requiresAck })),
      nextCursor: null,
    };
  }

  @RequirePermission('announcements.manage')
  @Post()
  async create(@Body(new Valid(announcementSchema)) b: In<typeof announcementSchema>, @CurrentActor() actor: Actor) {
    return this.db.announcement.create({
      data: { title: b.title, body: b.body, audience: b.audience as Prisma.InputJsonObject, requiresAck: b.requiresAck ?? false, createdBy: actor.userId },
      select: { id: true },
    });
  }

  @RequirePermission('announcements.manage')
  @Put(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(announcementSchema)) b: In<typeof announcementSchema>, @CurrentActor() actor: Actor) {
    const r = await this.db.announcement.updateMany({
      where: { id, status: 'DRAFT' },
      data: { title: b.title, body: b.body, audience: b.audience as Prisma.InputJsonObject, ...(b.requiresAck === undefined ? {} : { requiresAck: b.requiresAck }), updatedBy: actor.userId },
    });
    if (r.count === 0) await this.refuse(id, 'edited');
    return { id };
  }

  @RequirePermission('announcements.manage')
  @Post('audience-preview')
  @HttpCode(200)
  async preview(@Body(new Valid(audiencePreviewSchema)) b: In<typeof audiencePreviewSchema>) {
    return { recipients: (await resolveAudience(this.db, b.audience)).length };
  }

  @RequirePermission('announcements.manage')
  @Post(':id/publish')
  @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.move(id, ['DRAFT', 'SCHEDULED'], 'PUBLISHED', 'announcement.published', actor);
  }

  @RequirePermission('announcements.manage')
  @Post(':id/schedule')
  @HttpCode(200)
  async schedule(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(scheduleAnnouncementSchema)) b: In<typeof scheduleAnnouncementSchema>, @CurrentActor() actor: Actor) {
    const at = new Date(b.publishAt);
    if (at.getTime() <= this.clock.now().getTime()) throw errors.rule('PAST_TIME', 'Choose a time that has not passed yet.');
    return this.db.$transaction(async (tx) => {
      const r = await tx.announcement.updateMany({ where: { id, status: { in: ['DRAFT', 'SCHEDULED'] } }, data: { status: 'SCHEDULED', publishAt: at, updatedBy: actor.userId } });
      if (r.count === 0) await this.refuse(id, 'scheduled');
      await audit(tx, actor, { action: 'announcement.scheduled', entityType: 'announcement', entityId: id, after: { publishAt: b.publishAt } });
      return { id, status: 'SCHEDULED' as const };
    });
  }

  @RequirePermission('announcements.manage')
  @Post(':id/unschedule')
  @HttpCode(200)
  unschedule(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.announcement.updateMany({ where: { id, status: 'SCHEDULED' }, data: { status: 'DRAFT', publishAt: null, updatedBy: actor.userId } });
      if (r.count === 0) await this.refuse(id, 'taken back to a draft');
      await audit(tx, actor, { action: 'announcement.unscheduled', entityType: 'announcement', entityId: id });
      return { id, status: 'DRAFT' as const };
    });
  }

  /** Who the announcement went to, who has said they read it, and who has not. */
  @RequirePermission('announcements.manage')
  @Get(':id/acknowledgements')
  async acknowledgements(@Param('id', ParseUUIDPipe) id: string): Promise<AckSummary> {
    const a = await this.db.announcement.findFirst({ where: { id, status: 'PUBLISHED' } });
    if (!a) throw errors.notFound();
    const recipients = await resolveAudience(this.db, a.audience as unknown as Audience);
    const done = new Set((await this.db.announcementAck.findMany({ where: { announcementId: id }, select: { personId: true } })).map((x) => x.personId));
    const waiting = recipients.filter((p) => !done.has(p));
    const people = await this.db.person.findMany({ where: { id: { in: waiting } }, select: { id: true, firstName: true, lastName: true, email: true } });
    return {
      recipients: recipients.length,
      acknowledged: recipients.length - waiting.length,
      pending: people.map((p) => ({ personId: p.id, name: [p.firstName, p.lastName].filter(Boolean).join(' ') + (p.email ? ` (${p.email})` : '') })),
    };
  }

  @RequirePermission('announcements.manage')
  @Post(':id/retract')
  @HttpCode(200)
  retract(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.move(id, 'PUBLISHED', 'RETRACTED', 'announcement.retracted', actor);
  }

  private async move(id: string, from: AnnouncementStatus | AnnouncementStatus[], to: AnnouncementStatus, event: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.announcement.updateMany({
        where: { id, status: { in: Array.isArray(from) ? from : [from] } },
        data: { status: to, updatedBy: actor.userId, ...(to === 'PUBLISHED' ? { publishAt: new Date() } : {}) },
      });
      if (r.count === 0) await this.refuse(id, to.toLowerCase());
      await emit(tx, { type: event, aggregateType: 'announcement', aggregateId: id, payload: {} });
      await audit(tx, actor, { action: event, entityType: 'announcement', entityId: id });
      return { id, status: to };
    });
  }

  private async refuse(id: string, what: string): Promise<never> {
    const a = await this.db.announcement.findUnique({ where: { id }, select: { status: true } });
    if (!a) throw errors.notFound();
    throw errors.rule('INVALID_TRANSITION', `An announcement that is ${a.status} cannot be ${what}.`);
  }
}

/** What the caller has been sent, and the button for those that ask to be acknowledged. */
@Controller('me/announcements')
export class MyAnnouncementsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async addressedTo(personId: string, id?: string) {
    const rows = await this.db.announcement.findMany({ where: { status: 'PUBLISHED', ...(id ? { id } : {}) }, orderBy: { publishAt: 'desc' }, take: id ? 1 : 30 });
    const mine = [];
    for (const a of rows) if ((await resolveAudience(this.db, a.audience as unknown as Audience)).includes(personId)) mine.push(a);
    return mine;
  }

  @Authenticated()
  @Get()
  async mine(@Auth() ctx: AuthContext) {
    const rows = await this.addressedTo(ctx.personId);
    const done = new Set((await this.db.announcementAck.findMany({ where: { personId: ctx.personId, announcementId: { in: rows.map((r) => r.id) } }, select: { announcementId: true } })).map((x) => x.announcementId));
    return {
      items: rows.map((a): MyAnnouncement => ({ id: a.id, title: a.title, body: a.body, publishedAt: a.publishAt?.toISOString() ?? null, requiresAck: a.requiresAck, acknowledged: done.has(a.id) })),
      nextCursor: null,
    };
  }

  @Authenticated()
  @Post(':id/acknowledge')
  @HttpCode(200)
  async acknowledge(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    if ((await this.addressedTo(ctx.personId, id)).length === 0) throw errors.notFound();
    await this.db.announcementAck.createMany({ data: [{ announcementId: id, personId: ctx.personId, createdBy: ctx.userId }], skipDuplicates: true });
    return { id, acknowledged: true };
  }
}

@Module({ imports: [FilesModule], controllers: [AnnouncementsController, MyAnnouncementsController], providers: [ScheduledAnnouncements], exports: [ScheduledAnnouncements] })
export class AnnouncementsModule {}
