import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, Query, StreamableFile, type OnModuleInit } from '@nestjs/common';
import {
  remarksSchema, reportCardTargetSchema, revokeSchema, studentQuery,
  type ChildReportCard, type GradingSchemeView, type ReportCardView, type ReportSnapshot,
} from '@erp/contracts';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { FieldCrypto, sha256 } from '../../common/crypto.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, Req, type Actor, type AppRequest, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import { guardianOrSelf } from '../../common/student-access.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Approvals } from '../finance/approvals.js';
import { today } from '../iam/application/access.service.js';
import { Authenticated, Public, RequirePermission } from '../iam/http/decorators.js';
import { RateLimiter } from '../iam/infra/rate-limiter.js';
import { emit } from '../platform/events/outbox.js';

type In<S extends z.ZodType> = z.output<S>;
type Target = In<typeof reportCardTargetSchema>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const scopes = ['ALL', 'ASSIGNED'] as const;
const round1 = (n: number) => Math.round(n * 10) / 10;
const fullName = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(' ');

function gradeFor(bands: GradingSchemeView['bands'] | null, pct: number | null): string | null {
  if (!bands || pct === null) return null;
  const whole = Math.round(pct);
  return bands.find((b) => whole >= b.min && whole <= b.max)?.grade ?? null;
}

