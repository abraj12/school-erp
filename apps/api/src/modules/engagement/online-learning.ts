import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  achievementSchema, assessmentSchema, courseSchema, gradeAttemptSchema, lessonSchema, onlineClassSchema, publishedSchema, questionSchema, submitAttemptSchema, type AttemptForMarking,
  type AchievementView, type AssessmentView, type AttemptView, type ChildAchievement, type ChildAssessment, type ChildCourse, type CourseView, type OnlineClassView, type QuestionView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { fullName, list } from '../operations/shared.js';
import { linkedChild, teachingNow } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;
const scopes = ['ALL', 'ASSIGNED'] as const;
/** Answers that arrive this long after the deadline are still taken, to allow for a slow connection. */
const GRACE_MS = 60_000;

@Injectable()
export class OnlineLearning {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private all(auth: AuthContext) {
    return auth.permissions.has('lms.manage');
  }

  private async assertTeaches(auth: AuthContext, where: Prisma.TeachingAssignmentWhereInput) {
    if (this.all(auth)) return;
    if (!(await this.db.teachingAssignment.count({ where: { AND: [teachingNow(this.clock, auth.personId), where] } }))) throw errors.notFound();
  }

  // ---- courses

  async courses(auth: AuthContext): Promise<CourseView[]> {
    let where: Prisma.CourseWhereInput = {};
    if (!this.all(auth)) {
      const mine = await this.db.teachingAssignment.findMany({ where: teachingNow(this.clock, auth.personId), include: { section: true } });
      if (mine.length === 0) return [];
      where = { OR: mine.map((a) => ({ classId: a.section.classId, subjectId: a.subjectId })) };
    }
    const rows = await this.db.course.findMany({ where, orderBy: { id: 'desc' }, include: { class: true, subject: true, _count: { select: { lessonCourse: true } } } });
    return rows.map((c) => ({ id: c.id, title: c.title, class: c.class.name, subject: c.subject.name, published: c.published, lessons: c._count.lessonCourse }));
  }

  async createCourse(input: In<typeof courseSchema>, auth: AuthContext) {
    if (!(await this.db.schoolClass.count({ where: { id: input.classId } })) || !(await this.db.subject.count({ where: { id: input.subjectId } }))) throw errors.notFound();
    await this.assertTeaches(auth, { subjectId: input.subjectId, section: { classId: input.classId } });
    return this.db.course.create({ data: { ...input, createdBy: auth.userId }, select: { id: true } });
  }

  private async course(id: string, auth: AuthContext) {
    const c = await this.db.course.findUnique({ where: { id } });
    if (!c) throw errors.notFound();
    await this.assertTeaches(auth, { subjectId: c.subjectId, section: { classId: c.classId } });
    return c;
  }

  async addLesson(id: string, input: In<typeof lessonSchema>, auth: AuthContext) {
    await this.course(id, auth);
    return this.db.lesson.create({ data: { courseId: id, ...input, createdBy: auth.userId }, select: { id: true } });
  }

  async publishCourse(id: string, published: boolean, auth: AuthContext) {
    await this.course(id, auth);
    await this.db.course.update({ where: { id }, data: { published, updatedBy: auth.userId } });
    return { id, published };
  }

  async childCourses(personId: string, studentId: string): Promise<ChildCourse[]> {
    const e = await linkedChild(this.db, personId, studentId);
    if (!e) return [];
    const rows = await this.db.course.findMany({
      where: { published: true, classId: e.section.classId }, orderBy: { id: 'desc' },
      include: { subject: true, lessonCourse: { orderBy: { id: 'asc' }, include: { lessonProgressLesson: { where: { studentId } } } } },
    });
    return rows.map((c) => ({ id: c.id, title: c.title, subject: c.subject.name, lessons: c.lessonCourse.map((l) => ({ id: l.id, title: l.title, body: l.body, done: l.lessonProgressLesson.length > 0 })) }));
  }

  async lessonDone(personId: string, studentId: string, lessonId: string, userId: string) {
    const e = await linkedChild(this.db, personId, studentId);
    if (!e || !(await this.db.lesson.count({ where: { id: lessonId, course: { published: true, classId: e.section.classId } } }))) throw errors.notFound();
    await this.db.lessonProgress.createMany({ data: [{ lessonId, studentId, createdBy: userId }], skipDuplicates: true });
    return { done: true };
  }

  // ---- online classes

