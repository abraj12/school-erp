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

export const STAFF_PHOTO = 'staff_photo';
const newest = [{ linkedAt: 'desc' as const }, { id: 'desc' as const }];

/** The photo of a member of staff, shown on their ID card. Same rules as a student's: a new one waits for its virus check. */
@Injectable()
export class StaffPhotos implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    this.files.registerOwner(STAFF_PHOTO, (_id, auth) => Promise.resolve(auth.permissions.has('employees.read')));
  }

  private async assertEmployee(id: string) {
    if (!(await this.db.employee.count({ where: { id } }))) throw errors.notFound();
  }

  async state(employeeId: string): Promise<StudentPhotoView> {
    await this.assertEmployee(employeeId);
    const where = { ownerType: STAFF_PHOTO, ownerId: employeeId };
    const [shown, latest] = await Promise.all([
      this.db.file.findFirst({ where: { ...where, scanStatus: 'CLEAN' }, orderBy: newest, select: { id: true } }),
      this.db.file.findFirst({ where, orderBy: newest, select: { scanStatus: true } }),
    ]);
    const status = latest?.scanStatus;
    return { fileId: shown?.id ?? null, pending: status && status !== 'CLEAN' ? status : null };
  }

  async set(employeeId: string, fileId: string, actor: Actor) {
    await this.assertEmployee(employeeId);
    return this.db.$transaction(async (tx) => {
      await this.files.attach(tx, fileId, { type: STAFF_PHOTO, id: employeeId, classification: 'CONFIDENTIAL' }, actor);
      const file = await tx.file.findUniqueOrThrow({ where: { id: fileId }, select: { mimeType: true } });
      if (!file.mimeType.startsWith('image/')) throw errors.rule('NOT_A_PHOTO', 'Choose a JPEG, PNG or WebP photo.');
      await audit(tx, actor, { action: 'staff_photo.set', entityType: 'employee', entityId: employeeId, after: { fileId } });
      return { fileId };
    });
  }

  async image(employeeId: string, actor: Actor): Promise<StreamableFile> {
    const { fileId } = await this.state(employeeId);
    if (!fileId) throw errors.notFound();
    return new StreamableFile(await this.files.jpeg(fileId, 320, 400, actor), { type: 'image/jpeg' });
  }

  async remove(employeeId: string, actor: Actor) {
    await this.assertEmployee(employeeId);
    await this.files.discard({ type: STAFF_PHOTO, id: employeeId }, (tx) => audit(tx, actor, { action: 'staff_photo.removed', entityType: 'employee', entityId: employeeId }));
    return { removed: true };
  }
}

@Controller('employees/:employeeId/photo')
export class StaffPhotosController {
  constructor(private readonly photos: StaffPhotos) {}

  @RequirePermission('employees.read')
  @Get()
  state(@Param('employeeId', ParseUUIDPipe) id: string) {
    return this.photos.state(id);
  }

  @RequirePermission('employees.read')
  @Get('image')
  @Header('Cache-Control', 'private, no-store')
  image(@Param('employeeId', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.photos.image(id, actor);
  }

  @RequirePermission('employees.manage')
  @Put()
  set(@Param('employeeId', ParseUUIDPipe) id: string, @Body(new Valid(setPhotoSchema)) b: z.output<typeof setPhotoSchema>, @CurrentActor() actor: Actor) {
    return this.photos.set(id, b.fileId, actor);
  }

  @RequirePermission('employees.manage')
  @Delete()
  remove(@Param('employeeId', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.photos.remove(id, actor);
  }
}
