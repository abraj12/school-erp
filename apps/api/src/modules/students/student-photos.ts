import { Body, Controller, Delete, Get, Header, Inject, Injectable, Param, ParseUUIDPipe, Put, StreamableFile, type OnModuleInit } from '@nestjs/common';
import { setPhotoSchema, type StudentPhotoView } from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { FilesService } from '../files/application/files.service.js';
import { RequirePermission } from '../iam/http/decorators.js';

export const STUDENT_PHOTO = 'student_photo';
const newest = [{ linkedAt: 'desc' as const }, { id: 'desc' as const }];

@Injectable()
export class StudentPhotos implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    this.files.registerOwner(STUDENT_PHOTO, (_id, auth) => Promise.resolve(auth.permissions.has('students.read')));
  }

  private async assertStudent(id: string) {
    if (!(await this.db.student.count({ where: { id } }))) throw errors.notFound();
  }

  async state(studentId: string): Promise<StudentPhotoView> {
    await this.assertStudent(studentId);
    const where = { ownerType: STUDENT_PHOTO, ownerId: studentId };
    const [shown, latest] = await Promise.all([
      this.db.file.findFirst({ where: { ...where, scanStatus: 'CLEAN' }, orderBy: newest, select: { id: true } }),
      this.db.file.findFirst({ where, orderBy: newest, select: { scanStatus: true } }),
    ]);
    const status = latest?.scanStatus;
    return { fileId: shown?.id ?? null, pending: status && status !== 'CLEAN' ? status : null };
  }

  async set(studentId: string, fileId: string, actor: Actor) {
    await this.assertStudent(studentId);
    return this.db.$transaction(async (tx) => {
      await this.files.attach(tx, fileId, { type: STUDENT_PHOTO, id: studentId, classification: 'CONFIDENTIAL' }, actor);
      const file = await tx.file.findUniqueOrThrow({ where: { id: fileId }, select: { mimeType: true } });
      if (!file.mimeType.startsWith('image/')) throw errors.rule('NOT_A_PHOTO', 'Choose a JPEG, PNG or WebP photo.');
      await audit(tx, actor, { action: 'student_photo.set', entityType: 'student', entityId: studentId, after: { fileId } });
      return { fileId };
    });
  }

  async image(studentId: string, actor: Actor): Promise<StreamableFile> {
    const { fileId } = await this.state(studentId);
    if (!fileId) throw errors.notFound();
    return new StreamableFile(await this.files.jpeg(fileId, 320, 400, actor), { type: 'image/jpeg' });
  }

  async remove(studentId: string, actor: Actor) {
    await this.assertStudent(studentId);
    await this.files.discard({ type: STUDENT_PHOTO, id: studentId }, (tx) =>
      audit(tx, actor, { action: 'student_photo.removed', entityType: 'student', entityId: studentId }),
    );
    return { removed: true };
  }
}

@Controller('students/:studentId/photo')
export class StudentPhotosController {
  constructor(private readonly photos: StudentPhotos) {}

  @RequirePermission('students.read')
  @Get()
  state(@Param('studentId', ParseUUIDPipe) studentId: string) {
    return this.photos.state(studentId);
  }

  @RequirePermission('students.read')
  @Get('image')
  @Header('Cache-Control', 'private, no-store')
  image(@Param('studentId', ParseUUIDPipe) studentId: string, @CurrentActor() actor: Actor) {
    return this.photos.image(studentId, actor);
  }

  @RequirePermission('students.update')
  @Put()
  set(@Param('studentId', ParseUUIDPipe) studentId: string, @Body(new Valid(setPhotoSchema)) b: z.output<typeof setPhotoSchema>, @CurrentActor() actor: Actor) {
    return this.photos.set(studentId, b.fileId, actor);
  }

  @RequirePermission('students.update')
  @Delete()
  remove(@Param('studentId', ParseUUIDPipe) studentId: string, @CurrentActor() actor: Actor) {
    return this.photos.remove(studentId, actor);
  }
}
