import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';
import { idCardPrintQuerySchema, idCardStatusSchema, issueIdCardsSchema, type IdCardView } from '@erp/contracts';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { IdCardKind } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { FilesService } from '../files/application/files.service.js';
import { STUDENT_PHOTO } from '../students/student-photos.js';
import { STAFF_PHOTO } from './staff-photos.js';
import { istDate } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { fullName, isoDay, list, nextNumber } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;

@Injectable()
export class IdCards {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly files: FilesService,
  ) {}

  /** The photo to print for each person: the newest one that has passed its virus check. */
  private async photosOf(kind: IdCardKind, personIds: string[]): Promise<Map<string, string>> {
    const students = kind === 'STUDENT'
      ? await this.db.student.findMany({ where: { personId: { in: personIds } }, select: { id: true, personId: true } })
      : await this.db.employee.findMany({ where: { personId: { in: personIds } }, select: { id: true, personId: true } });
    const files = await this.db.file.findMany({
      where: { ownerType: kind === 'STUDENT' ? STUDENT_PHOTO : STAFF_PHOTO, ownerId: { in: students.map((s) => s.id) }, scanStatus: 'CLEAN' },
      orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, ownerId: true },
    });
    const person = new Map(students.map((s) => [s.id, s.personId]));
    // Oldest first, so the newest photo of each student is the one left in the map.
    return new Map(files.map((f) => [person.get(f.ownerId!)!, f.id]));
  }

  async all(): Promise<IdCardView[]> {
    const rows = await this.db.idCard.findMany({ orderBy: { id: 'desc' }, take: 1000, include: { person: true } });
    return rows.map((c) => ({ id: c.id, cardNo: c.cardNo, kind: c.kind, name: fullName(c.person), validUntil: isoDay(c.validUntil), status: c.status }));
  }

  async issue(input: In<typeof issueIdCardsSchema>, actor: Actor) {
    return this.db.$transaction(
      async (tx) => {
        // One issuing run at a time, so two clicks do not give everybody two cards.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('id_cards.issue'))`;
        const none = { idCardPerson: { none: { kind: input.kind, status: 'ACTIVE' as const } } };
        let people: { personId: string }[];
        if (input.kind === 'STUDENT') {
          if (!(await tx.section.count({ where: { id: input.sectionId! } }))) throw errors.notFound();
          people = await tx.student.findMany({ where: { status: 'ACTIVE', enrollments: { some: { sectionId: input.sectionId!, status: 'ACTIVE' } }, person: none }, select: { personId: true } });
        } else {
          people = await tx.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_NOTICE'] }, person: none }, select: { personId: true } });
        }
        const today = istDate(this.clock.now());
        for (const p of people) {
          await tx.idCard.create({ data: { personId: p.personId, kind: input.kind, cardNo: await nextNumber(tx, input.kind === 'STUDENT' ? 'SID' : 'EID', today), validUntil: new Date(input.validUntil), createdBy: actor.userId } });
        }
        if (people.length) await audit(tx, actor, { action: 'id_cards.issued', entityType: 'id_card', entityId: actor.userId!, after: { kind: input.kind, count: people.length } });
        return { issued: people.length };
      },
      { timeout: 120_000 },
    );
  }

  async setStatus(id: string, to: 'LOST' | 'REVOKED', actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.idCard.updateMany({ where: { id, status: { not: 'REVOKED' } }, data: { status: to, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: `id_card.${to.toLowerCase()}`, entityType: 'id_card', entityId: id });
      return { id, status: to };
    });
  }

  async print(kind: IdCardKind, actor: Actor): Promise<StreamableFile> {
    const cards = await this.db.idCard.findMany({ where: { kind, status: 'ACTIVE' }, orderBy: { cardNo: 'asc' }, take: 500, include: { person: true } });
    if (cards.length === 0) throw errors.rule('NO_CARDS', 'There are no current cards to print. Issue them first.');
    const school = (await this.db.schoolProfile.findFirst({ select: { name: true } }))?.name ?? 'School';
    const photos = await this.photosOf(kind, cards.map((c) => c.personId));
    const doc = new PDFDocument({ size: 'A4', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (x: Buffer) => chunks.push(x));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    // Eight cards to a sheet, two across, each the size of a bank card.
    const [w, h, gap] = [243, 153, 24];
    for (const [i, c] of cards.entries()) {
      const slot = i % 8;
      if (i > 0 && slot === 0) doc.addPage();
      const [x, y] = [36 + (slot % 2) * (w + gap), 48 + Math.floor(slot / 2) * (h + gap)];
      doc.roundedRect(x, y, w, h, 8).stroke();
      doc.font('Helvetica-Bold').fontSize(10).text(school, x + 12, y + 14, { width: w - 24 });
      const qr = await QRCode.toBuffer(c.cardNo, { margin: 1, width: 160 });
      const photo = photos.get(c.personId);
      if (photo) {
        // Photo on the left; the text moves beside it and the code shrinks into the corner.
        doc.image(await this.files.jpeg(photo, 256, 320, actor), x + 12, y + 38, { width: 64, height: 80 });
        doc.fontSize(11).text(fullName(c.person), x + 84, y + 38, { width: w - 96, height: 28, ellipsis: true });
        doc.font('Helvetica').fontSize(8).text(kind === 'STUDENT' ? 'Student' : 'Staff', x + 84, y + 70).text(c.cardNo, x + 84, y + 82).text(`Valid until ${isoDay(c.validUntil)}`, x + 84, y + 94);
        doc.image(qr, x + w - 50, y + h - 46, { width: 40 });
      } else {
        doc.fontSize(12).text(fullName(c.person), x + 12, y + 50, { width: w - 100 });
        doc.font('Helvetica').fontSize(8).text(kind === 'STUDENT' ? 'Student' : 'Staff', x + 12, y + 86).text(c.cardNo, x + 12, y + 100).text(`Valid until ${isoDay(c.validUntil)}`, x + 12, y + 114);
        doc.image(qr, x + w - 86, y + 56, { width: 74 });
      }
    }
    doc.end();
    return new StreamableFile(await done, { type: 'application/pdf', disposition: 'attachment; filename="id-cards.pdf"' });
  }
}

@Controller('id-cards')
export class IdCardsController {
  constructor(private readonly cards: IdCards) {}

  @RequirePermission('id_cards.manage')
  @Get()
  async all() {
    return list(await this.cards.all());
  }

  @RequirePermission('id_cards.manage')
  @Post('issue')
  @HttpCode(200)
  issue(@Body(new Valid(issueIdCardsSchema)) b: In<typeof issueIdCardsSchema>, @CurrentActor() actor: Actor) {
    return this.cards.issue(b, actor);
  }

  @RequirePermission('id_cards.manage')
  @Get('print.pdf')
  print(@Query(new Valid(idCardPrintQuerySchema)) q: In<typeof idCardPrintQuerySchema>, @CurrentActor() actor: Actor) {
    return this.cards.print(q.kind, actor);
  }

  @RequirePermission('id_cards.manage')
  @Post(':id/status')
  @HttpCode(200)
  status(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(idCardStatusSchema)) b: In<typeof idCardStatusSchema>, @CurrentActor() actor: Actor) {
    return this.cards.setStatus(id, b.to, actor);
  }
}
