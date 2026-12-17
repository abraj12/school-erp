import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, type OnModuleInit } from '@nestjs/common';
import { addStudentDocumentSchema, documentDecisionSchema, type StudentDocumentView } from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { FilesService } from '../files/application/files.service.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
type Kind = StudentDocumentView['kind'];

const NAMES: Record<Kind, string> = {
  BIRTH_CERTIFICATE: 'Birth certificate',
  TRANSFER_CERTIFICATE: 'Transfer certificate',
  MARKSHEET: 'Previous marksheet',
  ADDRESS_PROOF: 'Address proof',
  MEDICAL: 'Medical record',
  OTHER: 'Other',
};
/** Kept apart from the admission checklist's document types, which the office names itself. */
const PREFIX = 'STUDENT_FILE_';
const OWNER = 'person_document';

@Injectable()
export class StudentDocuments implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    this.files.registerOwner(OWNER, (_id, auth) => Promise.resolve(auth.permissions.has('student_documents.read')));
  }

  private async personOf(studentId: string) {
    const s = await this.db.student.findUnique({ where: { id: studentId }, select: { personId: true } });
    if (!s) throw errors.notFound();
    return s.personId;
  }

  async list(studentId: string): Promise<{ items: StudentDocumentView[]; nextCursor: null }> {
    const rows = await this.db.personDocument.findMany({
      where: { personId: await this.personOf(studentId), documentType: { key: { startsWith: PREFIX } } },
      orderBy: { id: 'asc' },
      include: { file: true, documentType: true },
    });
    return {
      items: rows.map((d) => ({
        id: d.id,
        kind: d.documentType.key.slice(PREFIX.length) as Kind,
        status: d.verification,
        file: { id: d.file.id, name: d.file.originalName, scan: d.file.scanStatus },
      })),
      nextCursor: null,
    };
  }

  async add(studentId: string, input: In<typeof addStudentDocumentSchema>, actor: Actor) {
    const personId = await this.personOf(studentId);
    const key = PREFIX + input.kind;
    await this.db.documentType.createMany({
      data: [{ key, name: NAMES[input.kind], appliesTo: 'STUDENT', classification: 'CONFIDENTIAL' }],
      skipDuplicates: true,
    });
    return this.db.$transaction(async (tx) => {
      const type = await tx.documentType.findUniqueOrThrow({ where: { key } });
      const doc = await tx.personDocument.create({
        data: { personId, documentTypeId: type.id, fileId: input.fileId, createdBy: actor.userId },
        select: { id: true },
      }).catch((e: unknown) => {
        // A file id that does not exist at all fails the foreign key before attach() can refuse it.
        if ((e as { code?: string }).code === 'P2003') throw errors.rule('FILE_NOT_USABLE', 'This file cannot be attached. Upload it again.');
        throw e;
      });
      await this.files.attach(tx, input.fileId, { type: OWNER, id: doc.id, classification: 'CONFIDENTIAL' }, actor);
      await audit(tx, actor, { action: 'student_document.added', entityType: 'student', entityId: studentId, after: { documentId: doc.id, kind: input.kind } });
      return doc;
    });
  }

  async decide(studentId: string, id: string, verified: boolean, actor: Actor) {
    const personId = await this.personOf(studentId);
    return this.db.$transaction(async (tx) => {
      const doc = await tx.personDocument.findFirst({ where: { id, personId }, include: { file: { select: { scanStatus: true } } } });
      if (!doc) throw errors.notFound();
      if (verified && doc.file.scanStatus !== 'CLEAN') throw errors.rule('FILE_NOT_READY', 'This file has not passed its virus check, so it cannot be verified.');
      const status = verified ? ('VERIFIED' as const) : ('REJECTED' as const);
      await tx.personDocument.update({ where: { id }, data: { verification: status, verifiedBy: actor.userId, updatedBy: actor.userId } });
      await audit(tx, actor, { action: `student_document.${status.toLowerCase()}`, entityType: 'student', entityId: studentId, after: { documentId: id } });
      return { id, status };
    });
  }
}

@Controller('students/:studentId/documents')
export class StudentDocumentsController {
  constructor(private readonly documents: StudentDocuments) {}

  @RequirePermission('student_documents.read')
  @Get()
  list(@Param('studentId', ParseUUIDPipe) studentId: string) {
    return this.documents.list(studentId);
  }

  @RequirePermission('student_documents.manage')
  @Post()
  add(@Param('studentId', ParseUUIDPipe) studentId: string, @Body(new Valid(addStudentDocumentSchema)) b: In<typeof addStudentDocumentSchema>, @CurrentActor() actor: Actor) {
    return this.documents.add(studentId, b, actor);
  }

  @RequirePermission('student_documents.manage')
  @Post(':id/decision')
  @HttpCode(200)
  decide(@Param('studentId', ParseUUIDPipe) studentId: string, @Param('id', ParseUUIDPipe) id: string, @Body(new Valid(documentDecisionSchema)) b: In<typeof documentDecisionSchema>, @CurrentActor() actor: Actor) {
    return this.documents.decide(studentId, id, b.verified, actor);
  }
}