  async onlineClasses(auth: AuthContext): Promise<OnlineClassView[]> {
    let where: Prisma.OnlineClassWhereInput = {};
    if (!this.all(auth)) {
      const mine = await this.db.teachingAssignment.findMany({ where: teachingNow(this.clock, auth.personId), select: { sectionId: true, subjectId: true } });
      if (mine.length === 0) return [];
      where = { OR: mine };
    }
    const rows = await this.db.onlineClass.findMany({ where, orderBy: { startsAt: 'desc' }, take: 200, include: { subject: true, section: { include: { class: true } } } });
    return rows.map((c) => ({ id: c.id, title: c.title, subject: c.subject.name, class: `${c.section.class.name} ${c.section.name}`, startsAt: c.startsAt.toISOString(), link: c.link }));
  }

  async scheduleClass(input: In<typeof onlineClassSchema>, auth: AuthContext) {
    if (!(await this.db.section.count({ where: { id: input.sectionId } })) || !(await this.db.subject.count({ where: { id: input.subjectId } }))) throw errors.notFound();
    await this.assertTeaches(auth, { sectionId: input.sectionId, subjectId: input.subjectId });
    return this.db.onlineClass.create({ data: { ...input, startsAt: new Date(input.startsAt), createdBy: auth.userId }, select: { id: true } });
  }

  async childClasses(personId: string, studentId: string): Promise<OnlineClassView[]> {
    const e = await linkedChild(this.db, personId, studentId);
    if (!e) return [];
    const rows = await this.db.onlineClass.findMany({
      where: { sectionId: e.sectionId, startsAt: { gte: new Date(this.clock.now().getTime() - 3 * 3_600_000) } },
      orderBy: { startsAt: 'asc' }, take: 50, include: { subject: true, section: { include: { class: true } } },
    });
    return rows.map((c) => ({ id: c.id, title: c.title, subject: c.subject.name, class: `${c.section.class.name} ${c.section.name}`, startsAt: c.startsAt.toISOString(), link: c.link }));
  }

  // ---- question bank

  async questions(auth: AuthContext): Promise<QuestionView[]> {
    let where: Prisma.QuestionWhereInput = {};
    if (!this.all(auth) && !auth.permissions.has('questions.approve')) {
      const subjects = (await this.db.teachingAssignment.findMany({ where: teachingNow(this.clock, auth.personId), select: { subjectId: true } })).map((a) => a.subjectId);
      where = { subjectId: { in: subjects } };
    }
    const rows = await this.db.question.findMany({ where, orderBy: { id: 'desc' }, take: 500, include: { subject: true } });
    return rows.map((q) => ({ id: q.id, subject: q.subject.name, kind: q.kind, maxMarks: q.maxMarks, text: q.text, options: q.options, correct: q.correct, approved: q.approvedBy !== null }));
  }

  async addQuestion(input: In<typeof questionSchema>, auth: AuthContext) {
    if (!(await this.db.subject.count({ where: { id: input.subjectId } }))) throw errors.notFound();
    await this.assertTeaches(auth, { subjectId: input.subjectId });
    const data = input.kind === 'WRITTEN'
      ? { subjectId: input.subjectId, text: input.text, kind: 'WRITTEN' as const, maxMarks: input.maxMarks, options: [], correct: 0 }
      : { subjectId: input.subjectId, text: input.text, options: input.options, correct: input.correct };
    return this.db.question.create({ data: { ...data, createdBy: auth.userId }, select: { id: true } });
  }

