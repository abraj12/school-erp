import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  classSubjectSchema, examPaperSchema, examSchema, examTransitionSchema, gradingSchemeSchema, moderateMarkSchema,
  paperFilterQuery, rankQuery, saveMarksSchema, sectionQuery, setGradingSchemeSchema, yearQuerySchema,
  type ClassSubjectView, type CompletionRow, type ExamStatus, type ExamView, type GradingSchemeView, type MarkRowView, type MarksPaperView, type ModerationRow, type RankRow,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day } from '../calendar/working-days.js';
import { today } from '../iam/application/access.service.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

const NEXT: Record<ExamStatus, ExamStatus | null> = {
  DRAFT: 'SCHEDULED', SCHEDULED: 'IN_PROGRESS', IN_PROGRESS: 'MARKS_ENTRY', MARKS_ENTRY: 'MODERATION', MODERATION: 'APPROVED',
  APPROVED: null, PUBLISHED: null, REVOKED: null,
};
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const scopes = ['ALL', 'ASSIGNED'] as const;

@Injectable()
export class Exams {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- set-up

  async classSubjects(yearId: string): Promise<ClassSubjectView[]> {
    const rows = await this.db.classSubject.findMany({ where: { academicYearId: yearId }, include: { class: true, subject: true }, orderBy: [{ class: { level: 'asc' } }, { subject: { name: 'asc' } }] });
    return rows.map((r) => ({ id: r.id, classId: r.classId, class: r.class.name, subjectId: r.subjectId, subject: r.subject.name }));
  }

