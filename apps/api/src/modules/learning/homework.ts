import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  attachFileSchema, evaluateSchema, homeworkSchema, materialSchema, publishMaterialSchema, returnSchema, studentQuery, submitHomeworkSchema, tickSchema,
  type AttachedFileView, type AttentionRow, type ChildHomework, type HomeworkMatrixRow, type HomeworkView, type StudyMaterialView, type TeachingPair,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import { guardianOrSelf } from '../../common/student-access.js';
import { audit } from '../audit/index.js';
import { FilesService } from '../files/application/files.service.js';
import { today } from '../iam/application/access.service.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { SETTINGS } from '../platform/application/settings.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const scopes = ['ALL', 'ASSIGNED'] as const;
type Permission = 'homework.read' | 'homework.manage' | 'materials.manage' | 'analytics.academic.read';
const fullName = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(' ');
const joinNames = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const HOMEWORK_FILE = 'homework';
const MATERIAL_FILE = 'study_material';

@Injectable()
export class HomeworkService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly attendance: AttendanceService,
    private readonly files: FilesService,
  ) {}

  onModuleInit() {
    this.files.registerOwner(HOMEWORK_FILE, async (id, auth) => {
      const h = await this.db.homework.findUnique({ where: { id } });
      if (!h) return false;
      if (auth.permissions.has('homework.read')) return true;
      if (await this.db.teachingAssignment.count({ where: { ...this.teaching(auth.personId, h.subjectId), sectionId: h.sectionId } })) return true;
      if (h.status !== 'PUBLISHED' && h.status !== 'CLOSED') return false;
      return (await this.db.enrollment.count({ where: { sectionId: h.sectionId, status: 'ACTIVE', student: { OR: [{ personId: auth.personId }, { guardians: { some: { portalAccess: true, guardian: { personId: auth.personId } } } }] } } })) > 0;
    });
    this.files.registerOwner(MATERIAL_FILE, async (id, auth) => {
      const m = await this.db.studyMaterial.findUnique({ where: { id } });
      if (!m) return false;
      if (auth.permissions.has('materials.manage') || m.createdBy === auth.userId) return true;
      if (!m.published) return false;
      return (await this.db.enrollment.count({
        where: { status: 'ACTIVE', section: { classId: m.classId, ...(m.sectionId ? { id: m.sectionId } : {}) }, student: { OR: [{ personId: auth.personId }, { guardians: { some: { portalAccess: true, guardian: { personId: auth.personId } } } }] } },
      })) > 0;
    });
  }

  /** Files by owner, newest last. Parents are shown only what has passed the virus check. */
  private async filesOf(type: string, ids: string[], cleanOnly: boolean): Promise<Map<string, AttachedFileView[]>> {
    const out = new Map<string, AttachedFileView[]>();
    if (ids.length === 0) return out;
    const rows = await this.db.file.findMany({ where: { ownerType: type, ownerId: { in: ids }, ...(cleanOnly ? { scanStatus: 'CLEAN' } : {}) }, orderBy: { linkedAt: 'asc' } });
    for (const f of rows) out.set(f.ownerId!, [...(out.get(f.ownerId!) ?? []), { id: f.id, name: f.originalName, scan: f.scanStatus }]);
    return out;
  }

  async homeworkFiles(id: string, auth: AuthContext): Promise<AttachedFileView[]> {
    await this.load(id, auth, 'homework.read');
    return (await this.filesOf(HOMEWORK_FILE, [id], false)).get(id) ?? [];
  }

  async attachToHomework(id: string, fileId: string, auth: AuthContext, actor: Actor) {
    await this.load(id, auth, 'homework.manage');
    return this.db.$transaction(async (tx) => {
      await this.files.attach(tx, fileId, { type: HOMEWORK_FILE, id, classification: 'CONFIDENTIAL' }, actor);
      await audit(tx, actor, { action: 'homework.file_attached', entityType: 'homework', entityId: id });
      return { fileId };
    });
  }

  private async ownMaterial(id: string, auth: AuthContext) {
    const m = await this.db.studyMaterial.findFirst({ where: { id, ...(auth.permissions.has('materials.manage') ? {} : { createdBy: auth.userId }) }, select: { id: true } });
    if (!m) throw errors.notFound();
  }

  async materialFiles(id: string, auth: AuthContext): Promise<AttachedFileView[]> {
    await this.ownMaterial(id, auth);
    return (await this.filesOf(MATERIAL_FILE, [id], false)).get(id) ?? [];
  }

  async attachToMaterial(id: string, fileId: string, auth: AuthContext, actor: Actor) {
    await this.ownMaterial(id, auth);
    return this.db.$transaction(async (tx) => {
      await this.files.attach(tx, fileId, { type: MATERIAL_FILE, id, classification: 'CONFIDENTIAL' }, actor);
      await audit(tx, actor, { action: 'study_material.file_attached', entityType: 'study_material', entityId: id });
      return { fileId };
    });
  }

  private teaching(personId: string, subjectId?: string): Prisma.TeachingAssignmentWhereInput {
    const now = today(this.clock);
    return {
      ...(subjectId ? { subjectId } : {}),
      employee: { personId, status: { in: ['ACTIVE', 'ON_NOTICE'] }, category: 'TEACHING' },
      validFrom: { lte: now },
      OR: [{ validUntil: null }, { validUntil: { gte: now } }],
    };
  }

  /** Throws 404 unless the caller holds the permission school-wide or teaches this subject to this section today. */
  private async assertTeaches(auth: AuthContext, permission: Permission, target: { sectionId: string; subjectId: string }) {
    if (auth.permissions.has(permission)) return;
    const found = await this.db.teachingAssignment.count({ where: { ...this.teaching(auth.personId, target.subjectId), sectionId: target.sectionId } });
    if (!found) throw errors.notFound();
  }

  private async load(id: string, auth: AuthContext, permission: Permission) {
    const h = await this.db.homework.findUnique({ where: { id } });
    if (!h) throw errors.notFound();
    await this.assertTeaches(auth, permission, h);
    return h;
  }

  async create(input: In<typeof homeworkSchema>, auth: AuthContext, actor: Actor) {
    const [section, subject] = [await this.db.section.count({ where: { id: input.sectionId } }), await this.db.subject.count({ where: { id: input.subjectId } })];
    if (!section || !subject) throw errors.notFound();
    await this.assertTeaches(auth, 'homework.manage', input);
    return this.db.homework.create({
      data: { ...input, maxMarks: input.maxMarks ?? null, dueAt: new Date(input.dueAt), createdBy: actor.userId },
      select: { id: true },
    });
  }

  async all(auth: AuthContext): Promise<HomeworkView[]> {
    let where: Prisma.HomeworkWhereInput = {};
    if (!auth.permissions.has('homework.read')) {
      const mine = await this.db.teachingAssignment.findMany({ where: this.teaching(auth.personId), select: { sectionId: true, subjectId: true } });
      if (mine.length === 0) return [];
      where = { OR: mine };
    }
    const rows = await this.db.homework.findMany({ where, orderBy: { id: 'desc' }, take: 300, include: { subject: true, section: { include: { class: true } } } });
    return rows.map((h) => ({ id: h.id, title: h.title, instructions: h.instructions, subject: h.subject.name, class: h.section.class.name, section: h.section.name, dueAt: h.dueAt.toISOString(), maxMarks: h.maxMarks, allowLate: h.allowLate, online: h.online, status: h.status }));
  }

  async move(id: string, to: 'PUBLISHED' | 'CLOSED', auth: AuthContext, actor: Actor) {
    const h = await this.load(id, auth, 'homework.manage');
    if (to === 'PUBLISHED' && h.dueAt <= this.clock.now()) throw errors.rule('DUE_DATE_PASSED', 'Choose a due date and time that are still to come.');
    return this.db.$transaction(async (tx) => {
      const r = await tx.homework.updateMany({ where: { id, status: to === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED' }, data: { status: to, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', `Homework that is ${h.status} cannot become ${to}.`);
      await audit(tx, actor, { action: `homework.${to.toLowerCase()}`, entityType: 'homework', entityId: id });
      return { id, status: to };
    });
  }

  async matrix(id: string, auth: AuthContext): Promise<HomeworkMatrixRow[]> {
    const h = await this.load(id, auth, 'homework.read');
    const rows = await this.db.enrollment.findMany({
      where: { sectionId: h.sectionId, status: 'ACTIVE', student: { status: 'ACTIVE' } },
      include: { student: { include: { person: true } }, submissions: { where: { homeworkId: id }, orderBy: { attempt: 'desc' }, take: 1 } },
      orderBy: [{ student: { person: { firstName: 'asc' } } }, { id: 'asc' }],
    });
    return rows.map((e) => {
      const x = e.submissions[0];
      return {
        enrollmentId: e.id, firstName: e.student.person.firstName, lastName: e.student.person.lastName,
        submission: x ? { id: x.id, attempt: x.attempt, text: x.text, late: x.isLate, status: x.status, marks: x.marks, feedback: x.feedback } : null,
      };
    });
  }

  async decide(submissionId: string, status: 'EVALUATED' | 'RETURNED', input: { marks?: number | undefined; feedback?: string | undefined }, auth: AuthContext) {
    const x = await this.db.homeworkSubmission.findUnique({ where: { id: submissionId }, include: { homework: true } });
    if (!x) throw errors.notFound();
    await this.assertTeaches(auth, 'homework.manage', x.homework);
    if (input.marks !== undefined && x.homework.maxMarks !== null && input.marks > x.homework.maxMarks) throw errors.rule('MARKS_OVER_MAXIMUM', `This homework is out of ${x.homework.maxMarks}.`);
    const from = status === 'RETURNED' ? (['SUBMITTED'] as const) : (['SUBMITTED', 'EVALUATED'] as const);
    const r = await this.db.homeworkSubmission.updateMany({
      where: { id: submissionId, status: { in: [...from] } },
      data: { status, marks: status === 'EVALUATED' ? (input.marks ?? null) : null, feedback: input.feedback ?? null, evaluatedBy: auth.userId, evaluatedAt: this.clock.now() },
    });
    if (r.count === 0) throw errors.rule('INVALID_TRANSITION', `A submission that is ${x.status} cannot be ${status.toLowerCase()}.`);
    return { id: submissionId, status };
  }

  async tick(id: string, input: In<typeof tickSchema>, auth: AuthContext) {
    const h = await this.load(id, auth, 'homework.manage');
    if (!(await this.db.enrollment.count({ where: { id: input.enrollmentId, sectionId: h.sectionId, status: 'ACTIVE' } }))) throw errors.notFound();
    if (input.marks !== undefined && h.maxMarks !== null && input.marks > h.maxMarks) throw errors.rule('MARKS_OVER_MAXIMUM', `This homework is out of ${h.maxMarks}.`);
    const now = this.clock.now();
    const value = { status: 'EVALUATED' as const, marks: input.marks ?? null, feedback: input.feedback ?? null, evaluatedBy: auth.userId, evaluatedAt: now };
    await this.db.homeworkSubmission.upsert({
      where: { homeworkId_enrollmentId_attempt: { homeworkId: id, enrollmentId: input.enrollmentId, attempt: 1 } },
      create: { homeworkId: id, enrollmentId: input.enrollmentId, attempt: 1, submittedAt: now, submittedBy: auth.userId, ...value },
      update: value,
    });
    return { ok: true };
  }

  async myTeaching(personId: string): Promise<TeachingPair[]> {
    const rows = await this.db.teachingAssignment.findMany({
      where: this.teaching(personId),
      include: { subject: true, section: { include: { class: true } } },
      orderBy: [{ section: { class: { level: 'asc' } } }, { section: { name: 'asc' } }, { subject: { name: 'asc' } }],
    });
    return rows.map((a) => ({ sectionId: a.sectionId, classId: a.section.classId, class: a.section.class.name, section: a.section.name, subjectId: a.subjectId, subject: a.subject.name }));
  }

  // ---- parents

  private async linked(personId: string, studentId: string) {
    if (!(await guardianOrSelf(this.db, personId, studentId))) throw errors.notFound();
  }

  async forChild(personId: string, studentId: string): Promise<ChildHomework[]> {
    await this.linked(personId, studentId);
    const e = await this.db.enrollment.findFirst({ where: { studentId, status: 'ACTIVE' }, orderBy: { joinedOn: 'desc' } });
    if (!e) return [];
    const rows = await this.db.homework.findMany({
      where: { sectionId: e.sectionId, status: { in: ['PUBLISHED', 'CLOSED'] } },
      orderBy: { dueAt: 'desc' },
      take: 100,
      include: { subject: true, submissions: { where: { enrollmentId: e.id }, orderBy: { attempt: 'desc' }, take: 1 } },
    });
    const attached = await this.filesOf(HOMEWORK_FILE, rows.map((h) => h.id), true);
    return rows.map((h) => {
      const x = h.submissions[0];
      return { id: h.id, title: h.title, instructions: h.instructions, subject: h.subject.name, dueAt: h.dueAt.toISOString(), online: h.online, maxMarks: h.maxMarks, state: x?.status ?? 'PENDING', marks: x?.marks ?? null, feedback: x?.feedback ?? null, files: attached.get(h.id) ?? [] };
    });
  }

  async submit(id: string, input: In<typeof submitHomeworkSchema>, auth: AuthContext): Promise<{ attempt: number; late: boolean }> {
    await this.linked(auth.personId, input.student);
    const e = await this.db.enrollment.findFirst({ where: { studentId: input.student, status: 'ACTIVE', section: { homework: { some: { id } } } } });
    if (!e) throw errors.notFound();
    const h = await this.db.homework.findUniqueOrThrow({ where: { id } });
    if (h.status === 'DRAFT') throw errors.notFound();
    if (!h.online) throw errors.rule('NOT_ONLINE', 'This homework is done in the notebook and is not handed in online.');
    if (h.status !== 'PUBLISHED') throw errors.rule('DEADLINE_PASSED', 'This homework is closed.');
    // The server's clock decides, whatever time the phone thinks it is.
    const now = this.clock.now();
    const late = now > h.dueAt;
    if (late && !h.allowLate) throw errors.rule('DEADLINE_PASSED', 'The time for handing in this homework has passed.');
    const last = await this.db.homeworkSubmission.findFirst({ where: { homeworkId: id, enrollmentId: e.id }, orderBy: { attempt: 'desc' } });
    if (last && last.status !== 'RETURNED') throw errors.rule('ALREADY_SUBMITTED', 'This homework has already been handed in.');
    const attempt = (last?.attempt ?? 0) + 1;
    try {
      await this.db.homeworkSubmission.create({ data: { homeworkId: id, enrollmentId: e.id, attempt, text: input.text, submittedAt: now, submittedBy: auth.userId, isLate: late } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw errors.rule('ALREADY_SUBMITTED', 'This homework has already been handed in.');
      throw err;
    }
    return { attempt, late };
  }

  // ---- study material

  async share(input: In<typeof materialSchema>, auth: AuthContext, actor: Actor) {
    if (input.sectionId && !(await this.db.section.count({ where: { id: input.sectionId, classId: input.classId } }))) throw errors.notFound();
    if (!(await this.db.schoolClass.count({ where: { id: input.classId } })) || !(await this.db.subject.count({ where: { id: input.subjectId } }))) throw errors.notFound();
    if (!auth.permissions.has('materials.manage')) {
      const teaches = await this.db.teachingAssignment.count({
        where: { ...this.teaching(auth.personId, input.subjectId), section: { classId: input.classId, ...(input.sectionId ? { id: input.sectionId } : {}) } },
      });
      if (!teaches) throw errors.notFound();
    }
    return this.db.studyMaterial.create({ data: { ...input, url: input.url ?? '', sectionId: input.sectionId ?? null, createdBy: actor.userId }, select: { id: true } });
  }

  async materials(auth: AuthContext): Promise<StudyMaterialView[]> {
    const rows = await this.db.studyMaterial.findMany({
      where: auth.permissions.has('materials.manage') ? {} : { createdBy: auth.userId },
      orderBy: { id: 'desc' },
      take: 300,
      include: { class: true, section: true, subject: true },
    });
    const attached = await this.filesOf(MATERIAL_FILE, rows.map((m) => m.id), false);
    return rows.map((m) => ({ id: m.id, title: m.title, url: m.url, kind: m.kind, subject: m.subject.name, class: m.class.name, section: m.section?.name ?? null, published: m.published, files: attached.get(m.id) ?? [] }));
  }

  async setPublished(id: string, published: boolean, auth: AuthContext) {
    const r = await this.db.studyMaterial.updateMany({
      where: { id, ...(auth.permissions.has('materials.manage') ? {} : { createdBy: auth.userId }) },
      data: { published, updatedBy: auth.userId },
    });
    if (r.count === 0) throw errors.notFound();
    return { id, published };
  }

  async materialsForChild(personId: string, studentId: string): Promise<StudyMaterialView[]> {
    await this.linked(personId, studentId);
    const e = await this.db.enrollment.findFirst({ where: { studentId, status: 'ACTIVE' }, orderBy: { joinedOn: 'desc' }, include: { section: true } });
    if (!e) return [];
    const rows = await this.db.studyMaterial.findMany({
      where: { published: true, classId: e.section.classId, OR: [{ sectionId: null }, { sectionId: e.sectionId }] },
      orderBy: { id: 'desc' },
      include: { class: true, section: true, subject: true },
    });
    const attached = await this.filesOf(MATERIAL_FILE, rows.map((m) => m.id), true);
    return rows.map((m) => ({ id: m.id, title: m.title, url: m.url, kind: m.kind, subject: m.subject.name, class: m.class.name, section: m.section?.name ?? null, published: true, files: attached.get(m.id) ?? [] }));
  }

  // ---- students who need attention

  async attention(auth: AuthContext): Promise<AttentionRow[]> {
    const now = today(this.clock);
    const enrollments = await this.db.enrollment.findMany({
      where: {
        status: 'ACTIVE',
        student: { status: 'ACTIVE' },
        academicYear: { startsOn: { lte: now }, endsOn: { gte: now }, status: { not: 'CLOSED' } },
        ...(auth.permissions.has('analytics.academic.read') ? {} : { section: { assignments: { some: this.teaching(auth.personId) } } }),
      },
      include: {
        student: { include: { person: true } },
        section: { include: { class: true } },
        reportCards: { where: { status: { in: ['APPROVED', 'PUBLISHED'] } }, orderBy: { id: 'desc' }, take: 1 },
      },
      orderBy: [{ section: { class: { level: 'asc' } } }, { student: { person: { firstName: 'asc' } } }],
    });
    const def = SETTINGS['attendance.minimumPercent'];
    const stored = await this.db.setting.findUnique({ where: { key: 'attendance.minimumPercent' } });
    const parsed = def.schema.safeParse(stored?.value);
    const minimum = parsed.success ? parsed.data : def.default;

    const out: AttentionRow[] = [];
    for (const e of enrollments) {
      const reasons: string[] = [];
      // Only days with a submitted register: a class whose attendance is not being taken is an office problem, not the child's.
      if (await this.db.attendanceRecord.count({ where: { enrollmentId: e.id, register: { submittedAt: { not: null }, voidedAt: null } } })) {
        const h = await this.attendance.historyOf(e.studentId, e.academicYearId);
        const recorded = h.workingDays - h.unrecordedDays;
        const attended = h.counts.PRESENT + h.counts.LATE + h.counts.HALF_DAY * 0.5;
        const pct = recorded > 0 ? Math.round((attended / recorded) * 100) : null;
        if (pct !== null && pct < minimum) reasons.push(`Attendance is ${pct}%, below the school minimum of ${minimum}%.`);
      }
      const snapshot = e.reportCards[0]?.snapshot as { subjects?: { name: string; pass: boolean }[] } | undefined;
      const failed = (snapshot?.subjects ?? []).filter((x) => !x.pass).map((x) => x.name);
      if (failed.length >= 2) reasons.push(`Did not pass ${joinNames(failed)} on the latest report card.`);
      if (reasons.length) out.push({ studentId: e.studentId, student: fullName(e.student.person), class: e.section.class.name, section: e.section.name, reasons });
    }
    return out;
  }
}

@Controller()
export class HomeworkController {
  constructor(private readonly homework: HomeworkService) {}

  /** ASSIGNED callers are limited by the service to the subject and sections they teach. */
  @RequirePermission('homework.manage', { scopes })
  @Post('homework')
  create(@Body(new Valid(homeworkSchema)) b: In<typeof homeworkSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.homework.create(b, ctx, actor);
  }

  @RequirePermission('homework.read', { scopes })
  @Get('homework')
  async all(@Auth() ctx: AuthContext) {
    return list(await this.homework.all(ctx));
  }

  @RequirePermission('homework.manage', { scopes })
  @Post('homework/:id/publish')
  @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.homework.move(id, 'PUBLISHED', ctx, actor);
  }

  @RequirePermission('homework.manage', { scopes })
  @Post('homework/:id/close')
  @HttpCode(200)
  close(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.homework.move(id, 'CLOSED', ctx, actor);
  }

  @RequirePermission('homework.read', { scopes })
  @Get('homework/:id/matrix')
  async matrix(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.homework.matrix(id, ctx));
  }

  @RequirePermission('homework.manage', { scopes })
  @Post('homework/:id/tick')
  @HttpCode(200)
  tick(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(tickSchema)) b: In<typeof tickSchema>, @Auth() ctx: AuthContext) {
    return this.homework.tick(id, b, ctx);
  }

  @RequirePermission('homework.manage', { scopes })
  @Post('homework-submissions/:id/evaluate')
  @HttpCode(200)
  evaluate(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(evaluateSchema)) b: In<typeof evaluateSchema>, @Auth() ctx: AuthContext) {
    return this.homework.decide(id, 'EVALUATED', b, ctx);
  }

  @RequirePermission('homework.manage', { scopes })
  @Post('homework-submissions/:id/return')
  @HttpCode(200)
  sendBack(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(returnSchema)) b: In<typeof returnSchema>, @Auth() ctx: AuthContext) {
    return this.homework.decide(id, 'RETURNED', b, ctx);
  }

  @RequirePermission('homework.read', { scopes })
  @Get('homework/:id/files')
  async homeworkFiles(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.homework.homeworkFiles(id, ctx));
  }

  @RequirePermission('homework.manage', { scopes })
  @Post('homework/:id/files')
  attachHomework(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(attachFileSchema)) b: In<typeof attachFileSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.homework.attachToHomework(id, b.fileId, ctx, actor);
  }

  @RequirePermission('materials.manage', { scopes })
  @Get('study-materials/:id/files')
  async materialFiles(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.homework.materialFiles(id, ctx));
  }

  @RequirePermission('materials.manage', { scopes })
  @Post('study-materials/:id/files')
  attachMaterial(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(attachFileSchema)) b: In<typeof attachFileSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.homework.attachToMaterial(id, b.fileId, ctx, actor);
  }

  /** Only the caller's own assignments. */
  @Authenticated()
  @Get('me/teaching')
  async teachingMine(@Auth() ctx: AuthContext) {
    return list(await this.homework.myTeaching(ctx.personId));
  }

  /** The /me routes are limited to students linked to the caller with portal access. */
  @Authenticated()
  @Get('me/homework')
  async mine(@Query(new Valid(studentQuery)) q: In<typeof studentQuery>, @Auth() ctx: AuthContext) {
    return list(await this.homework.forChild(ctx.personId, q.student));
  }

  @Authenticated()
  @Post('me/homework/:id/submissions')
  submit(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(submitHomeworkSchema)) b: In<typeof submitHomeworkSchema>, @Auth() ctx: AuthContext) {
    return this.homework.submit(id, b, ctx);
  }

  @RequirePermission('materials.manage', { scopes })
  @Post('study-materials')
  share(@Body(new Valid(materialSchema)) b: In<typeof materialSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.homework.share(b, ctx, actor);
  }

  @RequirePermission('materials.manage', { scopes })
  @Get('study-materials')
  async materials(@Auth() ctx: AuthContext) {
    return list(await this.homework.materials(ctx));
  }

  @RequirePermission('materials.manage', { scopes })
  @Post('study-materials/:id/publish')
  @HttpCode(200)
  setPublished(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(publishMaterialSchema)) b: In<typeof publishMaterialSchema>, @Auth() ctx: AuthContext) {
    return this.homework.setPublished(id, b.published, ctx);
  }

  @Authenticated()
  @Get('me/study-materials')
  async childMaterials(@Query(new Valid(studentQuery)) q: In<typeof studentQuery>, @Auth() ctx: AuthContext) {
    return list(await this.homework.materialsForChild(ctx.personId, q.student));
  }

  @RequirePermission('analytics.academic.read', { scopes })
  @Get('analytics/attention-list')
  async attention(@Auth() ctx: AuthContext) {
    return list(await this.homework.attention(ctx));
  }
}