  async approveQuestion(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.question.updateMany({ where: { id, approvedBy: null }, data: { approvedBy: actor.userId, updatedBy: actor.userId } });
      if (r.count === 0 && !(await tx.question.count({ where: { id } }))) throw errors.notFound();
      await audit(tx, actor, { action: 'question.approved', entityType: 'question', entityId: id });
      return { id };
    });
  }

  // ---- online tests

  async assessments(auth: AuthContext): Promise<AssessmentView[]> {
    let where: Prisma.AssessmentWhereInput = {};
    if (!this.all(auth)) {
      const mine = await this.db.teachingAssignment.findMany({ where: teachingNow(this.clock, auth.personId), select: { sectionId: true, subjectId: true } });
      if (mine.length === 0) return [];
      where = { OR: mine };
    }
    const rows = await this.db.assessment.findMany({ where, orderBy: { id: 'desc' }, include: { subject: true, section: { include: { class: true } }, _count: { select: { assessmentAttemptAssessment: { where: { submittedAt: { not: null } } } } } } });
    const unmarked = await this.db.assessmentAttempt.groupBy({ by: ['assessmentId'], where: { assessmentId: { in: rows.map((a) => a.id) }, submittedAt: { not: null }, gradedAt: null }, _count: { _all: true } });
    const toMark = new Map(unmarked.map((u) => [u.assessmentId, u._count._all]));
    return rows.map((a) => ({ id: a.id, title: a.title, class: `${a.section.class.name} ${a.section.name}`, subject: a.subject.name, status: a.status, questions: a.questionIds.length, submitted: a._count.assessmentAttemptAssessment, toMark: toMark.get(a.id) ?? 0 }));
  }

  async createAssessment(input: In<typeof assessmentSchema>, auth: AuthContext) {
    if (!(await this.db.section.count({ where: { id: input.sectionId } })) || !(await this.db.subject.count({ where: { id: input.subjectId } }))) throw errors.notFound();
    await this.assertTeaches(auth, { sectionId: input.sectionId, subjectId: input.subjectId });
    const ids = [...new Set(input.questionIds)];
    if ((await this.db.question.count({ where: { id: { in: ids }, subjectId: input.subjectId, approvedBy: { not: null } } })) !== ids.length) throw errors.rule('QUESTIONS_NOT_APPROVED', 'Every question in a test has to be an approved question for this subject.');
    return this.db.assessment.create({ data: { ...input, questionIds: ids, createdBy: auth.userId }, select: { id: true } });
  }

  async move(id: string, to: 'OPEN' | 'RELEASED', auth: AuthContext) {
    const a = await this.db.assessment.findUnique({ where: { id } });
    if (!a) throw errors.notFound();
    await this.assertTeaches(auth, { sectionId: a.sectionId, subjectId: a.subjectId });
    if (to === 'RELEASED' && a.status === 'OPEN' && (await this.db.assessmentAttempt.count({ where: { assessmentId: id, submittedAt: { not: null }, gradedAt: null } }))) {
      throw errors.conflict('UNGRADED_ANSWERS', 'Some written answers have not been marked yet. Mark them before releasing the results.');
    }
    const r = await this.db.assessment.updateMany({ where: { id, status: to === 'OPEN' ? 'DRAFT' : 'OPEN' }, data: { status: to, updatedBy: auth.userId } });
    if (r.count === 0) throw errors.rule('INVALID_TRANSITION', `A test that is ${a.status} cannot become ${to}.`);
    return { id, status: to };
  }

  async childAssessments(personId: string, studentId: string): Promise<ChildAssessment[]> {
    const e = await linkedChild(this.db, personId, studentId);
    if (!e) return [];
    const rows = await this.db.assessment.findMany({
      where: { sectionId: e.sectionId, status: { in: ['OPEN', 'RELEASED'] } }, orderBy: { id: 'desc' },
      include: { subject: true, assessmentAttemptAssessment: { where: { studentId } } },
    });
    const marks = new Map((await this.db.question.findMany({ where: { id: { in: rows.flatMap((a) => a.questionIds) } }, select: { id: true, maxMarks: true } })).map((q) => [q.id, q.maxMarks]));
    return rows.map((a) => {
      const x = a.assessmentAttemptAssessment[0];
      const released = a.status === 'RELEASED' && x?.gradedAt != null;
      return { id: a.id, title: a.title, subject: a.subject.name, durationMin: a.durationMin, questions: a.questionIds.length, state: !x ? 'NOT_STARTED' as const : x.submittedAt ? 'SUBMITTED' as const : 'IN_PROGRESS' as const, score: released ? (x?.score ?? null) : null, outOf: a.questionIds.reduce((n, id) => n + (marks.get(id) ?? 1), 0) };
    });
  }

  async start(personId: string, studentId: string, assessmentId: string, userId: string): Promise<AttemptView> {
    const e = await linkedChild(this.db, personId, studentId);
    const a = e ? await this.db.assessment.findFirst({ where: { id: assessmentId, sectionId: e.sectionId, status: 'OPEN' } }) : null;
    if (!a) throw errors.notFound();
    const attempt = await this.db.assessmentAttempt.upsert({
      where: { assessmentId_studentId: { assessmentId, studentId } },
      create: { assessmentId, studentId, startedAt: this.clock.now(), createdBy: userId },
      update: {},
    });
    if (attempt.submittedAt) throw errors.rule('ALREADY_SUBMITTED', 'This test has already been handed in.');
    const questions = await this.db.question.findMany({ where: { id: { in: a.questionIds } }, select: { id: true, kind: true, maxMarks: true, text: true, options: true } });
    const byId = new Map(questions.map((q) => [q.id, q]));
    return { id: attempt.id, endsAt: new Date(attempt.startedAt.getTime() + a.durationMin * 60_000).toISOString(), questions: a.questionIds.map((id) => byId.get(id)!) };
  }

  async submit(attemptId: string, answers: number[], written: Record<string, string>, auth: AuthContext) {
    const x = await this.db.assessmentAttempt.findFirst({ where: { id: attemptId, student: { guardians: { some: { portalAccess: true, guardian: { personId: auth.personId } } } } }, include: { assessment: true } });
    if (!x) throw errors.notFound();
    if (x.submittedAt) throw errors.rule('ALREADY_SUBMITTED', 'This test has already been handed in.');
    const now = this.clock.now();
    if (now.getTime() > x.startedAt.getTime() + x.assessment.durationMin * 60_000 + GRACE_MS) throw errors.rule('TIME_UP', 'The time for this test has run out. Speak to the teacher if something went wrong.');
    const questions = await this.db.question.findMany({ where: { id: { in: x.assessment.questionIds } }, select: { id: true, correct: true, kind: true, maxMarks: true } });
    const byId = new Map(questions.map((q) => [q.id, q]));
    const score = autoScore(x.assessment.questionIds, answers, byId);
    const writtenIds = new Set(questions.filter((q) => q.kind === 'WRITTEN').map((q) => q.id));
    const kept = Object.fromEntries(Object.entries(written).filter(([id, text]) => writtenIds.has(id) && text.trim() !== ''));
    const r = await this.db.assessmentAttempt.updateMany({
      where: { id: attemptId, submittedAt: null },
      data: { submittedAt: now, answers, score, writtenAnswers: kept, gradedAt: writtenIds.size === 0 ? now : null, updatedBy: auth.userId },
    });
    if (r.count === 0) throw errors.rule('ALREADY_SUBMITTED', 'This test has already been handed in.');
    return { submitted: true };
  }

  /** What the teacher needs to mark: each handed-in test with the written answers beside the questions. */
  async attemptsToMark(assessmentId: string, auth: AuthContext): Promise<AttemptForMarking[]> {
    const a = await this.db.assessment.findUnique({ where: { id: assessmentId } });
    if (!a) throw errors.notFound();
    await this.assertTeaches(auth, { sectionId: a.sectionId, subjectId: a.subjectId });
    const [questions, attempts] = await Promise.all([
      this.db.question.findMany({ where: { id: { in: a.questionIds }, kind: 'WRITTEN' }, select: { id: true, text: true, maxMarks: true } }),
      this.db.assessmentAttempt.findMany({ where: { assessmentId, submittedAt: { not: null } }, orderBy: { submittedAt: 'asc' }, include: { student: { include: { person: true } } } }),
    ]);
    const order = new Map(a.questionIds.map((id, i) => [id, i]));
    questions.sort((p, q) => order.get(p.id)! - order.get(q.id)!);
    return attempts.map((x) => {
      const answers = x.writtenAnswers as Record<string, string>;
      const marks = x.manualMarks as Record<string, number>;
      return {
        id: x.id, student: fullName(x.student.person), submittedAt: x.submittedAt!.toISOString(), graded: x.gradedAt !== null,
        written: questions.map((q) => ({ questionId: q.id, text: q.text, maxMarks: q.maxMarks, answer: answers[q.id] ?? '', marks: marks[q.id] ?? null })),
      };
    });
  }

  async grade(attemptId: string, marks: Record<string, number>, auth: AuthContext, actor: Actor) {
    const x = await this.db.assessmentAttempt.findUnique({ where: { id: attemptId }, include: { assessment: true } });
    if (!x) throw errors.notFound();
    await this.assertTeaches(auth, { sectionId: x.assessment.sectionId, subjectId: x.assessment.subjectId });
    if (!x.submittedAt) throw errors.rule('NOT_SUBMITTED', 'This test has not been handed in yet.');
    const questions = await this.db.question.findMany({ where: { id: { in: x.assessment.questionIds } }, select: { id: true, correct: true, kind: true, maxMarks: true } });
    const byId = new Map(questions.map((q) => [q.id, q]));
    for (const [id, m] of Object.entries(marks)) {
      const q = byId.get(id);
      if (!q || q.kind !== 'WRITTEN') throw errors.rule('NOT_A_WRITTEN_QUESTION', 'Marks can only be given to written questions in this test.');
      if (m > q.maxMarks) throw errors.rule('MARKS_TOO_HIGH', `That question is worth ${q.maxMarks} marks.`);
    }
    const written = questions.filter((q) => q.kind === 'WRITTEN');
    const all = { ...(x.manualMarks as Record<string, number>), ...marks };
    const done = written.every((q) => all[q.id] !== undefined);
    const score = autoScore(x.assessment.questionIds, x.answers, byId) + written.reduce((n, q) => n + (all[q.id] ?? 0), 0);
    return this.db.$transaction(async (tx) => {
      await tx.assessmentAttempt.update({ where: { id: attemptId }, data: { manualMarks: all, score, gradedAt: done ? this.clock.now() : null, updatedBy: auth.userId } });
      await audit(tx, actor, { action: 'assessment_attempt.graded', entityType: 'assessment_attempt', entityId: attemptId, after: { marks, complete: done } });
      return { id: attemptId, graded: done, score };
    });
  }

  // ---- achievements

  async achievements(auth: AuthContext): Promise<AchievementView[]> {
    const rows = await this.db.achievement.findMany({ where: auth.permissions.has('achievements.approve') ? {} : { createdBy: auth.userId }, orderBy: { id: 'desc' }, take: 300, include: { student: { include: { person: true } } } });
    return rows.map((a) => ({ id: a.id, student: fullName(a.student.person), title: a.title, approved: a.approvedBy !== null }));
  }

  /** The children somebody may record an achievement for: their own classes, or everyone for those who run learning. */
  async achievementStudents(auth: AuthContext): Promise<{ id: string; name: string }[]> {
    const where: Prisma.StudentWhereInput = this.all(auth)
      ? { status: 'ACTIVE' }
      : { status: 'ACTIVE', enrollments: { some: { status: 'ACTIVE', section: { assignments: { some: teachingNow(this.clock, auth.personId) } } } } };
    const rows = await this.db.student.findMany({ where, include: { person: true }, orderBy: { person: { firstName: 'asc' } }, take: 500 });
    return rows.map((s) => ({ id: s.id, name: `${fullName(s.person)} (${s.admissionNo})` }));
  }

  async recordAchievement(input: In<typeof achievementSchema>, auth: AuthContext) {
    if (!(await this.db.student.count({ where: { id: input.studentId } }))) throw errors.notFound();
    await this.assertTeaches(auth, { section: { enrollments: { some: { studentId: input.studentId, status: 'ACTIVE' } } } });
    return this.db.achievement.create({ data: { ...input, createdBy: auth.userId }, select: { id: true } });
  }

  async approveAchievement(id: string, actor: Actor) {
    const r = await this.db.achievement.updateMany({ where: { id }, data: { approvedBy: actor.userId, updatedBy: actor.userId } });
    if (r.count === 0) throw errors.notFound();
    return { id };
  }

  async childAchievements(personId: string, studentId: string): Promise<ChildAchievement[]> {
    await linkedChild(this.db, personId, studentId);
    return this.db.achievement.findMany({ where: { studentId, approvedBy: { not: null } }, orderBy: { id: 'desc' }, select: { id: true, title: true } });
  }
}

