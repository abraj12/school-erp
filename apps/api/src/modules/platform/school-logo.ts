import { Body, Controller, Delete, Get, Header, Inject, Injectable, Put, StreamableFile, type OnModuleInit } from '@nestjs/common';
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

const SCHOOL_LOGO = 'school_logo';
const PROFILE_ID = '00000000-0000-7000-8000-000000000001';
const newest = [{ linkedAt: 'desc' as const }, { id: 'desc' as const }];

/** The school's logo. A new one waits for its virus check and the old one stays until then. */
@Injectable()
export class SchoolLogo implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    this.files.registerOwner(SCHOOL_LOGO, (_id, auth) => Promise.resolve(auth.permissions.has('school.read')));
  }

  async state(): Promise<StudentPhotoView> {
    const where = { ownerType: SCHOOL_LOGO, ownerId: PROFILE_ID };
    const [shown, latest] = await Promise.all([
      this.db.file.findFirst({ where: { ...where, scanStatus: 'CLEAN' }, orderBy: newest, select: { id: true } }),
      this.db.file.findFirst({ where, orderBy: newest, select: { scanStatus: true } }),
    ]);
    const status = latest?.scanStatus;
    return { fileId: shown?.id ?? null, pending: status && status !== 'CLEAN' ? status : null };
  }

  async set(fileId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.schoolProfile.count({ where: { id: PROFILE_ID } }))) throw errors.rule('PROFILE_FIRST', 'Fill in the school profile before adding the logo.');
      await this.files.attach(tx, fileId, { type: SCHOOL_LOGO, id: PROFILE_ID, classification: 'CONFIDENTIAL' }, actor);
      const file = await tx.file.findUniqueOrThrow({ where: { id: fileId }, select: { mimeType: true } });
      if (!file.mimeType.startsWith('image/')) throw errors.rule('NOT_A_PHOTO', 'Choose a JPEG, PNG or WebP picture.');
      await audit(tx, actor, { action: 'school_logo.set', entityType: 'school_profile', entityId: PROFILE_ID, after: { fileId } });
      return { fileId };
    });
  }

  async image(actor: Actor): Promise<StreamableFile> {
    const { fileId } = await this.state();
    if (!fileId) throw errors.notFound();
    return new StreamableFile(await this.files.jpeg(fileId, 400, 400, actor, 'contain'), { type: 'image/jpeg' });
  }

  async remove(actor: Actor) {
    await this.files.discard({ type: SCHOOL_LOGO, id: PROFILE_ID }, (tx) => audit(tx, actor, { action: 'school_logo.removed', entityType: 'school_profile', entityId: PROFILE_ID }));
    return { removed: true };
  }
}

@Controller('school-profile/logo')
export class SchoolLogoController {
  constructor(private readonly logo: SchoolLogo) {}

  @RequirePermission('school.read')
  @Get()
  state() {
    return this.logo.state();
  }

  @RequirePermission('school.read')
  @Get('image')
  @Header('Cache-Control', 'private, no-store')
  image(@CurrentActor() actor: Actor) {
    return this.logo.image(actor);
  }

  @RequirePermission('school.manage')
  @Put()
  set(@Body(new Valid(setPhotoSchema)) b: z.output<typeof setPhotoSchema>, @CurrentActor() actor: Actor) {
    return this.logo.set(b.fileId, actor);
  }

  @RequirePermission('school.manage')
  @Delete()
  remove(@CurrentActor() actor: Actor) {
    return this.logo.remove(actor);
  }
}
