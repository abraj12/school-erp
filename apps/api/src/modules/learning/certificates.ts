import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, StreamableFile, type OnModuleInit } from '@nestjs/common';
import { prepareCertificateSchema, revokeSchema, studentQuery, type CertificateView, type ChildCertificate } from '@erp/contracts';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { FieldCrypto, sha256 } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { CertificateKind } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { Approvals } from '../finance/approvals.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const fullName = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(' ');
const TITLES: Record<CertificateKind, string> = {
  BONAFIDE: 'Bonafide certificate', CHARACTER: 'Character certificate', STUDY: 'Study certificate', TRANSFER: 'Transfer certificate', PARTICIPATION: 'Participation certificate',
};

interface Snapshot {
  student: string;
  admissionNo: string;
  admittedOn: string;
  dateOfBirth: string | null;
  class: string | null;
  year: string | null;
  school: string;
}

function bodyOf(kind: CertificateKind, s: Snapshot, purpose: string): string {
  const who = `${s.student} (admission number ${s.admissionNo}${s.dateOfBirth ? `, born ${s.dateOfBirth}` : ''})`;
  const where = s.class ? ` in Class ${s.class}${s.year ? ` for the academic year ${s.year}` : ''}` : '';
  switch (kind) {
    case 'BONAFIDE':
      return `This is to certify that ${who} is a bonafide student of ${s.school}, studying${where}. This certificate is issued for the following purpose: ${purpose}.`;
    case 'CHARACTER':
      return `This is to certify that ${who} has been a student of ${s.school} since ${s.admittedOn}${where}, and to the best of our knowledge bears a good character.`;
    case 'STUDY':
      return `This is to certify that ${who} has studied at ${s.school} from ${s.admittedOn}${where}.`;
    case 'TRANSFER':
      return `This is to certify that ${who} was admitted to ${s.school} on ${s.admittedOn} and was last studying${where}. There are no fees outstanding against the student. Reason for leaving: ${purpose}.`;
    case 'PARTICIPATION':
      return `This is to certify that ${who} of ${s.school} took part in: ${purpose}.`;
  }
}

