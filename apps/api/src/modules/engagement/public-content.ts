import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, Req, StreamableFile } from '@nestjs/common';
import {
  albumSchema, alumniSchema, photoSchema, publishAlbumSchema, publishedSchema, websitePageSchema, whatsappSchema,
  type AlbumView, type AlumniView, type PublicPage, type WebsitePageView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AppRequest, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { Authenticated, Public, RequirePermission } from '../iam/http/decorators.js';
import { RateLimiter } from '../iam/infra/rate-limiter.js';
import { fullName, isUniqueViolation, list } from '../operations/shared.js';

type In<S extends z.ZodType> = z.output<S>;

/**
 * Removes every APPn and comment segment from a JPEG, which is where EXIF (including GPS position),
 * XMP and IPTC live. Image data is untouched. Throws if the bytes are not a JPEG.
 */
export function stripJpegMetadata(input: Buffer): Buffer {
  const bad = () => errors.rule('NOT_A_JPEG', 'This file is not a JPEG photo.');
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) throw bad();
  const out: Buffer[] = [input.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= input.length) {
    if (input[i] !== 0xff) throw bad();
    const marker = input[i + 1]!;
    if (marker === 0xda) {
      out.push(input.subarray(i));
      return Buffer.concat(out);
    }
    const length = input.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > input.length) throw bad();
    const metadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!metadata) out.push(input.subarray(i, i + 2 + length));
    i += 2 + length;
  }
  throw bad();
}

@Injectable()
export class PublicContent {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- website

  async pages(): Promise<WebsitePageView[]> {
    const rows = await this.db.websitePage.findMany({ orderBy: { slug: 'asc' } });
    return rows.map((p) => ({ id: p.id, slug: p.slug, title: p.title, body: p.body, published: p.published }));
  }

  async createPage(input: In<typeof websitePageSchema>, actor: Actor) {
    try {
      return await this.db.websitePage.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('PAGE_EXISTS', 'There is already a page at that address.');
      throw e;
    }
  }

  async updatePage(id: string, input: In<typeof websitePageSchema>, actor: Actor) {
    const r = await this.db.websitePage.updateMany({ where: { id }, data: { ...input, updatedBy: actor.userId } });
    if (r.count === 0) throw errors.notFound();
    return { id };
  }

  async publishPage(id: string, published: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.websitePage.updateMany({ where: { id }, data: { published, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: published ? 'website_page.published' : 'website_page.unpublished', entityType: 'website_page', entityId: id });
      return { id, published };
    });
  }

  async publicPage(slug: string): Promise<PublicPage> {
    const p = await this.db.websitePage.findFirst({ where: { slug, published: true }, select: { slug: true, title: true, body: true } });
    if (!p) throw errors.notFound();
    return p;
  }

  // ---- gallery

  async albums(publishedOnly: boolean): Promise<AlbumView[]> {
    const rows = await this.db.album.findMany({ where: publishedOnly ? { publishedAt: { not: null } } : {}, orderBy: { id: 'desc' }, take: 200, include: { galleryPhotoAlbum: { select: { id: true }, orderBy: { id: 'asc' } } } });
    return rows.map((a) => ({ id: a.id, title: a.title, published: a.publishedAt !== null, photos: a.galleryPhotoAlbum.map((p) => p.id) }));
  }

  createAlbum(title: string, actor: Actor) {
    return this.db.album.create({ data: { title, createdBy: actor.userId }, select: { id: true } });
  }

  async addPhoto(albumId: string, base64: string, actor: Actor) {
    if (!(await this.db.album.count({ where: { id: albumId } }))) throw errors.notFound();
    const clean = stripJpegMetadata(Buffer.from(base64, 'base64'));
    return this.db.galleryPhoto.create({ data: { albumId, data: new Uint8Array(clean), createdBy: actor.userId }, select: { id: true } });
  }

  async publishAlbum(id: string, consentConfirmed: boolean, actor: Actor) {
    if (!consentConfirmed) throw errors.rule('CONSENT_REQUIRED', 'Confirm that the families of every child who can be recognised in these photos have agreed to them being shared.');
    return this.db.$transaction(async (tx) => {
      const r = await tx.album.updateMany({ where: { id }, data: { publishedAt: this.clock.now(), consentConfirmedBy: actor.userId, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'album.published', entityType: 'album', entityId: id, after: { consentConfirmed: true } });
      return { id, published: true };
    });
  }

  async photo(id: string, publishedOnly: boolean): Promise<StreamableFile> {
    const p = await this.db.galleryPhoto.findFirst({ where: { id, ...(publishedOnly ? { album: { publishedAt: { not: null } } } : {}) } });
    if (!p) throw errors.notFound();
    return new StreamableFile(Buffer.from(p.data), { type: 'image/jpeg' });
  }

  // ---- alumni

  async alumni(): Promise<AlumniView[]> {
    const rows = await this.db.alumniRecord.findMany({ orderBy: { id: 'desc' }, include: { student: { include: { person: true } } } });
    return rows.map((a) => ({ id: a.id, name: fullName(a.student.person), admissionNo: a.student.admissionNo, consentNote: a.consentNote }));
  }

  async addAlumnus(input: In<typeof alumniSchema>, actor: Actor) {
    const s = await this.db.student.findUnique({ where: { id: input.studentId } });
    if (!s) throw errors.notFound();
    if (s.status !== 'GRADUATED') throw errors.rule('NOT_GRADUATED', 'Only a student who has finished school can be added to the alumni list.');
    try {
      return await this.db.alumniRecord.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('ALREADY_LISTED', 'This person is already on the alumni list.');
      throw e;
    }
  }

  // ---- WhatsApp

  async whatsapp(personId: string) {
    return { optedIn: (await this.db.whatsAppOptIn.count({ where: { personId } })) > 0 };
  }

  async setWhatsapp(optedIn: boolean, auth: AuthContext) {
    if (optedIn) await this.db.whatsAppOptIn.upsert({ where: { personId: auth.personId }, create: { personId: auth.personId, createdBy: auth.userId }, update: {} });
    else await this.db.whatsAppOptIn.deleteMany({ where: { personId: auth.personId } });
    return { optedIn };
  }
}