/** Marks for the choice questions: each right answer earns the question's marks. Written questions are marked by a teacher. */
function autoScore(questionIds: string[], answers: number[], byId: Map<string, { correct: number; kind: string; maxMarks: number }>) {
  return questionIds.reduce((n, id, i) => {
    const q = byId.get(id);
    return q && q.kind === 'CHOICE' && answers[i] === q.correct ? n + q.maxMarks : n;
  }, 0);
}

@Controller()
export class OnlineLearningController {
  constructor(private readonly learning: OnlineLearning) {}

  /** ASSIGNED callers are limited by the service to what they teach, throughout this controller. */
  @RequirePermission('lms.manage', { scopes })
  @Get('courses')
  async courses(@Auth() ctx: AuthContext) {
    return list(await this.learning.courses(ctx));
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('courses')
  createCourse(@Body(new Valid(courseSchema)) b: In<typeof courseSchema>, @Auth() ctx: AuthContext) {
    return this.learning.createCourse(b, ctx);
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('courses/:id/lessons')
  addLesson(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(lessonSchema)) b: In<typeof lessonSchema>, @Auth() ctx: AuthContext) {
    return this.learning.addLesson(id, b, ctx);
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('courses/:id/publish')
  @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(publishedSchema)) b: In<typeof publishedSchema>, @Auth() ctx: AuthContext) {
    return this.learning.publishCourse(id, b.published, ctx);
  }