@Injectable()
export class ReportCards implements OnModuleInit {
  private readonly crypto: FieldCrypto;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    private readonly approvals: Approvals,
    private readonly attendance: AttendanceService,
  ) {
    this.crypto = new FieldCrypto(config.FIELD_ENCRYPTION_KEY);
  }

  onModuleInit() {
    const move = (to: 'APPROVED' | 'DRAFT') => async (tx: Tx, c: { entityId: string; payload: unknown; actor: Actor }) => {
      const p = c.payload as { kind: 'TERM' | 'ANNUAL'; termId: string | null };
      await tx.reportCard.updateMany({
        where: { status: 'SUBMITTED', kind: p.kind, termId: p.termId, enrollment: { sectionId: c.entityId } },
        data: { status: to, updatedBy: c.actor.userId },
      });
    };
    this.approvals.register('REPORT_CARDS', { approve: move('APPROVED'), reject: move('DRAFT') });
  }

  private where(t: Target) {
    return { kind: t.kind, termId: t.termId ?? null, enrollment: { sectionId: t.sectionId } };
  }

  async compute(t: Target, actor: Actor): Promise<{ created: number; updated: number }> {
    const section = await this.db.section.findUnique({
      where: { id: t.sectionId },
      include: { class: true, academicYear: { include: { sessionConfig: { include: { gradingScheme: true } } } } },
    });
    if (!section) throw errors.notFound();
    const term = t.termId ? await this.db.term.findFirst({ where: { id: t.termId, academicYearId: section.academicYearId } }) : null;
    if (t.termId && !term) throw errors.notFound();

    const exams = await this.db.exam.findMany({
      where: { academicYearId: section.academicYearId, ...(t.termId ? { termId: t.termId } : {}), papers: { some: { classSubject: { classId: section.classId } } } },
      orderBy: { name: 'asc' },
      include: { papers: { where: { classSubject: { classId: section.classId } }, include: { classSubject: { include: { subject: true } } } } },
    });
    if (exams.length === 0) throw errors.rule('NO_EXAMS', 'There are no exams with papers for this class in that period.');
    const open = exams.filter((e) => e.status !== 'APPROVED' && e.status !== 'PUBLISHED');
    if (open.length) throw errors.rule('EXAMS_NOT_APPROVED', `These exams have not been approved yet: ${open.map((e) => e.name).join(', ')}.`);
    if (t.kind === 'ANNUAL') {
      const total = exams.reduce((s, e) => s + e.weightPct, 0);
      if (total !== 100) throw errors.rule('WEIGHTS_NOT_100', `The weights of this year's exams add up to ${total}%. They need to total 100% for an annual result.`);
    }
    const bands = (section.academicYear.sessionConfig?.gradingScheme?.bands as unknown as GradingSchemeView['bands'] | undefined) ?? null;

    const enrollments = await this.db.enrollment.findMany({
      where: { sectionId: t.sectionId, status: 'ACTIVE', student: { status: 'ACTIVE' } },
      include: { student: { include: { person: true } }, marks: true, reportCards: { where: { kind: t.kind, termId: t.termId ?? null }, orderBy: { version: 'desc' } } },
      orderBy: { id: 'asc' },
    });

    let created = 0;
    let updated = 0;
    for (const e of enrollments) {
      const live = e.reportCards.find((c) => c.status !== 'REVOKED');
      if (live && live.status !== 'DRAFT') continue;
      const marks = new Map(e.marks.map((m) => [m.examPaperId, m]));

      const bySubject = new Map<string, ReportSnapshot['subjects'][number] & { weighted: number; weight: number }>();
      for (const exam of exams) {
        for (const p of exam.papers) {
          const name = p.classSubject.subject.name;
          const row = bySubject.get(name) ?? { name, papers: [], pct: null, grade: null, pass: true, withheld: false, weighted: 0, weight: 0 };
          bySubject.set(name, row);
          const m = marks.get(p.id);
          if (!m || m.status === 'EXEMPT') {
            row.papers.push({ exam: exam.name, marks: 'EX', max: p.maxMarks });
            continue;
          }
          if (m.status === 'MALPRACTICE') {
            row.papers.push({ exam: exam.name, marks: 'WH', max: p.maxMarks });
            row.withheld = true;
            continue;
          }
          const scored = m.status === 'ABSENT' ? 0 : Number(m.marks);
          row.papers.push({ exam: exam.name, marks: m.status === 'ABSENT' ? 'AB' : String(scored), max: p.maxMarks });
          row.weighted += ((100 * scored) / p.maxMarks) * exam.weightPct;
          row.weight += exam.weightPct;
          if (scored < p.passMarks) row.pass = false;
        }
      }
      const subjects = [...bySubject.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(({ weighted, weight, ...row }) => {
          const pct = row.withheld || weight === 0 ? null : round1(weighted / weight);
          return { ...row, pct, grade: gradeFor(bands, pct), pass: row.withheld ? false : row.pass };
        });
      const withheld = subjects.some((x) => x.withheld);
      const counted = subjects.filter((x) => x.pct !== null);
      const overallPct = withheld || counted.length === 0 ? null : round1(counted.reduce((s, x) => s + x.pct!, 0) / counted.length);
      const history = await this.attendance.historyOf(e.studentId, section.academicYearId);
      const snapshot: ReportSnapshot = {
        student: fullName(e.student.person), admissionNo: e.student.admissionNo, class: section.class.name, section: section.name,
        year: section.academicYear.name, term: term?.name ?? null, kind: t.kind, subjects, overallPct, grade: gradeFor(bands, overallPct),
        result: withheld ? 'WITHHELD' : subjects.every((x) => x.pass) ? 'PASS' : 'FAIL',
        attendance: { percent: history.percent, workingDays: history.workingDays },
      };
      if (live) {
        await this.db.reportCard.update({ where: { id: live.id }, data: { snapshot: snapshot as object, updatedBy: actor.userId } });
        updated++;
      } else {
        await this.db.reportCard.create({
          data: { enrollmentId: e.id, kind: t.kind, termId: t.termId ?? null, version: (e.reportCards[0]?.version ?? 0) + 1, snapshot: snapshot as object, createdBy: actor.userId },
        });
        created++;
      }
    }
    return { created, updated };
  }

  async list(t: Target, auth: AuthContext): Promise<ReportCardView[]> {
    if (!auth.permissions.has('report_cards.read')) {
      const now = today(this.clock);
      const teaches = await this.db.teachingAssignment.count({
        where: { sectionId: t.sectionId, employee: { personId: auth.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } }, validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gte: now } }] },
      });
      if (!teaches) throw errors.notFound();
    }
    const rows = await this.db.reportCard.findMany({
      where: this.where(t),
      include: { enrollment: { include: { student: { include: { person: true } } } } },
      orderBy: [{ enrollment: { student: { person: { firstName: 'asc' } } } }, { version: 'asc' }],
    });
    return rows.map((r) => ({ id: r.id, student: fullName(r.enrollment.student.person), version: r.version, status: r.status, remarks: r.remarks, snapshot: r.snapshot as unknown as ReportSnapshot }));
  }

  /** 404 unless the card exists and, for a teacher, belongs to a section they teach today. */
  private async assertCard(id: string, auth: AuthContext, permission: 'report_cards.read' | 'report_cards.remarks') {
    const now = today(this.clock);
    const found = await this.db.reportCard.findFirst({
      where: {
        id,
        ...(auth.permissions.has(permission)
          ? {}
          : { enrollment: { section: { assignments: { some: { employee: { personId: auth.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } }, validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gte: now } }] } } } } }),
      },
      select: { id: true },
    });
    if (!found) throw errors.notFound();
  }

  async remark(id: string, remarks: string, auth: AuthContext, actor: Actor) {
    await this.assertCard(id, auth, 'report_cards.remarks');
    return this.db.$transaction(async (tx) => {
      const r = await tx.reportCard.updateMany({ where: { id, status: 'DRAFT' }, data: { remarks: remarks || null, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'Remarks can only be changed while the report card is a draft.');
      await audit(tx, actor, { action: 'report_card.remarks', entityType: 'report_card', entityId: id });
      return { id };
    });
  }

  async submit(t: Target, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const section = await tx.section.findUnique({ where: { id: t.sectionId }, include: { class: true } });
      if (!section) throw errors.notFound();
      const r = await tx.reportCard.updateMany({ where: { ...this.where(t), status: 'DRAFT' }, data: { status: 'SUBMITTED', updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('NOTHING_TO_SUBMIT', 'There are no draft report cards here. Compute them first.');
      const term = t.termId ? (await tx.term.findUniqueOrThrow({ where: { id: t.termId } })).name : 'annual';
      await this.approvals.submit(tx, {
        process: 'REPORT_CARDS', entityType: 'section', entityId: t.sectionId, payload: { kind: t.kind, termId: t.termId ?? null },
        summary: `Report cards for ${section.class.name} ${section.name}, ${term} (${r.count} ${r.count === 1 ? 'student' : 'students'})`, actor,
      });
      return { submitted: r.count };
    });
  }

  async publish(t: Target, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.reportCard.findMany({ where: { ...this.where(t), status: 'APPROVED' }, select: { id: true } });
      if (rows.length === 0) throw errors.rule('NOTHING_TO_PUBLISH', 'There are no approved report cards here to publish.');
      for (const { id } of rows) {
        await tx.reportCard.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: this.clock.now(), verifyHash: sha256(this.verifyToken(id)), updatedBy: actor.userId } });
        await emit(tx, { type: 'report_card.published', aggregateType: 'report_card', aggregateId: id, payload: {} });
      }
      await audit(tx, actor, { action: 'report_cards.published', entityType: 'section', entityId: t.sectionId, after: { kind: t.kind, count: rows.length } });
      return { published: rows.length };
    }, { timeout: 60_000 });
  }

  async revoke(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.reportCard.updateMany({ where: { id, status: 'PUBLISHED' }, data: { status: 'REVOKED', updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.reportCard.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only a published report card can be withdrawn.');
      }
      await audit(tx, actor, { action: 'report_card.revoked', entityType: 'report_card', entityId: id, reason });
      return { id, status: 'REVOKED' as const };
    });
  }

  private async linked(personId: string, studentId: string) {
    if (!(await guardianOrSelf(this.db, personId, studentId))) throw errors.notFound();
  }

  async forChild(personId: string, studentId: string): Promise<ChildReportCard[]> {
    await this.linked(personId, studentId);
    const rows = await this.db.reportCard.findMany({
      where: { status: 'PUBLISHED', enrollment: { studentId } },
      orderBy: { publishedAt: 'desc' },
    });
    return rows.map((r) => {
      const s = r.snapshot as unknown as ReportSnapshot;
      return { id: r.id, title: `${s.term ?? 'Annual'}, ${s.year}`, overallPct: s.overallPct, grade: s.grade, result: s.result, subjects: s.subjects, remarks: r.remarks };
    });
  }

  /** The code printed on the card. It is derived, so it never has to be stored in readable form. */
  private verifyToken(id: string): string {
    return Buffer.from(this.crypto.mac('report-card-verify', id), 'hex').toString('base64url');
  }

  async pdf(id: string): Promise<StreamableFile> {
    const card = await this.db.reportCard.findUnique({ where: { id } });
    if (!card || (card.status !== 'PUBLISHED' && card.status !== 'APPROVED')) throw errors.notFound();
    const school = await this.db.schoolProfile.findFirst({ select: { name: true } });
    const s = card.snapshot as unknown as ReportSnapshot;
    const url = card.status === 'PUBLISHED' ? `${this.config.APP_ORIGIN}/verify/${this.verifyToken(id)}` : null;
    const qr = url ? await QRCode.toBuffer(url, { margin: 1, width: 220 }) : null;

    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Report card, ${s.student}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    if (school) doc.font('Helvetica-Bold').fontSize(14).text(school.name, { align: 'center' });
    doc.font('Helvetica-Bold').fontSize(16).text('Report card', { align: 'center' });
    doc.font('Helvetica').fontSize(10).text(`${s.term ?? 'Annual'}, ${s.year}`, { align: 'center' });
    if (!url) doc.moveDown(0.5).fillColor('#b42318').text('PREVIEW: not yet published', { align: 'center' }).fillColor('black');
    doc.moveDown();
    doc.fontSize(11).text(`Student: ${s.student}`).text(`Admission number: ${s.admissionNo}`).text(`Class: ${s.class} ${s.section}`);
    doc.moveDown();
    for (const sub of s.subjects) {
      doc.font('Helvetica-Bold').fontSize(11).text(sub.withheld ? `${sub.name}: withheld` : `${sub.name}: ${sub.pct ?? '-'}%${sub.grade ? `  Grade ${sub.grade}` : ''}`);
      doc.font('Helvetica').fontSize(9).text(sub.papers.map((p) => `${p.exam} ${p.marks}/${p.max}`).join('   '));
      doc.moveDown(0.6);
    }
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').fontSize(12).text(s.result === 'WITHHELD' ? 'Result: WITHHELD' : `Overall: ${s.overallPct ?? '-'}%${s.grade ? `  Grade ${s.grade}` : ''}  Result: ${s.result}`);
    if (s.attendance.percent !== null) doc.font('Helvetica').fontSize(10).text(`Attendance: ${s.attendance.percent}% of ${s.attendance.workingDays} school days`);
    if (card.remarks) doc.moveDown().font('Helvetica-Oblique').fontSize(10).text(`Remarks: ${card.remarks}`);
    doc.moveDown(0.5).font('Helvetica').fontSize(8).text('AB absent   EX exempt   WH withheld');
    if (qr && url) {
      doc.moveDown();
      const y = doc.y;
      doc.image(qr, 48, y, { width: 90 });
      doc.fontSize(8).text('To check that this report card is genuine, scan the code or open:', 150, y + 30);
      doc.text(url, 150);
    }
    doc.end();
    return new StreamableFile(await done, { type: 'application/pdf', disposition: 'attachment; filename="report-card.pdf"' });
  }

  async staffPdf(id: string, auth: AuthContext) {
    await this.assertCard(id, auth, 'report_cards.read');
    return this.pdf(id);
  }

  async childPdf(id: string, personId: string) {
    const found = await this.db.reportCard.findFirst({
      where: { id, status: 'PUBLISHED', enrollment: { student: { OR: [{ personId }, { guardians: { some: { portalAccess: true, guardian: { personId } } } }] } } },
      select: { id: true },
    });
    if (!found) throw errors.notFound();
    return this.pdf(id);
  }

  /** What anyone holding a printed code may learn: that it is genuine, what it is, initials, and when it was issued. */
  async verify(token: string) {
    const hash = sha256(token);
    const initials = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).map((x) => `${x![0]!.toUpperCase()}.`).join(' ');
    const card = await this.db.reportCard.findUnique({ where: { verifyHash: hash }, include: { enrollment: { include: { student: { include: { person: true } } } } } });
    if (card?.status === 'PUBLISHED' && card.publishedAt) {
      return { valid: true, kind: 'Report card', holder: initials(card.enrollment.student.person), issuedOn: istDate(card.publishedAt) };
    }
    const cert = await this.db.certificate.findUnique({ where: { verifyHash: hash }, include: { student: { include: { person: true } } } });
    if (cert?.status === 'ISSUED' && cert.issuedOn) {
      const kind = `${cert.kind.charAt(0)}${cert.kind.slice(1).toLowerCase()} certificate`;
      return { valid: true, kind, holder: initials(cert.student.person), issuedOn: cert.issuedOn.toISOString().slice(0, 10) };
    }
    if (card?.status === 'REVOKED' || cert?.status === 'REVOKED') return { valid: false, revoked: true };
    return { valid: false };
  }
}

