import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, type OnModuleInit } from '@nestjs/common';
import {
  hireSchema, interviewSchema, interviewScoreSchema, jobApplicationSchema, jobChecksSchema, jobOpeningSchema, jobTransitionSchema, resumeSchema, staffDocumentSchema, verifySchema,
  type InterviewView, type JobApplicationView, type JobOpeningView, type StaffDocumentView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { JobApplicationStatus } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Approvals } from '../finance/approvals.js';
import { FilesService } from '../files/application/files.service.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { StaffService } from '../staff/staff.service.js';
import { fullName, isoDay, list, myEmployee } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;
type To = In<typeof jobTransitionSchema>['to'];

const FROM: Record<To, readonly JobApplicationStatus[]> = {
  SHORTLISTED: ['RECEIVED'],
  INTERVIEW: ['SHORTLISTED'],
  DEMO: ['INTERVIEW'],
  ACCEPTED: ['OFFERED'],
  REJECTED: ['RECEIVED', 'SHORTLISTED', 'INTERVIEW', 'DEMO'],
  WITHDRAWN: ['RECEIVED', 'SHORTLISTED', 'INTERVIEW', 'DEMO', 'OFFERED', 'ACCEPTED'],
};

@Injectable()
export class Recruitment implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly approvals: Approvals,
    private readonly staff: StaffService,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    // The staff member the document is about can open it, besides the people who manage staff documents.
    this.files.registerOwner('staff_document', async (id, auth) => {
      if (auth.permissions.has('staff_documents.manage')) return true;
      return (await this.db.staffDocument.count({ where: { id, employee: { personId: auth.personId } } })) > 0;
    });
    // Only the people who run hiring can open a candidate's CV.
    this.files.registerOwner('job_application', async (_id, auth) => auth.permissions.has('recruitment.manage'));
    this.approvals.register('JOB_OFFER', {
      approve: async (tx, c) => void (await tx.jobApplication.update({ where: { id: c.entityId }, data: { status: 'OFFERED', updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.jobApplication.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
  }

  async openings(): Promise<JobOpeningView[]> {
    const rows = await this.db.jobOpening.findMany({ orderBy: { id: 'desc' }, include: { department: true } });
    return rows.map((o) => ({ id: o.id, title: o.title, department: o.department.name, positions: o.positions, status: o.status }));
  }

  async createOpening(input: In<typeof jobOpeningSchema>, actor: Actor) {
    if (!(await this.db.department.count({ where: { id: input.departmentId } }))) throw errors.notFound();
    return this.db.jobOpening.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
  }

  async applications(): Promise<JobApplicationView[]> {
    const rows = await this.db.jobApplication.findMany({ orderBy: { id: 'desc' }, take: 500, include: { opening: true, resumeFile: true } });
    return rows.map((a) => ({ id: a.id, opening: a.opening.title, departmentId: a.opening.departmentId, name: fullName(a), status: a.status, policeVerified: a.policeVerified, qualificationsVerified: a.qualificationsVerified, resume: a.resumeFile ? { id: a.resumeFile.id, name: a.resumeFile.originalName, scan: a.resumeFile.scanStatus } : null }));
  }

  async apply(input: In<typeof jobApplicationSchema>, actor: Actor) {
    if (!(await this.db.jobOpening.count({ where: { id: input.openingId, status: 'OPEN' } }))) throw errors.notFound();
    return this.db.jobApplication.create({ data: { openingId: input.openingId, firstName: input.firstName, lastName: input.lastName ?? null, email: input.email ?? null, phone: input.phone ?? null, createdBy: actor.userId }, select: { id: true } });
  }

  /** The CV. A new one replaces the old; the old file stays with the application's history, not on it. */
  async attachResume(id: string, fileId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.jobApplication.count({ where: { id } }))) throw errors.notFound();
      await this.files.attach(tx, fileId, { type: 'job_application', id, classification: 'RESTRICTED' }, actor);
      await tx.jobApplication.update({ where: { id }, data: { resumeFileId: fileId, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'job_application.resume_attached', entityType: 'job_application', entityId: id });
      return { id };
    });
  }

  async interviews(applicationId: string): Promise<InterviewView[]> {
    if (!(await this.db.jobApplication.count({ where: { id: applicationId } }))) throw errors.notFound();
    const rows = await this.db.interview.findMany({ where: { applicationId }, orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }] });
    return rows.map((i) => ({ id: i.id, scheduledAt: i.scheduledAt.toISOString(), panel: i.panel, score: i.score, outcome: i.outcome as InterviewView['outcome'] }));
  }

  async scheduleInterview(applicationId: string, input: In<typeof interviewSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const a = await tx.jobApplication.findUnique({ where: { id: applicationId }, select: { status: true } });
      if (!a) throw errors.notFound();
      if (a.status !== 'INTERVIEW') throw errors.rule('INVALID_TRANSITION', 'An interview can be set up once the candidate has been moved to the interview stage.');
      const row = await tx.interview.create({ data: { applicationId, scheduledAt: new Date(input.scheduledAt), panel: input.panel, createdBy: actor.userId }, select: { id: true } });
      await audit(tx, actor, { action: 'interview.scheduled', entityType: 'interview', entityId: row.id });
      return row;
    });
  }

  /** A score is for an interview that has happened. Correcting it later is allowed, and every version is in the audit trail. */
  async scoreInterview(id: string, input: In<typeof interviewScoreSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const i = await tx.interview.findUnique({ where: { id }, select: { scheduledAt: true, score: true, outcome: true } });
      if (!i) throw errors.notFound();
      if (i.scheduledAt.getTime() > this.clock.now().getTime()) throw errors.rule('INTERVIEW_NOT_HELD', 'An interview can be scored once it has taken place.');
      await tx.interview.update({ where: { id }, data: { score: input.score, outcome: input.outcome, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'interview.scored', entityType: 'interview', entityId: id, before: { score: i.score, outcome: i.outcome }, after: input });
      return { id, ...input };
    });
  }

  async move(id: string, to: To, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.jobApplication.updateMany({ where: { id, status: { in: [...FROM[to]] } }, data: { status: to, updatedBy: actor.userId } });
      if (r.count === 0) {
        const a = await tx.jobApplication.findUnique({ where: { id }, select: { status: true } });
        if (!a) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', `An application that is ${a.status} cannot become ${to}.`);
      }
      await audit(tx, actor, { action: `job_application.${to.toLowerCase()}`, entityType: 'job_application', entityId: id });
      return { id, status: to };
    });
  }

  async offer(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.jobApplication.updateMany({ where: { id, status: { in: ['INTERVIEW', 'DEMO'] } }, data: { status: 'OFFER_PENDING', updatedBy: actor.userId } });
      const a = await tx.jobApplication.findUnique({ where: { id }, include: { opening: true } });
      if (!a) throw errors.notFound();
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'An offer can be proposed after the interview.');
      await this.approvals.submit(tx, { process: 'JOB_OFFER', entityType: 'job_application', entityId: id, summary: `Offer for ${a.opening.title} to ${fullName(a)}`, actor });
      return { id, status: 'OFFER_PENDING' as const };
    });
  }

  async checks(id: string, input: In<typeof jobChecksSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.jobApplication.updateMany({ where: { id, status: { notIn: ['HIRED', 'REJECTED', 'WITHDRAWN'] } }, data: { ...input, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'job_application.checks', entityType: 'job_application', entityId: id, after: input });
      return { id };
    });
  }

  async hire(id: string, input: In<typeof hireSchema>, actor: Actor) {
    const a = await this.db.jobApplication.findUnique({ where: { id }, include: { opening: true } });
    if (!a) throw errors.notFound();
    if (a.status !== 'ACCEPTED') throw errors.rule('INVALID_TRANSITION', 'Somebody can be hired once they have accepted the offer.');
    if (!a.policeVerified || !a.qualificationsVerified) throw errors.rule('CHECKS_INCOMPLETE', 'Police verification and qualifications have to be checked before hiring.');
    // Claimed first, so two clicks cannot create two staff records.
    const claimed = await this.db.jobApplication.updateMany({ where: { id, status: 'ACCEPTED' }, data: { status: 'HIRED', updatedBy: actor.userId } });
    if (claimed.count === 0) throw errors.rule('INVALID_TRANSITION', 'This person has already been hired.');
    try {
      const employee = await this.staff.createEmployee({ ...input, firstName: a.firstName, lastName: a.lastName ?? undefined, departmentId: a.opening.departmentId } as Parameters<StaffService['createEmployee']>[0], actor);
      const row = await this.db.employee.findUniqueOrThrow({ where: { id: employee.id }, select: { personId: true } });
      if (a.email || a.phone) await this.db.person.update({ where: { id: row.personId }, data: { email: a.email, primaryPhone: a.phone } });
      await this.db.jobApplication.update({ where: { id }, data: { employeeId: employee.id } });
      return { employeeId: employee.id };
    } catch (e) {
      await this.db.jobApplication.update({ where: { id }, data: { status: 'ACCEPTED' } });
      throw e;
    }
  }

  // ---- staff documents

  private async documentViews(where: object): Promise<StaffDocumentView[]> {
    const rows = await this.db.staffDocument.findMany({ where, orderBy: [{ expiresOn: 'asc' }, { id: 'asc' }], include: { file: true, employee: { include: { person: true } } } });
    return rows.map((d) => ({ id: d.id, employee: fullName(d.employee.person), kind: d.kind, reference: d.reference, expiresOn: d.expiresOn ? isoDay(d.expiresOn) : null, status: d.status, file: d.file ? { id: d.file.id, name: d.file.originalName, scan: d.file.scanStatus } : null }));
  }

  documents(employeeId: string) {
    return this.documentViews({ employeeId });
  }

  /** Only the documents of the caller. A person who is not on the staff list has none to see. */
  async mine(personId: string) {
    const me = await myEmployee(this.db, personId);
    return this.documentViews({ employeeId: me.id });
  }

  expiring() {
    const today = Date.parse(istDate(this.clock.now()));
    return this.documentViews({ status: { not: 'REJECTED' }, expiresOn: { lte: new Date(today + 30 * 86_400_000) }, employee: { status: { in: ['ACTIVE', 'ON_NOTICE'] } } });
  }

  async addDocument(employeeId: string, input: In<typeof staffDocumentSchema>, actor: Actor) {
    if (!(await this.db.employee.count({ where: { id: employeeId } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const data = { employeeId, kind: input.kind, reference: input.reference ?? null, expiresOn: input.expiresOn ? new Date(input.expiresOn) : null, createdBy: actor.userId };
      const doc = await tx.staffDocument.create({ data, select: { id: true } });
      if (input.fileId) {
        await this.files.attach(tx, input.fileId, { type: 'staff_document', id: doc.id, classification: 'RESTRICTED' }, actor);
        await tx.staffDocument.update({ where: { id: doc.id }, data: { fileId: input.fileId } });
      }
      return doc;
    });
  }

  async decideDocument(id: string, verified: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const status = verified ? 'VERIFIED' as const : 'REJECTED' as const;
      if (verified && (await tx.staffDocument.count({ where: { id, file: { scanStatus: { not: 'CLEAN' } } } }))) {
        throw errors.rule('FILE_NOT_READY', 'This file has not passed its virus check, so it cannot be verified.');
      }
      const r = await tx.staffDocument.updateMany({ where: { id }, data: { status, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: `staff_document.${status.toLowerCase()}`, entityType: 'staff_document', entityId: id });
      return { id, status };
    });
  }
}

