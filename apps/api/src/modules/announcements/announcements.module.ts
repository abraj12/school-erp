import { Body, Controller, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { announcementSchema, attachFileSchema, audiencePreviewSchema, type AttachedFileView, type Audience, type AnnouncementView } from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { AnnouncementStatus, Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { FilesService } from '../files/application/files.service.js';
import { FilesModule } from '../files/files.module.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { emit } from '../platform/events/outbox.js';
import { resolveAudience } from './audience.js';

type In<S extends z.ZodType> = z.output<S>;
const FILE_OWNER = 'announcement';

@Controller('announcements')
export class AnnouncementsController {
  constructor(
    @Inject(DB) private readonly db: Db,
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
      items: rows.map((r): AnnouncementView => ({ id: r.id, title: r.title, body: r.body, audience: r.audience as unknown as Audience, status: r.status })),
      nextCursor: null,
    };
  }

  @RequirePermission('announcements.manage')
  @Post()
  async create(@Body(new Valid(announcementSchema)) b: In<typeof announcementSchema>, @CurrentActor() actor: Actor) {
    return this.db.announcement.create({
      data: { title: b.title, body: b.body, audience: b.audience as Prisma.InputJsonObject, createdBy: actor.userId },
      select: { id: true },
    });
  }

  @RequirePermission('announcements.manage')
  @Put(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(announcementSchema)) b: In<typeof announcementSchema>, @CurrentActor() actor: Actor) {
    const r = await this.db.announcement.updateMany({
      where: { id, status: 'DRAFT' },
      data: { title: b.title, body: b.body, audience: b.audience as Prisma.InputJsonObject, updatedBy: actor.userId },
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
    return this.move(id, 'DRAFT', 'PUBLISHED', 'announcement.published', actor);
  }

  @RequirePermission('announcements.manage')
  @Post(':id/retract')
  @HttpCode(200)
  retract(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.move(id, 'PUBLISHED', 'RETRACTED', 'announcement.retracted', actor);
  }

  private async move(id: string, from: AnnouncementStatus, to: AnnouncementStatus, event: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.announcement.updateMany({
        where: { id, status: from },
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

@Module({ imports: [FilesModule], controllers: [AnnouncementsController] })
export class AnnouncementsModule {}
