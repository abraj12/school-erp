import { Inject, Injectable, StreamableFile, type OnModuleInit } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import PDFDocument from 'pdfkit';
import type {
  AdmissionOptions, ApplicationProgress, ApplicationReceipt, FunnelView, publicApplicationSchema, recordAssessmentSchema,
  AdmissionCycleView, ApplicationListItem, ApplicationStatus, ApplicationView, DocumentTypeView,
  applicationQuerySchema, applicationTransitionSchema, createApplicationSchema, createAssessmentSchema,
  createCycleSchema, createDocumentTypeSchema, registerApplicationSchema, seatsSchema, verifyDocumentSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor, AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { FilesService } from '../files/application/files.service.js';
import { nextNumber } from '../platform/application/numbering.js';

const FILE_OWNER = 'application_document';
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const PROGRESS: Record<ApplicationStatus, ApplicationProgress['progress']> = {
  DRAFT: 'RECEIVED', SUBMITTED: 'RECEIVED',
  UNDER_REVIEW: 'IN_REVIEW', TEST_SCHEDULED: 'IN_REVIEW',
  WAITLISTED: 'DECIDED', OFFERED: 'DECIDED', REJECTED: 'DECIDED', EXPIRED: 'DECIDED',
  ACCEPTED: 'ADMITTED', REGISTERED: 'ADMITTED',
  WITHDRAWN: 'CLOSED',
};

type In<S extends z.ZodType> = z.output<S>;
type Applicant = ApplicationView['applicant'];
type ApplicantGuardian = ApplicationView['guardians'][number];
type To = In<typeof applicationTransitionSchema>['to'];

const NEXT: Record<ApplicationStatus, readonly To[]> = {
  DRAFT: ['SUBMITTED', 'WITHDRAWN'],
  SUBMITTED: ['UNDER_REVIEW', 'WITHDRAWN'],
  UNDER_REVIEW: ['TEST_SCHEDULED', 'OFFERED', 'WAITLISTED', 'REJECTED', 'WITHDRAWN'],
  TEST_SCHEDULED: ['OFFERED', 'WAITLISTED', 'REJECTED', 'WITHDRAWN'],
  WAITLISTED: ['OFFERED', 'REJECTED', 'WITHDRAWN'],
  OFFERED: ['ACCEPTED', 'WITHDRAWN'],
  ACCEPTED: ['WITHDRAWN'],
  REJECTED: [],
  WITHDRAWN: [],
  REGISTERED: [],
  EXPIRED: [],
};
const DECISIONS: ReadonlySet<To> = new Set(['OFFERED', 'WAITLISTED', 'REJECTED']);

const splitName = (full: string) => {
  const [first, ...rest] = full.trim().split(/\s+/);
  return { firstName: first!, ...(rest.length ? { lastName: rest.join(' ') } : {}) };
};

@Injectable()
export class ApplicationsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    this.files.registerOwner(FILE_OWNER, (_id, auth) => Promise.resolve(auth.permissions.has('applications.read')));
  }

  /** What the public form may offer: cycles open today, and only the classes they have seats for. */
  async publicOptions(): Promise<AdmissionOptions> {
    const now = new Date(this.today());
    const rows = await this.db.admissionCycle.findMany({
      where: { opensOn: { lte: now }, closesOn: { gte: now } },
      orderBy: { closesOn: 'asc' },
      include: { seats: { where: { seats: { gt: 0 } }, include: { class: true }, orderBy: { class: { level: 'asc' } } } },
    });
    return {
      cycles: rows.filter((c) => c.seats.length).map((c) => ({ id: c.id, name: c.name, closesOn: day(c.closesOn), classes: c.seats.map((s) => ({ id: s.class.id, name: s.class.name })) })),
    };
  }

  async applyOnline(input: In<typeof publicApplicationSchema>, actor: Actor): Promise<ApplicationReceipt> {
    const token = randomBytes(32).toString('base64url');
    // A bot is told it succeeded, and nothing is kept.
    if (input.company) return { applicationNo: 'APP-RECEIVED', token };
    return this.db.$transaction(async (tx) => {
      const cycle = await tx.admissionCycle.findUnique({ where: { id: input.admissionCycleId } });
      if (!cycle) throw errors.notFound();
      if (this.today() < day(cycle.opensOn) || this.today() > day(cycle.closesOn)) throw errors.rule('CYCLE_CLOSED', `${cycle.name} accepts applications from ${day(cycle.opensOn)} to ${day(cycle.closesOn)}.`);
      if (!(await tx.admissionSeat.count({ where: { admissionCycleId: cycle.id, classId: input.classId, seats: { gt: 0 } } }))) {
        throw errors.rule('CLASS_NOT_OFFERED', 'The school is not taking applications for that class at the moment.');
      }
      const created = await this.insert(tx, { admissionCycleId: input.admissionCycleId, classId: input.classId, applicant: input.applicant, guardians: [input.guardian] }, null, actor);
      await tx.application.update({ where: { id: created.id }, data: { status: 'SUBMITTED', trackingTokenHash: hashToken(token) } });
      return { applicationNo: created.applicationNo, token };
    });
  }

  async track(token: string): Promise<ApplicationProgress> {
    const a = await this.db.application.findUnique({ where: { trackingTokenHash: hashToken(token) }, include: { class: true } });
    if (!a) throw errors.notFound();
    return { applicationNo: a.applicationNo, child: (a.applicant as unknown as Applicant).firstName, className: a.class.name, progress: PROGRESS[this.statusOf(a)] };
  }

  async attachDocument(id: string, typeId: string, fileId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      if (a.status === 'REGISTERED') throw errors.rule('ALREADY_REGISTERED', 'This applicant is already a student.');
      if (!(await tx.documentType.count({ where: { id: typeId, appliesTo: 'STUDENT' } }))) throw errors.notFound();
      const doc = await tx.applicationDocument.upsert({
        where: { applicationId_documentTypeId: { applicationId: id, documentTypeId: typeId } },
        create: { applicationId: id, documentTypeId: typeId, createdBy: actor.userId },
        update: { verification: 'PENDING', updatedBy: actor.userId },
        select: { id: true },
      });
      await this.files.attach(tx, fileId, { type: FILE_OWNER, id: doc.id, classification: 'CONFIDENTIAL' }, actor);
      await tx.applicationDocument.update({ where: { id: doc.id }, data: { fileId } });
      await audit(tx, actor, { action: 'application.document_attached', entityType: 'application', entityId: id, after: { documentTypeId: typeId } });
      return { fileId };
    });
  }

  async recordAssessment(id: string, assessmentId: string, input: In<typeof recordAssessmentSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const data = JSON.parse(JSON.stringify(input)) as { score?: number | null; remarks?: string | null };
      const r = await tx.applicationAssessment.updateMany({ where: { id: assessmentId, applicationId: id }, data: { ...data, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'application.assessment_recorded', entityType: 'application', entityId: id, after: { assessmentId } });
      return { id: assessmentId };
    });
  }

  async offerLetter(id: string): Promise<StreamableFile> {
    const a = await this.db.application.findUnique({ where: { id }, include: { class: true, admissionCycle: { include: { academicYear: true } } } });
    if (!a) throw errors.notFound();
    const status = this.statusOf(a);
    if (status !== 'OFFERED' && status !== 'ACCEPTED') throw errors.rule('NO_OFFER', 'There is no offer letter for this application, because it has no offer that is still valid.');
    const school = await this.db.schoolProfile.findFirst({ select: { name: true } });
    const applicant = a.applicant as unknown as Applicant;
    const guardian = (a.guardians as unknown as ApplicantGuardian[])[0];
    const name = (p: { firstName: string; lastName?: string | undefined }) => [p.firstName, p.lastName].filter(Boolean).join(' ');
    const date = (d: string) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(d));
    const doc = new PDFDocument({ size: 'A4', margin: 64 });
    const chunks: Buffer[] = [];
    doc.on('data', (x: Buffer) => chunks.push(x));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc.font('Helvetica-Bold').fontSize(16).text(school?.name ?? 'School', { align: 'center' }).moveDown(2);
    doc.fontSize(13).text('Offer of admission').moveDown();
    doc.font('Helvetica').fontSize(11).text(`Date: ${date(this.today())}`).text(`Application number: ${a.applicationNo}`).moveDown();
    doc.text(`Dear ${guardian ? name(guardian) : 'Parent or guardian'},`).moveDown();
    doc.text(`We are pleased to offer ${name(applicant)} a place in Class ${a.class.name} for the academic year ${a.admissionCycle.academicYear.name}.`).moveDown();
    if (status === 'OFFERED' && a.offerExpiresOn) doc.text(`This offer is valid until ${date(day(a.offerExpiresOn))}. Please let the school office know your decision by that date.`).moveDown();
    doc.text('Admission is completed once the required documents have been verified and the admission formalities are finished.').moveDown(3);
    doc.text('Admissions office').text(school?.name ?? '');
    doc.end();
    return new StreamableFile(await done, { type: 'application/pdf', disposition: 'attachment; filename="offer-letter.pdf"' });
  }

  async funnel(cycleId: string): Promise<FunnelView> {
    const cycle = await this.db.admissionCycle.findUnique({ where: { id: cycleId }, include: { seats: true } });
    if (!cycle) throw errors.notFound();
    const apps = await this.db.application.findMany({ where: { admissionCycleId: cycleId }, select: { status: true, offerExpiresOn: true } });
    const count = (...statuses: ApplicationStatus[]) => apps.filter((a) => statuses.includes(this.statusOf(a))).length;
    return {
      enquiries: await this.db.enquiry.count({ where: { academicYearId: cycle.academicYearId } }),
      applications: apps.length,
      underReview: count('SUBMITTED', 'UNDER_REVIEW', 'TEST_SCHEDULED', 'WAITLISTED'),
      offered: count('OFFERED'), accepted: count('ACCEPTED'), registered: count('REGISTERED'),
      closed: count('REJECTED', 'WITHDRAWN', 'EXPIRED'),
      seats: cycle.seats.reduce((s, x) => s + x.seats, 0),
    };
  }

  private today() {
    return istDate(this.clock.now());
  }

  /** An offer nobody accepted in time is expired, whether or not a job has got round to saying so. */
  private statusOf(a: { status: ApplicationStatus; offerExpiresOn: Date | null }): ApplicationStatus {
    return a.status === 'OFFERED' && a.offerExpiresOn && day(a.offerExpiresOn) < this.today() ? 'EXPIRED' : a.status;
  }

  private holdingSeat(cycleId: string) {
    return {
      admissionCycleId: cycleId,
      OR: [
        { status: { in: ['ACCEPTED' as const, 'REGISTERED' as const] } },
        { status: 'OFFERED' as const, offerExpiresOn: { gte: new Date(this.today()) } },
      ],
    };
  }

  async cycles(): Promise<AdmissionCycleView[]> {
    const rows = await this.db.admissionCycle.findMany({
      orderBy: { opensOn: 'desc' },
      include: { seats: { include: { class: true }, orderBy: { class: { level: 'asc' } } } },
    });
    const out: AdmissionCycleView[] = [];
    for (const c of rows) {
      const taken = await this.db.application.groupBy({ by: ['classId'], where: this.holdingSeat(c.id), _count: true });
      const byClass = new Map(taken.map((x) => [x.classId, x._count]));
      out.push({
        id: c.id, academicYearId: c.academicYearId, name: c.name, opensOn: day(c.opensOn), closesOn: day(c.closesOn),
        seats: c.seats.map((s) => ({ classId: s.classId, className: s.class.name, seats: s.seats, taken: byClass.get(s.classId) ?? 0 })),
      });
    }
    return out;
  }

  async createCycle(input: In<typeof createCycleSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
      const c = await tx.admissionCycle.create({
        data: { academicYearId: input.academicYearId, name: input.name, opensOn: new Date(input.opensOn), closesOn: new Date(input.closesOn), createdBy: actor.userId },
        select: { id: true },
      });
      await audit(tx, actor, { action: 'admission_cycle.created', entityType: 'admission_cycle', entityId: c.id, after: input });
      return c;
    });
  }

  async setSeats(cycleId: string, input: In<typeof seatsSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.admissionCycle.count({ where: { id: cycleId } }))) throw errors.notFound();
      const ids = input.seats.map((s) => s.classId);
      if ((await tx.schoolClass.count({ where: { id: { in: ids } } })) !== ids.length) throw errors.notFound();
      await tx.admissionSeat.deleteMany({ where: { admissionCycleId: cycleId, classId: { notIn: ids } } });
      for (const s of input.seats) {
        await tx.admissionSeat.upsert({
          where: { admissionCycleId_classId: { admissionCycleId: cycleId, classId: s.classId } },
          create: { admissionCycleId: cycleId, ...s, createdBy: actor.userId },
          update: { seats: s.seats, updatedBy: actor.userId },
        });
      }
      await audit(tx, actor, { action: 'admission_seats.set', entityType: 'admission_cycle', entityId: cycleId, after: { seats: input.seats } });
      return { ok: true };
    });
  }

  async documentTypes(): Promise<DocumentTypeView[]> {
    return this.db.documentType.findMany({ orderBy: { name: 'asc' }, select: { id: true, key: true, name: true, appliesTo: true, required: true } });
  }

  async createDocumentType(input: In<typeof createDocumentTypeSchema>, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const d = await tx.documentType.create({ data: { ...input, classification: 'CONFIDENTIAL', createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'document_type.created', entityType: 'document_type', entityId: d.id, after: input });
        return d;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw errors.conflict('KEY_TAKEN', 'That document type already exists.');
      throw e;
    }
  }

  async list(q: In<typeof applicationQuerySchema>) {
    const rows = await this.db.application.findMany({
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { class: true },
    });
    const items = rows.slice(0, q.limit).map((a): ApplicationListItem => {
      const p = a.applicant as unknown as Applicant;
      return { id: a.id, applicationNo: a.applicationNo, applicantName: [p.firstName, p.lastName].filter(Boolean).join(' '), className: a.class.name, status: this.statusOf(a) };
    });
    return { items, nextCursor: rows.length > q.limit ? items.at(-1)!.id : null };
  }

  async get(id: string, auth: AuthContext): Promise<ApplicationView> {
    const a = await this.db.application.findUnique({
      where: { id },
      include: { class: true, documents: { include: { file: true } }, assessments: { orderBy: { scheduledAt: 'asc' } } },
    });
    if (!a) throw errors.notFound();
    const applicant = a.applicant as unknown as Applicant;
    const guardians = a.guardians as unknown as ApplicantGuardian[];
    const types = await this.db.documentType.findMany({ where: { appliesTo: 'STUDENT' }, orderBy: { name: 'asc' } });
    const state = new Map(a.documents.map((d) => [d.documentTypeId, d]));
    const matches: ApplicationView['guardianMatches'] = [];
    if (a.status !== 'REGISTERED' && auth.permissions.has('guardians.read')) {
      for (const [index, g] of guardians.entries()) {
        const found = await this.db.guardian.findMany({ where: { person: { primaryPhone: g.phone } }, include: { person: true }, take: 5 });
        for (const f of found) matches.push({ index, guardianId: f.id, name: [f.person.firstName, f.person.lastName].filter(Boolean).join(' ') });
      }
    }
    return {
      id, applicationNo: a.applicationNo, applicantName: [applicant.firstName, applicant.lastName].filter(Boolean).join(' '),
      className: a.class.name, status: this.statusOf(a), admissionCycleId: a.admissionCycleId, classId: a.classId,
      applicant, guardians, offerExpiresOn: a.offerExpiresOn ? day(a.offerExpiresOn) : null,
      decisionReason: a.decisionReason, studentId: a.studentId,
      documents: types.map((t) => ({ documentTypeId: t.id, name: t.name, required: t.required, verification: state.get(t.id)?.verification ?? 'PENDING', file: ((f) => (f ? { id: f.id, name: f.originalName, scan: f.scanStatus } : null))(state.get(t.id)?.file) })),
      assessments: a.assessments.map((x) => ({ id: x.id, kind: x.kind, scheduledAt: x.scheduledAt.toISOString(), score: x.score === null ? null : Number(x.score), remarks: x.remarks })),
      guardianMatches: matches,
    };
  }

  async create(input: In<typeof createApplicationSchema>, actor: Actor) {
    return this.db.$transaction((tx) => this.insert(tx, input, null, actor));
  }

  async convertEnquiry(enquiryId: string, cycleId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM enquiries WHERE id = ${enquiryId}::uuid FOR UPDATE`;
      const e = await tx.enquiry.findUnique({ where: { id: enquiryId } });
      if (!e) throw errors.notFound();
      if (e.status === 'APPLIED' || e.status === 'CLOSED_LOST') throw errors.rule('INVALID_TRANSITION', `An enquiry that is ${e.status} cannot become APPLIED.`);
      const created = await this.insert(tx, {
        admissionCycleId: cycleId, classId: e.classId, applicant: splitName(e.childName),
        guardians: [{ ...splitName(e.contactName), phone: e.contactPhone, relation: 'OTHER', ...(e.contactEmail ? { email: e.contactEmail } : {}) }],
      }, enquiryId, actor);
      await tx.enquiry.update({ where: { id: enquiryId }, data: { status: 'APPLIED', updatedBy: actor.userId } });
      return created;
    });
  }

  private async insert(tx: Tx, input: In<typeof createApplicationSchema>, enquiryId: string | null, actor: Actor) {
    if (!(await tx.admissionCycle.count({ where: { id: input.admissionCycleId } }))) throw errors.notFound();
    if (!(await tx.schoolClass.count({ where: { id: input.classId } }))) throw errors.notFound();
    const a = await tx.application.create({
      data: {
        applicationNo: await nextNumber(tx, 'application', this.clock.now()),
        admissionCycleId: input.admissionCycleId, classId: input.classId, enquiryId,
        applicant: input.applicant, guardians: input.guardians, createdBy: actor.userId,
      },
      select: { id: true, applicationNo: true, status: true },
    });
    await audit(tx, actor, { action: 'application.created', entityType: 'application', entityId: a.id, after: { applicationNo: a.applicationNo } });
    return a;
  }

  async transition(id: string, input: In<typeof applicationTransitionSchema>, auth: AuthContext, actor: Actor) {
    await this.db.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      if (a.status === 'OFFERED' && input.to === 'ACCEPTED' && this.statusOf(a) === 'EXPIRED') {
        throw errors.rule('OFFER_EXPIRED', 'This offer has passed its expiry date.');
      }
      if (!NEXT[this.statusOf(a)].includes(input.to)) throw errors.rule('INVALID_TRANSITION', `An application that is ${this.statusOf(a)} cannot become ${input.to}.`);
      if (!auth.permissions.has(DECISIONS.has(input.to) ? 'applications.approve' : 'applications.manage')) throw errors.forbidden();
      if ((input.to === 'REJECTED' || input.seatOverride) && !input.reason) throw errors.rule('REASON_REQUIRED', 'Give a reason for this decision.');

      if (input.to === 'SUBMITTED') {
        const cycle = await tx.admissionCycle.findUniqueOrThrow({ where: { id: a.admissionCycleId } });
        if (this.today() < day(cycle.opensOn) || this.today() > day(cycle.closesOn)) throw errors.rule('CYCLE_CLOSED', `${cycle.name} accepts applications from ${day(cycle.opensOn)} to ${day(cycle.closesOn)}.`);
      }
      if (input.to === 'OFFERED') {
        if (!input.offerExpiresOn || input.offerExpiresOn < this.today()) throw errors.rule('OFFER_EXPIRY_REQUIRED', 'Choose the date this offer is valid until.');
        if (input.seatOverride) {
          if (!auth.permissions.has('applications.seats.override')) throw errors.forbidden();
        } else {
          // Locking the seat row makes the count below safe against a second offer at the same moment.
          const [seat] = await tx.$queryRaw<{ seats: number }[]>`
            SELECT seats FROM admission_seats
            WHERE admission_cycle_id = ${a.admissionCycleId}::uuid AND class_id = ${a.classId}::uuid FOR UPDATE`;
          const taken = await tx.application.count({ where: { ...this.holdingSeat(a.admissionCycleId), classId: a.classId } });
          if (!seat || taken >= seat.seats) throw errors.conflict('SEATS_EXHAUSTED', 'There is no free seat in this class for this admission cycle.');
        }
      }
      await tx.application.update({
        where: { id },
        data: {
          status: input.to, updatedBy: actor.userId,
          ...(input.to === 'OFFERED' ? { offerExpiresOn: new Date(input.offerExpiresOn!) } : {}),
          ...(DECISIONS.has(input.to) ? { decisionBy: actor.userId, decisionReason: input.reason ?? null } : {}),
        },
      });
      await audit(tx, actor, {
        action: 'application.transitioned', entityType: 'application', entityId: id,
        before: { status: a.status }, after: { status: input.to, ...(input.seatOverride ? { seatOverride: true } : {}) },
        ...(input.reason ? { reason: input.reason } : {}),
      });
    });
    return this.get(id, auth);
  }

  async addAssessment(id: string, input: In<typeof createAssessmentSchema>, actor: Actor) {
    if (!(await this.db.application.count({ where: { id } }))) throw errors.notFound();
    return this.db.applicationAssessment.create({
      data: { applicationId: id, kind: input.kind, scheduledAt: new Date(input.scheduledAt), score: input.score ?? null, remarks: input.remarks ?? null, createdBy: actor.userId },
      select: { id: true },
    });
  }

  async verifyDocument(id: string, typeId: string, verification: In<typeof verifyDocumentSchema>['verification'], actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      if (a.status === 'REGISTERED') throw errors.rule('ALREADY_REGISTERED', 'This applicant is already a student.');
      if (!(await tx.documentType.count({ where: { id: typeId, appliesTo: 'STUDENT' } }))) throw errors.notFound();
      if (verification === 'VERIFIED' && (await tx.applicationDocument.count({ where: { applicationId: id, documentTypeId: typeId, file: { scanStatus: { not: 'CLEAN' } } } }))) {
        throw errors.rule('FILE_NOT_READY', 'The uploaded scan has not passed its virus check, so this document cannot be verified yet.');
      }
      await tx.applicationDocument.upsert({
        where: { applicationId_documentTypeId: { applicationId: id, documentTypeId: typeId } },
        create: { applicationId: id, documentTypeId: typeId, verification, createdBy: actor.userId },
        update: { verification, updatedBy: actor.userId },
      });
      await audit(tx, actor, { action: 'application.document_verification', entityType: 'application', entityId: id, after: { documentTypeId: typeId, verification } });
      return { verification };
    });
  }

  /** Creates the person, student, guardian links and consent record in one transaction (WF-01, step 9). */
  async register(id: string, input: In<typeof registerApplicationSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      if (a.status !== 'ACCEPTED') throw errors.rule('NOT_ACCEPTED', 'Only an accepted application can be registered.');
      const outstanding = await tx.documentType.findMany({
        where: { appliesTo: 'STUDENT', required: true, applicationDocuments: { none: { applicationId: id, verification: 'VERIFIED' } } },
        orderBy: { name: 'asc' },
      });
      if (outstanding.length) throw errors.rule('DOCUMENTS_OUTSTANDING', `These documents have not been verified yet: ${outstanding.map((t) => t.name).join(', ')}.`);

      const applicant = a.applicant as unknown as Applicant;
      const guardians = a.guardians as unknown as ApplicantGuardian[];
      const person = await tx.person.create({
        data: {
          firstName: applicant.firstName, lastName: applicant.lastName ?? null,
          dateOfBirth: applicant.dateOfBirth ? new Date(applicant.dateOfBirth) : null,
          gender: applicant.gender ?? 'UNDISCLOSED', createdBy: actor.userId,
        },
      });
      const admissionNo = await nextNumber(tx, 'admission', this.clock.now());
      const student = await tx.student.create({
        data: { personId: person.id, admissionNo, admittedOn: new Date(input.admittedOn), createdBy: actor.userId },
      });
      const linked = new Map(input.linkGuardians.map((l) => [l.index, l.guardianId]));
      let firstGuardian: string | null = null;
      for (const [index, g] of guardians.entries()) {
        let guardianId = linked.get(index);
        if (guardianId) {
          if (!(await tx.guardian.count({ where: { id: guardianId } }))) throw errors.notFound();
        } else {
          const gp = await tx.person.create({
            data: { firstName: g.firstName, lastName: g.lastName ?? null, primaryPhone: g.phone, email: g.email ?? null, createdBy: actor.userId },
          });
          guardianId = (await tx.guardian.create({ data: { personId: gp.id, createdBy: actor.userId } })).id;
        }
        firstGuardian ??= guardianId;
        await tx.studentGuardian.create({
          data: { studentId: student.id, guardianId, relation: g.relation, isPrimary: index === 0, createdBy: actor.userId },
        });
      }
      await tx.consent.create({
        data: {
          personId: person.id, givenByGuardianId: firstGuardian, purpose: 'STUDENT_RECORD',
          noticeVersion: input.consent.noticeVersion, method: input.consent.method, grantedAt: this.clock.now(), createdBy: actor.userId,
        },
      });
      await tx.application.update({ where: { id }, data: { status: 'REGISTERED', studentId: student.id, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'application.registered', entityType: 'application', entityId: id, after: { studentId: student.id, admissionNo } });
      return { studentId: student.id, admissionNo };
    });
  }

  private async lock(tx: Tx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM applications WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.application.findUnique({ where: { id } });
    if (!a) throw errors.notFound();
    return a;
  }
}