  async addClassSubject(input: In<typeof classSubjectSchema>, actor: Actor) {
    const [year, cls, subject] = [
      await this.db.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }),
      await this.db.schoolClass.count({ where: { id: input.classId } }),
      await this.db.subject.count({ where: { id: input.subjectId } }),
    ];
    if (!year || !cls || !subject) throw errors.notFound();
    try {
      return await this.db.$transaction(async (tx) => {
        const r = await tx.classSubject.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'class_subject.created', entityType: 'class_subject', entityId: r.id, after: input });
        return r;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('ALREADY_EXISTS', 'That subject is already taught in that class this year.');
      throw e;
    }
  }

  async schemes(): Promise<GradingSchemeView[]> {
    const rows = await this.db.gradingScheme.findMany({ orderBy: { name: 'asc' } });
    return rows.map((r) => ({ id: r.id, name: r.name, bands: r.bands as unknown as GradingSchemeView['bands'] }));
  }

  async createScheme(input: In<typeof gradingSchemeSchema>, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const r = await tx.gradingScheme.create({ data: { name: input.name, bands: input.bands, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'grading_scheme.created', entityType: 'grading_scheme', entityId: r.id, after: input });
        return r;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('NAME_TAKEN', 'That name is already in use.');
      throw e;
    }
  }

  async setYearScheme(yearId: string, schemeId: string, actor: Actor) {
    if (!(await this.db.gradingScheme.count({ where: { id: schemeId } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const r = await tx.sessionConfig.updateMany({ where: { academicYearId: yearId, academicYear: { status: { not: 'CLOSED' } } }, data: { gradingSchemeId: schemeId, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: 'session_config.grading_scheme', entityType: 'academic_year', entityId: yearId, after: { schemeId } });
      return { ok: true };
    });
  }

  // ---- exams and papers

  async all(yearId: string): Promise<ExamView[]> {
    const rows = await this.db.exam.findMany({
      where: { academicYearId: yearId },
      orderBy: { id: 'asc' },
      include: { term: true, papers: { orderBy: [{ date: 'asc' }, { startsAt: 'asc' }], include: { classSubject: { include: { class: true, subject: true } } } } },
    });
    return rows.map((e) => ({
      id: e.id, name: e.name, kind: e.kind, weightPct: e.weightPct, status: e.status, termId: e.termId, term: e.term.name,
      papers: e.papers.map((p) => ({ id: p.id, class: p.classSubject.class.name, classId: p.classSubject.classId, subject: p.classSubject.subject.name, date: day(p.date), startsAt: p.startsAt, durationMin: p.durationMin, maxMarks: p.maxMarks, passMarks: p.passMarks })),
    }));
  }

  async create(input: In<typeof examSchema>, actor: Actor) {
    if (!(await this.db.term.count({ where: { id: input.termId, academicYearId: input.academicYearId, academicYear: { status: { not: 'CLOSED' } } } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const e = await tx.exam.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
      await audit(tx, actor, { action: 'exam.created', entityType: 'exam', entityId: e.id, after: input });
      return e;
    });
  }

  async addPaper(examId: string, input: In<typeof examPaperSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      // Serialises paper scheduling for the exam, so the clash check holds.
      await tx.$executeRaw`SELECT 1 FROM exams WHERE id = ${examId}::uuid FOR UPDATE`;
      const exam = await tx.exam.findUnique({ where: { id: examId } });
      const cs = await tx.classSubject.findFirst({ where: { id: input.classSubjectId, academicYearId: exam?.academicYearId ?? examId } });
      if (!exam || !cs) throw errors.notFound();
      if (exam.status !== 'DRAFT' && exam.status !== 'SCHEDULED') throw errors.rule('INVALID_TRANSITION', 'Papers can only be added before marks entry begins.');
      const sameDay = await tx.examPaper.findMany({
        where: { date: new Date(input.date), classSubject: { classId: cs.classId, academicYearId: exam.academicYearId } },
        include: { classSubject: { include: { subject: true, class: true } } },
      });
      const start = minutes(input.startsAt);
      const clash = sameDay.find((p) => start < minutes(p.startsAt) + p.durationMin && minutes(p.startsAt) < start + input.durationMin);
      if (clash) throw errors.conflict('PAPER_CLASH', `${clash.classSubject.class.name} already has ${clash.classSubject.subject.name} at ${clash.startsAt} on ${input.date}.`);
      try {
        const p = await tx.examPaper.create({ data: { ...input, date: new Date(input.date), examId, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'exam_paper.created', entityType: 'exam', entityId: examId });
        return p;
      } catch (e) {
        if (isUnique(e)) throw errors.conflict('ALREADY_EXISTS', 'This exam already has a paper for that class and subject.');
        throw e;
      }
    });
  }

  async transition(examId: string, to: ExamStatus, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM exams WHERE id = ${examId}::uuid FOR UPDATE`;
      const exam = await tx.exam.findUnique({ where: { id: examId }, include: { _count: { select: { papers: true } } } });
      if (!exam) throw errors.notFound();
      if (NEXT[exam.status] !== to) throw errors.rule('INVALID_TRANSITION', `An exam that is ${exam.status} cannot move to ${to}.`);
      if (to === 'SCHEDULED' && exam._count.papers === 0) throw errors.rule('NO_PAPERS', 'Add at least one paper before scheduling this exam.');
      if (to === 'MODERATION') {
        const owed = (await this.completionRows(tx, examId)).reduce((n, r) => n + r.total - r.entered, 0);
        if (owed > 0) throw errors.rule('MARKS_INCOMPLETE', owed === 1 ? '1 student still has no marks entered.' : `${owed} marks have not been entered yet.`);
      }
      await tx.exam.update({ where: { id: examId }, data: { status: to, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'exam.transitioned', entityType: 'exam', entityId: examId, before: { status: exam.status }, after: { status: to } });
      return { id: examId, status: to };
    });
  }

  private async completionRows(db: Db | Tx, examId: string): Promise<CompletionRow[]> {
    const papers = await db.examPaper.findMany({
      where: { examId },
      include: { classSubject: { include: { class: true, subject: true } }, exam: true },
      orderBy: [{ date: 'asc' }, { startsAt: 'asc' }],
    });
    const now = today(this.clock);
    const out: CompletionRow[] = [];
    for (const p of papers) {
      const sections = await db.section.findMany({
        where: { academicYearId: p.classSubject.academicYearId, classId: p.classSubject.classId },
        orderBy: { name: 'asc' },
        include: {
          enrollments: { where: { status: 'ACTIVE', student: { status: 'ACTIVE' } }, select: { id: true } },
          assignments: {
            where: { subjectId: p.classSubject.subjectId, validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gte: now } }] },
            include: { employee: { include: { person: true } } },
          },
        },
      });
      for (const s of sections) {
        if (s.enrollments.length === 0) continue;
        out.push({
          paperId: p.id, subject: p.classSubject.subject.name, class: p.classSubject.class.name, section: s.name,
          teachers: [...new Set(s.assignments.map((a) => a.employee.person.firstName))].sort(),
          entered: await db.mark.count({ where: { examPaperId: p.id, enrollmentId: { in: s.enrollments.map((e) => e.id) } } }),
          total: s.enrollments.length,
        });
      }
    }
    return out;
  }

  completion(examId: string) {
    return this.completionRows(this.db, examId);
  }

  // ---- marks

  /** The paper and section, or 404 unless the caller teaches that subject to that section today (or holds marks.enter school-wide). */
  private async paperFor(paperId: string, sectionId: string, auth: AuthContext) {
    const paper = await this.db.examPaper.findUnique({ where: { id: paperId }, include: { exam: true, classSubject: true } });
    if (!paper) throw errors.notFound();
    const now = today(this.clock);
    const section = await this.db.section.findFirst({
      where: {
        id: sectionId, classId: paper.classSubject.classId, academicYearId: paper.classSubject.academicYearId,
        ...(auth.permissions.has('marks.enter')
          ? {}
          : {
              assignments: {
                some: {
                  subjectId: paper.classSubject.subjectId, validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gte: now } }],
                  employee: { personId: auth.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] }, category: 'TEACHING' },
                },
              },
            }),
      },
      select: { id: true },
    });
    if (!section) throw errors.notFound();
    return paper;
  }

  /** The grids this teacher can fill in: papers in marks entry for a subject and section they teach. */
  async myPapers(auth: AuthContext): Promise<MarksPaperView[]> {
    const now = today(this.clock);
    const assignments = await this.db.teachingAssignment.findMany({
      where: { validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gte: now } }], employee: { personId: auth.personId, status: { in: ['ACTIVE', 'ON_NOTICE'] } } },
      include: { section: { include: { class: true } } },
    });
    const out: MarksPaperView[] = [];
    for (const a of assignments) {
      const papers = await this.db.examPaper.findMany({
        where: { exam: { status: 'MARKS_ENTRY' }, classSubject: { subjectId: a.subjectId, classId: a.section.classId, academicYearId: a.section.academicYearId } },
        include: { exam: true, classSubject: { include: { subject: true } } },
      });
      for (const p of papers) {
        out.push({ paperId: p.id, exam: p.exam.name, subject: p.classSubject.subject.name, class: a.section.class.name, sectionId: a.sectionId, section: a.section.name, maxMarks: p.maxMarks, status: p.exam.status });
      }
    }
    return out;
  }

  private async rows(db: Db | Tx, paperId: string, sectionId: string): Promise<MarkRowView[]> {
    const enrollments = await db.enrollment.findMany({
      where: { sectionId, status: 'ACTIVE', student: { status: 'ACTIVE' } },
      include: { student: { include: { person: true } }, marks: { where: { examPaperId: paperId } } },
      orderBy: [{ student: { person: { firstName: 'asc' } } }, { id: 'asc' }],
    });
    return enrollments.map((e) => {
      const m = e.marks[0];
      return { enrollmentId: e.id, firstName: e.student.person.firstName, lastName: e.student.person.lastName, admissionNo: e.student.admissionNo, status: m?.status ?? null, marks: m?.marks === null || m === undefined ? null : Number(m.marks), revision: m?.revision ?? null };
    });
  }

  async grid(paperId: string, sectionId: string, auth: AuthContext) {
    await this.paperFor(paperId, sectionId, auth);
    return this.rows(this.db, paperId, sectionId);
  }

  async save(paperId: string, input: In<typeof saveMarksSchema>, auth: AuthContext, actor: Actor) {
    const paper = await this.paperFor(paperId, input.sectionId, auth);
    if (input.rows.some((r) => r.marks !== undefined && r.marks > paper.maxMarks)) throw errors.rule('MARKS_OVER_MAXIMUM', `This paper is out of ${paper.maxMarks}.`);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM exams WHERE id = ${paper.examId}::uuid FOR SHARE`;
      const exam = await tx.exam.findUniqueOrThrow({ where: { id: paper.examId } });
      if (exam.status !== 'MARKS_ENTRY') throw errors.rule('INVALID_TRANSITION', 'Marks can only be entered while the exam is open for marks entry.');
      const inSection = new Set((await tx.enrollment.findMany({ where: { sectionId: input.sectionId, status: 'ACTIVE' }, select: { id: true } })).map((e) => e.id));
      if (input.rows.some((r) => !inSection.has(r.enrollmentId))) throw errors.rule('NOT_IN_SECTION', 'One of these students is not in this section.');
      const stale = () => errors.conflict('STALE_MARKS', 'Someone else has changed these marks since you opened them. Reload and check before saving.');
      for (const r of input.rows) {
        const value = { status: r.status, marks: r.marks ?? null };
        if (r.revision === undefined) {
          try {
            await tx.mark.create({ data: { examPaperId: paperId, enrollmentId: r.enrollmentId, ...value, createdBy: auth.userId } });
          } catch (e) {
            if (isUnique(e)) throw stale();
            throw e;
          }
        } else {
          const u = await tx.mark.updateMany({ where: { examPaperId: paperId, enrollmentId: r.enrollmentId, revision: r.revision }, data: { ...value, revision: { increment: 1 }, updatedBy: auth.userId } });
          if (u.count === 0) throw stale();
        }
      }
      await audit(tx, actor, { action: 'marks.entered', entityType: 'exam_paper', entityId: paperId, after: { sectionId: input.sectionId, rows: input.rows.length } });
      return list(await this.rows(tx, paperId, input.sectionId));
    });
  }

  /** Every mark of an exam, for the moderator to review. */
  async moderationList(examId: string, paperId?: string): Promise<ModerationRow[]> {
    if (!(await this.db.exam.count({ where: { id: examId } }))) throw errors.notFound();
    const rows = await this.db.mark.findMany({
      where: { examPaper: { examId, ...(paperId ? { id: paperId } : {}) } },
      include: {
        examPaper: { include: { classSubject: { include: { subject: true, class: true } } } },
        enrollment: { include: { section: true, student: { include: { person: true } } } },
      },
    });
    return rows
      .map((m) => ({
        id: m.id, paperId: m.examPaperId, subject: m.examPaper.classSubject.subject.name, class: m.examPaper.classSubject.class.name,
        section: m.enrollment.section.name, firstName: m.enrollment.student.person.firstName, lastName: m.enrollment.student.person.lastName,
        admissionNo: m.enrollment.student.admissionNo, status: m.status, marks: m.marks === null ? null : Number(m.marks),
        maxMarks: m.examPaper.maxMarks, note: m.moderationNote,
      }))
      .sort((a, b) => a.subject.localeCompare(b.subject) || a.section.localeCompare(b.section) || a.firstName.localeCompare(b.firstName));
  }

  /**
   * The class ranked by percentage over the papers each student sat. An exempt paper is left out of both their
   * total and the maximum; absence and malpractice count as zero. Equal percentages share a rank.
   */
  async ranks(examId: string, classId: string): Promise<RankRow[]> {
    const exam = await this.db.exam.findUnique({ where: { id: examId }, select: { status: true } });
    if (!exam) throw errors.notFound();
    if (!(['MODERATION', 'APPROVED', 'PUBLISHED'] as ExamStatus[]).includes(exam.status)) {
      throw errors.rule('NOT_READY', 'Ranks are available once the exam reaches moderation.');
    }
    const marks = await this.db.mark.findMany({
      where: { examPaper: { examId, classSubject: { classId } }, enrollment: { status: 'ACTIVE' } },
      include: { examPaper: true, enrollment: { include: { section: true, student: { include: { person: true } } } } },
    });
    const byStudent = new Map<string, RankRow>();
    for (const m of marks) {
      if (m.status === 'EXEMPT') continue;
      const e = m.enrollment;
      const row = byStudent.get(e.id) ?? {
        rank: 0, enrollmentId: e.id, firstName: e.student.person.firstName, lastName: e.student.person.lastName,
        admissionNo: e.student.admissionNo, section: e.section.name, total: 0, maxTotal: 0, percent: 0,
      };
      row.total += m.status === 'PRESENT' && m.marks !== null ? Number(m.marks) : 0;
      row.maxTotal += m.examPaper.maxMarks;
      byStudent.set(e.id, row);
    }
    const rows = [...byStudent.values()].filter((r) => r.maxTotal > 0);
    for (const r of rows) r.percent = Math.round((r.total / r.maxTotal) * 10_000) / 100;
    rows.sort((a, b) => b.percent - a.percent || a.firstName.localeCompare(b.firstName));
    rows.forEach((r, i) => {
      r.rank = i > 0 && rows[i - 1]!.percent === r.percent ? rows[i - 1]!.rank : i + 1;
    });
    return rows;
  }

  async moderate(markId: string, input: In<typeof moderateMarkSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const m = await tx.mark.findUnique({ where: { id: markId }, include: { examPaper: { include: { exam: true } } } });
      if (!m) throw errors.notFound();
      if (m.examPaper.exam.status !== 'MODERATION') throw errors.rule('INVALID_TRANSITION', 'Marks can only be moderated while the exam is in moderation.');
      if (input.marks !== undefined && input.marks > m.examPaper.maxMarks) throw errors.rule('MARKS_OVER_MAXIMUM', `This paper is out of ${m.examPaper.maxMarks}.`);
      await tx.mark.update({ where: { id: markId }, data: { status: input.status, marks: input.marks ?? null, moderationNote: input.note, revision: { increment: 1 }, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'marks.moderated', entityType: 'mark', entityId: markId, before: { status: m.status, marks: m.marks === null ? null : Number(m.marks) }, after: { status: input.status, marks: input.marks ?? null }, reason: input.note });
      return { id: markId };
    });
  }
}