@Controller()
export class ReportCardsController {
  constructor(
    private readonly cards: ReportCards,
    private readonly limiter: RateLimiter,
  ) {}

  @RequirePermission('report_cards.manage')
  @Post('report-cards/compute')
  @HttpCode(200)
  compute(@Body(new Valid(reportCardTargetSchema)) b: Target, @CurrentActor() actor: Actor) {
    return this.cards.compute(b, actor);
  }

  @RequirePermission('report_cards.read', { scopes })
  @Get('report-cards')
  async all(@Query(new Valid(reportCardTargetSchema)) q: Target, @Auth() ctx: AuthContext) {
    return list(await this.cards.list(q, ctx));
  }

  /** The service limits ASSIGNED callers to sections they teach. */
  @RequirePermission('report_cards.remarks', { scopes })
  @Put('report-cards/:id/remarks')
  remark(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(remarksSchema)) b: In<typeof remarksSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.cards.remark(id, b.remarks, ctx, actor);
  }

  @RequirePermission('report_cards.manage')
  @Post('report-cards/submit')
  @HttpCode(200)
  submit(@Body(new Valid(reportCardTargetSchema)) b: Target, @CurrentActor() actor: Actor) {
    return this.cards.submit(b, actor);
  }

  @RequirePermission('report_cards.publish')
  @Post('report-cards/publish')
  @HttpCode(200)
  publish(@Body(new Valid(reportCardTargetSchema)) b: Target, @CurrentActor() actor: Actor) {
    return this.cards.publish(b, actor);
  }

  @RequirePermission('report_cards.publish')
  @Post('report-cards/:id/revoke')
  @HttpCode(200)
  revoke(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(revokeSchema)) b: In<typeof revokeSchema>, @CurrentActor() actor: Actor) {
    return this.cards.revoke(id, b.reason, actor);
  }

  @RequirePermission('report_cards.read', { scopes })
  @Get('report-cards/:id/pdf')
  pdf(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.cards.staffPdf(id, ctx);
  }

  /** Published cards of a student the caller is linked to with portal access. */
  @Authenticated()
  @Get('me/report-cards')
  async mine(@Query(new Valid(studentQuery)) q: In<typeof studentQuery>, @Auth() ctx: AuthContext) {
    return list(await this.cards.forChild(ctx.personId, q.student));
  }

  @Authenticated()
  @Get('me/report-cards/:id/pdf')
  minePdf(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.cards.childPdf(id, ctx.personId);
  }

  @Public()
  @Get('public/verify/:code')
  async verify(@Param('code') code: string, @Req() req: AppRequest) {
    await this.limiter.hit(`verify:${req.ip}`, 30, 10);
    return this.cards.verify(code.slice(0, 200));
  }
}
