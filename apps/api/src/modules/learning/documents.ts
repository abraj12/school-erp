import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, type OnModuleInit } from '@nestjs/common';
import { createDocumentSchema, reviseDocumentSchema, type SchoolDocumentListItem, type SchoolDocumentView } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Approvals } from '../finance/approvals.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });

@Injectable()
export class SchoolDocuments implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
  ) {}

  onModuleInit() {
    this.approvals.register('SCHOOL_DOCUMENT', {
      approve: async (tx, c) => {
        const latest = await tx.schoolDocumentVersion.findFirstOrThrow({ where: { schoolDocumentId: c.entityId }, orderBy: { version: 'desc' } });
        await tx.schoolDocumentVersion.update({ where: { id: latest.id }, data: { approvedBy: c.actor.userId, approvedAt: this.clock.now() } });
        await tx.schoolDocument.update({ where: { id: c.entityId }, data: { status: 'APPROVED', currentVersionId: latest.id, updatedBy: c.actor.userId } });
      },
      reject: async (tx, c) => void (await tx.schoolDocument.update({ where: { id: c.entityId }, data: { status: 'DRAFT', updatedBy: c.actor.userId } })),
    });
  }

  async all(auth: AuthContext): Promise<SchoolDocumentListItem[]> {
    const rows = await this.db.schoolDocument.findMany({
      // Readers see only what has been approved at least once.
      where: auth.permissions.has('school_documents.manage') ? {} : { currentVersionId: { not: null }, status: { not: 'ARCHIVED' } },
      orderBy: { id: 'desc' },
      take: 300,
    });
    return rows.map((d) => ({ id: d.id, docNumber: d.docNumber, title: d.title, category: d.category, status: d.status }));
  }

  async get(id: string, auth: AuthContext): Promise<SchoolDocumentView> {
    const d = await this.db.schoolDocument.findUnique({ where: { id }, include: { currentVersion: true, versions: { orderBy: { version: 'desc' }, take: 1 } } });
    if (!d) throw errors.notFound();
    const v = auth.permissions.has('school_documents.manage') ? d.versions[0] : d.currentVersion;
    if (!v || (!auth.permissions.has('school_documents.manage') && d.status === 'ARCHIVED')) throw errors.notFound();
    return { id, docNumber: d.docNumber, title: d.title, category: d.category, status: d.status, version: v.version, body: v.body };
  }

  async create(input: In<typeof createDocumentSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const year = istDate(this.clock.now()).slice(0, 4);
      const [seq] = await tx.$queryRaw<{ value: bigint }[]>`
        INSERT INTO number_sequences (key, prefix_pattern, reset_policy, period_key, next_value)
        VALUES (${`document:${input.category}:${year}`}, ${`${input.category}/${year}/{000}`}, 'NEVER', '', 2)
        ON CONFLICT (key) DO UPDATE SET next_value = number_sequences.next_value + 1, updated_at = now()
        RETURNING next_value - 1 AS value`;
      const d = await tx.schoolDocument.create({
        data: {
          docNumber: `${input.category}/${year}/${seq!.value.toString().padStart(3, '0')}`, title: input.title, category: input.category, createdBy: actor.userId,
          versions: { create: { version: 1, body: input.body, changeNote: 'First version', createdBy: actor.userId } },
        },
        select: { id: true },
      });
      await audit(tx, actor, { action: 'school_document.created', entityType: 'school_document', entityId: d.id });
      return d;
    });
  }

  async revise(id: string, input: In<typeof reviseDocumentSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM school_documents WHERE id = ${id}::uuid FOR UPDATE`;
      const d = await tx.schoolDocument.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
      if (!d) throw errors.notFound();
      if (d.status === 'IN_REVIEW' || d.status === 'ARCHIVED') throw errors.rule('INVALID_TRANSITION', d.status === 'IN_REVIEW' ? 'This document is with the Principal for review and cannot be changed until they decide.' : 'This document has been archived.');
      const version = (d.versions[0]?.version ?? 0) + 1;
      await tx.schoolDocumentVersion.create({ data: { schoolDocumentId: id, version, body: input.body, changeNote: input.changeNote, createdBy: actor.userId } });
      await tx.schoolDocument.update({ where: { id }, data: { status: 'DRAFT', updatedBy: actor.userId } });
      return { id, version };
    });
  }

  async submit(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.schoolDocument.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'IN_REVIEW', updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.schoolDocument.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only a draft document can be sent for review.');
      }
      const d = await tx.schoolDocument.findUniqueOrThrow({ where: { id } });
      await this.approvals.submit(tx, { process: 'SCHOOL_DOCUMENT', entityType: 'school_document', entityId: id, summary: `${d.docNumber} ${d.title}`, actor });
      return { id, status: 'IN_REVIEW' as const };
    });
  }
}

@Controller('school-documents')
export class SchoolDocumentsController {
  constructor(private readonly documents: SchoolDocuments) {}

  @RequirePermission('school_documents.read')
  @Get()
  async all(@Auth() ctx: AuthContext) {
    return list(await this.documents.all(ctx));
  }

  @RequirePermission('school_documents.read')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.documents.get(id, ctx);
  }

  @RequirePermission('school_documents.manage')
  @Post()
  create(@Body(new Valid(createDocumentSchema)) b: In<typeof createDocumentSchema>, @CurrentActor() actor: Actor) {
    return this.documents.create(b, actor);
  }

  @RequirePermission('school_documents.manage')
  @Post(':id/versions')
  revise(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(reviseDocumentSchema)) b: In<typeof reviseDocumentSchema>, @CurrentActor() actor: Actor) {
    return this.documents.revise(id, b, actor);
  }

  @RequirePermission('school_documents.manage')
  @Post(':id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.documents.submit(id, actor);
  }
}