@Controller()
export class ExamsController {
  constructor(private readonly exams: Exams) {}

  @RequirePermission('subjects.read')
  @Get('class-subjects')
  async classSubjects(@Query(new Valid(yearQuerySchema)) q: In<typeof yearQuerySchema>) {
    return list(await this.exams.classSubjects(q.academicYearId));
  }

  @RequirePermission('subjects.manage')
  @Post('class-subjects')
  addClassSubject(@Body(new Valid(classSubjectSchema)) b: In<typeof classSubjectSchema>, @CurrentActor() actor: Actor) {
    return this.exams.addClassSubject(b, actor);
  }

  @RequirePermission('exams.read')
  @Get('grading-schemes')
  async schemes() {
    return list(await this.exams.schemes());
  }

  @RequirePermission('session_config.manage')
  @Post('grading-schemes')
  createScheme(@Body(new Valid(gradingSchemeSchema)) b: In<typeof gradingSchemeSchema>, @CurrentActor() actor: Actor) {
    return this.exams.createScheme(b, actor);
  }

  @RequirePermission('session_config.manage')
  @Put('academic-years/:id/grading-scheme')
  setScheme(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(setGradingSchemeSchema)) b: In<typeof setGradingSchemeSchema>, @CurrentActor() actor: Actor) {
    return this.exams.setYearScheme(id, b.schemeId, actor);
  }

  @RequirePermission('exams.read')
  @Get('exams')
  async all(@Query(new Valid(yearQuerySchema)) q: In<typeof yearQuerySchema>) {
    return list(await this.exams.all(q.academicYearId));
  }

  @RequirePermission('exams.manage')
  @Post('exams')
  create(@Body(new Valid(examSchema)) b: In<typeof examSchema>, @CurrentActor() actor: Actor) {
    return this.exams.create(b, actor);
  }

  @RequirePermission('exams.manage')
  @Post('exams/:id/papers')
  addPaper(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(examPaperSchema)) b: In<typeof examPaperSchema>, @CurrentActor() actor: Actor) {
    return this.exams.addPaper(id, b, actor);
  }

  @RequirePermission('exams.manage')
  @Post('exams/:id/transitions')
  @HttpCode(200)
  transition(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(examTransitionSchema)) b: In<typeof examTransitionSchema>, @CurrentActor() actor: Actor) {
    return this.exams.transition(id, b.to, actor);
  }

  @RequirePermission('exams.manage')
  @Get('exams/:id/completion')
  async completion(@Param('id', ParseUUIDPipe) id: string) {
    return list(await this.exams.completion(id));
  }

  /** The service limits ASSIGNED callers to the subject and sections they teach. */
  @RequirePermission('marks.enter', { scopes })
  @Get('me/marks-papers')
  async myPapers(@Auth() ctx: AuthContext) {
    return list(await this.exams.myPapers(ctx));
  }

  @RequirePermission('marks.enter', { scopes })
  @Get('exam-papers/:id/marks')
  async grid(@Param('id', ParseUUIDPipe) id: string, @Query(new Valid(sectionQuery)) q: In<typeof sectionQuery>, @Auth() ctx: AuthContext) {
    return list(await this.exams.grid(id, q.sectionId, ctx));
  }

  @RequirePermission('marks.enter', { scopes })
  @Put('exam-papers/:id/marks')
  save(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(saveMarksSchema)) b: In<typeof saveMarksSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.exams.save(id, b, ctx, actor);
  }

  @RequirePermission('marks.moderate')
  @Get('exams/:id/marks')
  async moderationList(@Param('id', ParseUUIDPipe) id: string, @Query(new Valid(paperFilterQuery)) q: In<typeof paperFilterQuery>) {
    return list(await this.exams.moderationList(id, q.paperId));
  }

  @RequirePermission('exams.manage')
  @Get('exams/:id/ranks')
  async ranks(@Param('id', ParseUUIDPipe) id: string, @Query(new Valid(rankQuery)) q: In<typeof rankQuery>) {
    return list(await this.exams.ranks(id, q.classId));
  }

  @RequirePermission('marks.moderate')
  @Post('marks/:id/moderate')
  @HttpCode(200)
  moderate(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(moderateMarkSchema)) b: In<typeof moderateMarkSchema>, @CurrentActor() actor: Actor) {
    return this.exams.moderate(id, b, actor);
  }
}