@Controller()
export class PublicContentController {
  constructor(
    private readonly content: PublicContent,
    private readonly limiter: RateLimiter,
  ) {}

  @RequirePermission('website.manage')
  @Get('website/pages')
  async pages() {
    return list(await this.content.pages());
  }

  @RequirePermission('website.manage')
  @Post('website/pages')
  createPage(@Body(new Valid(websitePageSchema)) b: In<typeof websitePageSchema>, @CurrentActor() actor: Actor) {
    return this.content.createPage(b, actor);
  }

  @RequirePermission('website.manage')
  @Put('website/pages/:id')
  updatePage(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(websitePageSchema)) b: In<typeof websitePageSchema>, @CurrentActor() actor: Actor) {
    return this.content.updatePage(id, b, actor);
  }

  @RequirePermission('website.manage')
  @Post('website/pages/:id/publish')
  @HttpCode(200)
  publishPage(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(publishedSchema)) b: In<typeof publishedSchema>, @CurrentActor() actor: Actor) {
    return this.content.publishPage(id, b.published, actor);
  }

  /** The school's public website. Only published pages, and nothing but their text. */
  @Public()
  @Get('public/site/:slug')
  async publicPage(@Param('slug') slug: string, @Req() req: AppRequest) {
    await this.limiter.hit(`site:${req.ip}`, 300, 10);
    return this.content.publicPage(slug.slice(0, 200));
  }

  @RequirePermission('gallery.manage')
  @Get('albums')
  async albums() {
    return list(await this.content.albums(false));
  }

  @RequirePermission('gallery.manage')
  @Post('albums')
  createAlbum(@Body(new Valid(albumSchema)) b: In<typeof albumSchema>, @CurrentActor() actor: Actor) {
    return this.content.createAlbum(b.title, actor);
  }

  @RequirePermission('gallery.manage')
  @Post('albums/:id/photos')
  addPhoto(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(photoSchema)) b: In<typeof photoSchema>, @CurrentActor() actor: Actor) {
    return this.content.addPhoto(id, b.data, actor);
  }

  @RequirePermission('gallery.manage')
  @Post('albums/:id/publish')
  @HttpCode(200)
  publishAlbum(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(publishAlbumSchema)) b: In<typeof publishAlbumSchema>, @CurrentActor() actor: Actor) {
    return this.content.publishAlbum(id, b.consentConfirmed, actor);
  }

  /** Published albums, for anyone signed in to the school's system. */
  @Authenticated()
  @Get('me/albums')
  async myAlbums() {
    return list(await this.content.albums(true));
  }

  @Authenticated()
  @Get('me/photos/:id')
  myPhoto(@Param('id', ParseUUIDPipe) id: string) {
    return this.content.photo(id, true);
  }

  @RequirePermission('alumni.manage')
  @Get('alumni')
  async alumni() {
    return list(await this.content.alumni());
  }

  @RequirePermission('alumni.manage')
  @Post('alumni')
  addAlumnus(@Body(new Valid(alumniSchema)) b: In<typeof alumniSchema>, @CurrentActor() actor: Actor) {
    return this.content.addAlumnus(b, actor);
  }

  /** A person's own choice about WhatsApp messages from the school. */
  @Authenticated()
  @Get('me/whatsapp')
  whatsapp(@Auth() ctx: AuthContext) {
    return this.content.whatsapp(ctx.personId);
  }

  @Authenticated()
  @Put('me/whatsapp')
  setWhatsapp(@Body(new Valid(whatsappSchema)) b: In<typeof whatsappSchema>, @Auth() ctx: AuthContext) {
    return this.content.setWhatsapp(b.optedIn, ctx);
  }
}