  @RequirePermission('lms.manage', { scopes })
  @Get('online-classes')
  async onlineClasses(@Auth() ctx: AuthContext) {
    return list(await this.learning.onlineClasses(ctx));
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('online-classes')
  scheduleClass(@Body(new Valid(onlineClassSchema)) b: In<typeof onlineClassSchema>, @Auth() ctx: AuthContext) {
    return this.learning.scheduleClass(b, ctx);
  }

  @RequirePermission('lms.manage', { scopes })
  @Get('questions')
  async questions(@Auth() ctx: AuthContext) {
    return list(await this.learning.questions(ctx));
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('questions')
  addQuestion(@Body(new Valid(questionSchema)) b: In<typeof questionSchema>, @Auth() ctx: AuthContext) {
    return this.learning.addQuestion(b, ctx);
  }

  @RequirePermission('questions.approve')
  @Post('questions/:id/approve')
  @HttpCode(200)
  approveQuestion(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.learning.approveQuestion(id, actor);
  }

  @RequirePermission('lms.manage', { scopes })
  @Get('assessments')
  async assessments(@Auth() ctx: AuthContext) {
    return list(await this.learning.assessments(ctx));
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('assessments')
  createAssessment(@Body(new Valid(assessmentSchema)) b: In<typeof assessmentSchema>, @Auth() ctx: AuthContext) {
    return this.learning.createAssessment(b, ctx);
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('assessments/:id/open')
  @HttpCode(200)
  open(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.learning.move(id, 'OPEN', ctx);
  }

  @RequirePermission('lms.manage', { scopes })
  @Get('assessments/:id/attempts')
  async attempts(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.learning.attemptsToMark(id, ctx));
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('assessment-attempts/:id/grade')
  @HttpCode(200)
  grade(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(gradeAttemptSchema)) b: In<typeof gradeAttemptSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.learning.grade(id, b.marks, ctx, actor);
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('assessments/:id/release')
  @HttpCode(200)
  release(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.learning.move(id, 'RELEASED', ctx);
  }

  @RequirePermission('lms.manage', { scopes })
  @Get('achievements')
  async achievements(@Auth() ctx: AuthContext) {
    return list(await this.learning.achievements(ctx));
  }

  @RequirePermission('lms.manage', { scopes })
  @Get('achievement-students')
  async achievementStudents(@Auth() ctx: AuthContext) {
    return list(await this.learning.achievementStudents(ctx));
  }

  @RequirePermission('lms.manage', { scopes })
  @Post('achievements')
  recordAchievement(@Body(new Valid(achievementSchema)) b: In<typeof achievementSchema>, @Auth() ctx: AuthContext) {
    return this.learning.recordAchievement(b, ctx);
  }

  @RequirePermission('achievements.approve')
  @Post('achievements/:id/approve')
  @HttpCode(200)
  approveAchievement(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.learning.approveAchievement(id, actor);
  }

  /** The /me routes re-check the guardian link on every request. */
  @Authenticated()
  @Get('me/children/:id/courses')
  async childCourses(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.learning.childCourses(ctx.personId, id));
  }

  @Authenticated()
  @Post('me/children/:id/lessons/:lessonId/done')
  @HttpCode(200)
  lessonDone(@Param('id', ParseUUIDPipe) id: string, @Param('lessonId', ParseUUIDPipe) lessonId: string, @Auth() ctx: AuthContext) {
    return this.learning.lessonDone(ctx.personId, id, lessonId, ctx.userId);
  }

  @Authenticated()
  @Get('me/children/:id/online-classes')
  async childClasses(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.learning.childClasses(ctx.personId, id));
  }

  @Authenticated()
  @Get('me/children/:id/assessments')
  async childAssessments(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.learning.childAssessments(ctx.personId, id));
  }

  @Authenticated()
  @Post('me/children/:id/assessments/:assessmentId/start')
  @HttpCode(200)
  start(@Param('id', ParseUUIDPipe) id: string, @Param('assessmentId', ParseUUIDPipe) assessmentId: string, @Auth() ctx: AuthContext) {
    return this.learning.start(ctx.personId, id, assessmentId, ctx.userId);
  }

  @Authenticated()
  @Post('me/assessment-attempts/:id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(submitAttemptSchema)) b: In<typeof submitAttemptSchema>, @Auth() ctx: AuthContext) {
    return this.learning.submit(id, b.answers, b.written, ctx);
  }

  @Authenticated()
  @Get('me/children/:id/achievements')
  async childAchievements(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.learning.childAchievements(ctx.personId, id));
  }
}