@Injectable()
export class Certificates implements OnModuleInit {
  private readonly crypto: FieldCrypto;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    private readonly approvals: Approvals,
  ) {
    this.crypto = new FieldCrypto(config.FIELD_ENCRYPTION_KEY);
  }

  onModuleInit() {
    this.approvals.register('CERTIFICATE', {
      approve: async (tx, c) => void (await tx.certificate.update({ where: { id: c.entityId }, data: { status: 'APPROVED', updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.certificate.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
  }

  private token(id: string): string {
    return Buffer.from(this.crypto.mac('certificate-verify', id), 'hex').toString('base64url');
  }

  async all(): Promise<CertificateView[]> {
    const rows = await this.db.certificate.findMany({ orderBy: { id: 'desc' }, take: 300, include: { student: { include: { person: true } } } });
    return rows.map((c) => ({ id: c.id, certificateNo: c.certificateNo, kind: c.kind, student: (c.dataSnapshot as { student?: string }).student ?? fullName(c.student.person), purpose: c.purpose, status: c.status }));
  }

  async prepare(input: In<typeof prepareCertificateSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const student = await tx.student.findUnique({ where: { id: input.studentId }, include: { person: true } });
      if (!student) throw errors.notFound();
      if (input.kind === 'TRANSFER') {
        const owed = await tx.invoice.aggregate({ where: { studentId: input.studentId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } }, _sum: { total: true, paid: true } });
        const due = Number((owed._sum.total ?? 0n) - (owed._sum.paid ?? 0n));
        if (due > 0) throw errors.rule('CLEARANCE_BLOCKED', `A transfer certificate cannot be prepared yet: ₹${(due / 100).toLocaleString('en-IN')} in fees is outstanding for this student.`);
      }
      const year = istDate(this.clock.now()).slice(0, 4);
      // Serial numbers are per kind and calendar year, and are never reused, including after a refusal or revocation.
      const [seq] = await tx.$queryRaw<{ value: bigint }[]>`
        INSERT INTO number_sequences (key, prefix_pattern, reset_policy, period_key, next_value)
        VALUES (${`certificate:${input.kind}:${year}`}, ${`${input.kind}/${year}/{00000}`}, 'NEVER', '', 2)
        ON CONFLICT (key) DO UPDATE SET next_value = number_sequences.next_value + 1, updated_at = now()
        RETURNING next_value - 1 AS value`;
      const c = await tx.certificate.create({
        data: { certificateNo: `${input.kind}/${year}/${seq!.value.toString().padStart(5, '0')}`, kind: input.kind, studentId: input.studentId, purpose: input.purpose, dataSnapshot: {}, createdBy: actor.userId },
        select: { id: true },
      });
      await this.approvals.submit(tx, { process: 'CERTIFICATE', entityType: 'certificate', entityId: c.id, summary: `${TITLES[input.kind]} for ${fullName(student.person)}: ${input.purpose}`, actor });
      return c;
    });
  }

  async issue(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const c = await tx.certificate.findUnique({
        where: { id },
        include: { student: { include: { person: true, enrollments: { orderBy: { joinedOn: 'desc' }, take: 1, include: { academicYear: true, section: { include: { class: true } } } } } } },
      });
      if (!c) throw errors.notFound();
      const e = c.student.enrollments[0];
      const school = await tx.schoolProfile.findFirst({ select: { name: true } });
      // Frozen here: the certificate prints from this forever, whatever happens to the student record later.
      const snapshot: Snapshot = {
        student: fullName(c.student.person), admissionNo: c.student.admissionNo, admittedOn: day(c.student.admittedOn),
        dateOfBirth: c.student.person.dateOfBirth ? day(c.student.person.dateOfBirth) : null,
        class: e ? `${e.section.class.name} ${e.section.name}` : null, year: e?.academicYear.name ?? null, school: school?.name ?? 'the school',
      };
      const r = await tx.certificate.updateMany({
        where: { id, status: 'APPROVED' },
        data: { status: 'ISSUED', dataSnapshot: snapshot as unknown as object, issuedOn: new Date(istDate(this.clock.now())), verifyHash: sha256(this.token(id)), updatedBy: actor.userId },
      });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', `A certificate that is ${c.status} cannot be issued.`);
      await audit(tx, actor, { action: 'certificate.issued', entityType: 'certificate', entityId: id });
      return { id, status: 'ISSUED' as const };
    });
  }

  async revoke(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.certificate.updateMany({ where: { id, status: 'ISSUED' }, data: { status: 'REVOKED', updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.certificate.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only an issued certificate can be revoked.');
      }
      await audit(tx, actor, { action: 'certificate.revoked', entityType: 'certificate', entityId: id, reason });
      return { id, status: 'REVOKED' as const };
    });
  }

  async pdf(id: string): Promise<StreamableFile> {
    const c = await this.db.certificate.findUnique({ where: { id } });
    if (!c || c.status !== 'ISSUED' || !c.issuedOn) throw errors.notFound();
    const s = c.dataSnapshot as unknown as Snapshot;
    const url = `${this.config.APP_ORIGIN}/verify/${this.token(id)}`;
    const qr = await QRCode.toBuffer(url, { margin: 1, width: 220 });
    const doc = new PDFDocument({ size: 'A4', margin: 64, info: { Title: TITLES[c.kind] } });
    const chunks: Buffer[] = [];
    doc.on('data', (x: Buffer) => chunks.push(x));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc.font('Helvetica-Bold').fontSize(15).text(s.school, { align: 'center' });
    doc.moveDown().fontSize(18).text(TITLES[c.kind], { align: 'center' });
    doc.moveDown().font('Helvetica').fontSize(10).text(`No. ${c.certificateNo}`, { continued: false }).text(`Date: ${day(c.issuedOn)}`);
    doc.moveDown(2).fontSize(12).text(bodyOf(c.kind, s, c.purpose), { align: 'justify', lineGap: 5 });
    doc.moveDown(5).text('Principal', { align: 'right' });
    doc.moveDown(3);
    const y = doc.y;
    doc.image(qr, 64, y, { width: 90 });
    doc.fontSize(8).text('To check that this certificate is genuine, scan the code or open:', 166, y + 30);
    doc.text(url, 166);
    doc.end();
    return new StreamableFile(await done, { type: 'application/pdf', disposition: 'attachment; filename="certificate.pdf"' });
  }

  private async linked(personId: string, studentId: string) {
    if (!(await this.db.studentGuardian.count({ where: { studentId, portalAccess: true, guardian: { personId } } }))) throw errors.notFound();
  }

  async forChild(personId: string, studentId: string): Promise<ChildCertificate[]> {
    await this.linked(personId, studentId);
    const rows = await this.db.certificate.findMany({ where: { studentId, status: 'ISSUED' }, orderBy: { id: 'desc' } });
    return rows.map((c) => ({ id: c.id, title: TITLES[c.kind], issuedOn: day(c.issuedOn!) }));
  }

  async childPdf(id: string, personId: string) {
    const found = await this.db.certificate.findFirst({
      where: { id, status: 'ISSUED', student: { guardians: { some: { portalAccess: true, guardian: { personId } } } } },
      select: { id: true },
    });
    if (!found) throw errors.notFound();
    return this.pdf(id);
  }
}

@Controller()
export class CertificatesController {
  constructor(private readonly certificates: Certificates) {}

  @RequirePermission('certificates.read')
  @Get('certificates')
  async all() {
    return list(await this.certificates.all());
  }

  @RequirePermission('certificates.prepare')
  @Post('certificates')
  prepare(@Body(new Valid(prepareCertificateSchema)) b: In<typeof prepareCertificateSchema>, @CurrentActor() actor: Actor) {
    return this.certificates.prepare(b, actor);
  }

  @RequirePermission('certificates.prepare')
  @Post('certificates/:id/issue')
  @HttpCode(200)
  issue(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.certificates.issue(id, actor);
  }

  @RequirePermission('certificates.revoke')
  @Post('certificates/:id/revoke')
  @HttpCode(200)
  revoke(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(revokeSchema)) b: In<typeof revokeSchema>, @CurrentActor() actor: Actor) {
    return this.certificates.revoke(id, b.reason, actor);
  }

  @RequirePermission('certificates.read')
  @Get('certificates/:id/pdf')
  pdf(@Param('id', ParseUUIDPipe) id: string) {
    return this.certificates.pdf(id);
  }

  /** Issued certificates of a student the caller is linked to with portal access. */
  @Authenticated()
  @Get('me/certificates')
  async mine(@Query(new Valid(studentQuery)) q: In<typeof studentQuery>, @Auth() ctx: AuthContext) {
    return list(await this.certificates.forChild(ctx.personId, q.student));
  }

  @Authenticated()
  @Get('me/certificates/:id/pdf')
  minePdf(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.certificates.childPdf(id, ctx.personId);
  }
}