@Controller()
export class RecruitmentController {
  constructor(private readonly recruitment: Recruitment) {}

  @RequirePermission('recruitment.manage')
  @Get('job-openings')
  async openings() {
    return list(await this.recruitment.openings());
  }

  @RequirePermission('recruitment.manage')
  @Post('job-openings')
  createOpening(@Body(new Valid(jobOpeningSchema)) b: In<typeof jobOpeningSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.createOpening(b, actor);
  }

  @RequirePermission('recruitment.manage')
  @Get('job-applications')
  async applications() {
    return list(await this.recruitment.applications());
  }

  @RequirePermission('recruitment.manage')
  @Post('job-applications')
  apply(@Body(new Valid(jobApplicationSchema)) b: In<typeof jobApplicationSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.apply(b, actor);
  }

  @RequirePermission('recruitment.manage')
  @Post('job-applications/:id/transitions')
  @HttpCode(200)
  move(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(jobTransitionSchema)) b: In<typeof jobTransitionSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.move(id, b.to, actor);
  }

  @RequirePermission('recruitment.manage')
  @Post('job-applications/:id/offer')
  @HttpCode(200)
  offer(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.recruitment.offer(id, actor);
  }

  @RequirePermission('recruitment.manage')
  @Post('job-applications/:id/resume')
  @HttpCode(201)
  resume(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(resumeSchema)) b: In<typeof resumeSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.attachResume(id, b.fileId, actor);
  }

  @RequirePermission('recruitment.manage')
  @Get('job-applications/:id/interviews')
  async interviews(@Param('id', ParseUUIDPipe) id: string) {
    return list(await this.recruitment.interviews(id));
  }

  @RequirePermission('recruitment.manage')
  @Post('job-applications/:id/interviews')
  scheduleInterview(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(interviewSchema)) b: In<typeof interviewSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.scheduleInterview(id, b, actor);
  }

  @RequirePermission('recruitment.manage')
  @Post('interviews/:id/score')
  @HttpCode(200)
  scoreInterview(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(interviewScoreSchema)) b: In<typeof interviewScoreSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.scoreInterview(id, b, actor);
  }

  @RequirePermission('recruitment.manage')
  @Put('job-applications/:id/checks')
  checks(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(jobChecksSchema)) b: In<typeof jobChecksSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.checks(id, b, actor);
  }

  @RequirePermission('recruitment.manage')
  @Post('job-applications/:id/hire')
  hire(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(hireSchema)) b: In<typeof hireSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.hire(id, b, actor);
  }

  @Authenticated()
  @Get('me/documents')
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.recruitment.mine(ctx.personId));
  }

  @RequirePermission('staff_documents.manage')
  @Get('employees/:id/documents')
  async documents(@Param('id', ParseUUIDPipe) id: string) {
    return list(await this.recruitment.documents(id));
  }

  @RequirePermission('staff_documents.manage')
  @Post('employees/:id/documents')
  addDocument(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(staffDocumentSchema)) b: In<typeof staffDocumentSchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.addDocument(id, b, actor);
  }

  @RequirePermission('staff_documents.manage')
  @Get('staff-documents/expiring')
  async expiring() {
    return list(await this.recruitment.expiring());
  }

  @RequirePermission('staff_documents.manage')
  @Post('staff-documents/:id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(verifySchema)) b: In<typeof verifySchema>, @CurrentActor() actor: Actor) {
    return this.recruitment.decideDocument(id, b.verified, actor);
  }
}
