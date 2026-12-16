import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, type OnModuleInit } from '@nestjs/common';
import {
  createPromotionRunSchema, promotionItemSchema, rolloverSchema,
  type PromotionRunListItem, type PromotionRunView,
} from '@erp/contracts';
import type { z } from 'zod';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { audit } from '../audit/index.js';
import { Approvals } from '../finance/approvals.js';
import { RequirePermission } from '../iam/http/decorators.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });
const fullName = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(' ');

@Injectable()
export class Promotion implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: Approvals,
  ) {}

  onModuleInit() {
    this.approvals.register('PROMOTION', {
      approve: async (tx, c) => void (await tx.promotionRun.update({ where: { id: c.entityId }, data: { status: 'APPROVED', updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.promotionRun.update({ where: { id: c.entityId }, data: { status: 'DRAFT', updatedBy: c.actor.userId } })),
    });
  }

  async create(input: In<typeof createPromotionRunSchema>, actor: Actor) {
    const from = await this.db.academicYear.findFirst({ where: { id: input.fromYearId, status: { not: 'CLOSED' } } });
    const to = await this.db.academicYear.findFirst({ where: { id: input.toYearId, status: { not: 'CLOSED' } } });
    if (!from || !to) throw errors.notFound();
    if (to.startsOn <= from.startsOn) throw errors.rule('WRONG_ORDER', `${to.name} does not come after ${from.name}.`);

    const classes = await this.db.schoolClass.findMany({ where: { archivedAt: null }, orderBy: { level: 'asc' } });
    const targets = await this.db.section.findMany({ where: { academicYearId: to.id } });
    const sectionFor = (classId: string | undefined, name: string) => targets.find((s) => s.classId === classId && s.name === name)?.id ?? null;
    const enrollments = await this.db.enrollment.findMany({
      where: { academicYearId: from.id, status: 'ACTIVE', student: { status: 'ACTIVE' } },
      include: {
        section: { include: { class: true } },
        reportCards: { where: { kind: 'ANNUAL', status: 'PUBLISHED' }, orderBy: { version: 'desc' }, take: 1 },
      },
    });
    const items = enrollments.map((e) => {
      const result = (e.reportCards[0]?.snapshot as { result?: string } | undefined)?.result;
      const level = e.section.class.level;
      if (result === 'PASS') {
        const next = classes.find((c) => c.level > level);
        return next
          ? { enrollmentId: e.id, outcome: 'PROMOTE' as const, targetSectionId: sectionFor(next.id, e.section.name) }
          : { enrollmentId: e.id, outcome: 'GRADUATE' as const, targetSectionId: null };
      }
      if (result === 'FAIL') return { enrollmentId: e.id, outcome: 'DETAIN' as const, targetSectionId: sectionFor(e.section.classId, e.section.name) };
      return { enrollmentId: e.id, outcome: 'HOLD' as const, targetSectionId: null };
    });
    return this.db.$transaction(async (tx) => {
      const run = await tx.promotionRun.create({ data: { fromYearId: from.id, toYearId: to.id, createdBy: actor.userId, items: { create: items } }, select: { id: true } });
      await audit(tx, actor, { action: 'promotion_run.created', entityType: 'promotion_run', entityId: run.id, after: { students: items.length } });
      return run;
    });
  }

  async all(): Promise<PromotionRunListItem[]> {
    const rows = await this.db.promotionRun.findMany({ orderBy: { id: 'desc' }, include: { fromYear: true, toYear: true } });
    return rows.map((r) => ({ id: r.id, from: r.fromYear.name, to: r.toYear.name, toYearId: r.toYearId, status: r.status }));
  }

  async get(id: string): Promise<PromotionRunView> {
    const r = await this.db.promotionRun.findUnique({
      where: { id },
      include: {
        fromYear: true, toYear: true,
        items: {
          orderBy: [{ enrollment: { student: { person: { firstName: 'asc' } } } }, { id: 'asc' }],
          include: { targetSection: { include: { class: true } }, enrollment: { include: { section: { include: { class: true } }, student: { include: { person: true } } } } },
        },
      },
    });
    if (!r) throw errors.notFound();
    return {
      id, from: r.fromYear.name, to: r.toYear.name, toYearId: r.toYearId, status: r.status,
      items: r.items.map((i) => ({
        id: i.id, student: fullName(i.enrollment.student.person), current: `${i.enrollment.section.class.name} ${i.enrollment.section.name}`,
        outcome: i.outcome, targetSectionId: i.targetSectionId, target: i.targetSection ? `${i.targetSection.class.name} ${i.targetSection.name}` : null,
        note: i.note, error: i.error, done: i.done,
      })),
    };
  }

  async setItem(runId: string, itemId: string, input: In<typeof promotionItemSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM promotion_runs WHERE id = ${runId}::uuid FOR UPDATE`;
      const item = await tx.promotionItem.findFirst({ where: { id: itemId, promotionRunId: runId }, include: { promotionRun: true } });
      if (!item) throw errors.notFound();
      if (item.promotionRun.status !== 'DRAFT') throw errors.rule('INVALID_TRANSITION', 'This promotion list has been sent for approval and can no longer be changed.');
      const moves = input.outcome === 'PROMOTE' || input.outcome === 'DETAIN';
      const target = moves ? (input.targetSectionId ?? null) : null;
      if (target && !(await tx.section.count({ where: { id: target, academicYearId: item.promotionRun.toYearId } }))) throw errors.notFound();
      await tx.promotionItem.update({ where: { id: itemId }, data: { outcome: input.outcome, targetSectionId: target, note: input.note ?? null } });
      await audit(tx, actor, { action: 'promotion_item.changed', entityType: 'promotion_run', entityId: runId, after: { itemId, outcome: input.outcome } });
      return { id: itemId };
    });
  }

  async submit(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const run = await tx.promotionRun.findUnique({ where: { id }, include: { fromYear: true, toYear: true } });
      if (!run) throw errors.notFound();
      const unplaced = await tx.promotionItem.findMany({
        where: { promotionRunId: id, outcome: { in: ['PROMOTE', 'DETAIN'] }, targetSectionId: null },
        include: { enrollment: { include: { student: { include: { person: true } } } } },
        take: 10,
      });
      if (unplaced.length) throw errors.rule('SECTIONS_MISSING', `Choose a section for next year for: ${unplaced.map((i) => fullName(i.enrollment.student.person)).join(', ')}.`);
      const r = await tx.promotionRun.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'REVIEW', updatedBy: actor.userId } });
      if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'Only a draft promotion list can be sent for approval.');
      const count = await tx.promotionItem.count({ where: { promotionRunId: id, outcome: { not: 'HOLD' } } });
      await this.approvals.submit(tx, { process: 'PROMOTION', entityType: 'promotion_run', entityId: id, summary: `Promotion from ${run.fromYear.name} to ${run.toYear.name} (${count} ${count === 1 ? 'student' : 'students'})`, actor });
      return { id, status: 'REVIEW' as const };
    });
  }

  /** Moves one student, in its own transaction. A problem with one student is recorded and does not stop the rest. */
  private async applyItem(itemId: string, actor: Actor): Promise<void> {
    try {
      await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM promotion_items WHERE id = ${itemId}::uuid FOR UPDATE`;
        const item = await tx.promotionItem.findUniqueOrThrow({ where: { id: itemId }, include: { enrollment: true, promotionRun: { include: { fromYear: true, toYear: true } } } });
        if (item.done || item.outcome === 'HOLD') return;
        const e = item.enrollment;
        if (e.status !== 'ACTIVE') throw errors.rule('NOT_ACTIVE', 'This student no longer has an open place in the current year.');
        const leftOn = new Date(item.promotionRun.fromYear.endsOn.getTime() + 86_400_000);
        if (item.outcome === 'PROMOTE' || item.outcome === 'DETAIN') {
          await this.assertSeat(tx, item.targetSectionId!);
          await tx.enrollment.create({ data: { studentId: e.studentId, academicYearId: item.promotionRun.toYearId, sectionId: item.targetSectionId!, joinedOn: item.promotionRun.toYear.startsOn, createdBy: actor.userId } });
        }
        const closedAs = { PROMOTE: 'PROMOTED', DETAIN: 'DETAINED', GRADUATE: 'COMPLETED', LEAVE: 'LEFT' } as const;
        await tx.enrollment.update({ where: { id: e.id }, data: { status: closedAs[item.outcome], leftOn, updatedBy: actor.userId } });
        if (item.outcome === 'GRADUATE') {
          const student = await tx.student.findUniqueOrThrow({ where: { id: e.studentId } });
          await tx.student.update({ where: { id: e.studentId }, data: { status: 'GRADUATED', updatedBy: actor.userId } });
          await tx.studentStatusEvent.create({ data: { studentId: e.studentId, fromStatus: student.status, toStatus: 'GRADUATED', effectiveOn: item.promotionRun.fromYear.endsOn, reason: 'Completed the highest class', createdBy: actor.userId } });
        }
        await tx.promotionItem.update({ where: { id: itemId }, data: { done: true, error: null } });
      });
    } catch (err) {
      const message = err instanceof Error && 'code' in err && typeof err.code === 'string' && 'status' in err ? err.message : 'This student could not be moved. Try again, and contact support if it keeps failing.';
      await this.db.promotionItem.updateMany({ where: { id: itemId, done: false }, data: { error: message } });
    }
  }

  private async assertSeat(tx: Tx, sectionId: string) {
    await tx.$executeRaw`SELECT 1 FROM sections WHERE id = ${sectionId}::uuid FOR UPDATE`;
    const section = await tx.section.findUniqueOrThrow({ where: { id: sectionId }, include: { class: true } });
    const taken = await tx.enrollment.count({ where: { sectionId, status: 'ACTIVE' } });
    if (taken >= section.capacity) throw errors.rule('SECTION_FULL', `${section.class.name} ${section.name} is full (${section.capacity} seats).`);
  }

  async execute(id: string, actor: Actor) {
    const run = await this.db.promotionRun.findUnique({ where: { id }, include: { fromYear: true } });
    if (!run) throw errors.notFound();
    if (run.status !== 'APPROVED' && run.status !== 'FAILED') throw errors.rule('INVALID_TRANSITION', `A promotion list that is ${run.status} cannot be carried out.`);
    if (run.fromYear.status !== 'CLOSING') throw errors.rule('YEAR_NOT_CLOSING', `Students are moved once ${run.fromYear.name} has finished. Start closing that year first, under Academics.`);
    const items = await this.db.promotionItem.findMany({ where: { promotionRunId: id, done: false, outcome: { not: 'HOLD' } }, orderBy: { id: 'asc' }, select: { id: true } });
    for (const item of items) await this.applyItem(item.id, actor);
    const where = { promotionRunId: id, outcome: { not: 'HOLD' as const } };
    const [done, failed] = [await this.db.promotionItem.count({ where: { ...where, done: true } }), await this.db.promotionItem.count({ where: { ...where, done: false } })];
    const status = failed === 0 ? 'EXECUTED' as const : 'FAILED' as const;
    await this.db.$transaction(async (tx) => {
      await tx.promotionRun.update({ where: { id }, data: { status, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'promotion_run.executed', entityType: 'promotion_run', entityId: id, after: { status, done, failed } });
    });
    return { status, done, failed };
  }

  async rollover(input: In<typeof rolloverSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM academic_years WHERE id IN (${input.fromYearId}::uuid, ${input.toYearId}::uuid) ORDER BY id FOR UPDATE`;
      const from = await tx.academicYear.findUnique({ where: { id: input.fromYearId } });
      const to = await tx.academicYear.findUnique({ where: { id: input.toYearId } });
      if (!from || !to) throw errors.notFound();
      if (from.status !== 'CLOSING' || to.status !== 'PLANNED') throw errors.rule('INVALID_TRANSITION', `${from.name} has to be closing and ${to.name} has to be planned for the changeover.`);
      const waiting = await tx.enrollment.count({ where: { academicYearId: from.id, status: 'ACTIVE', student: { status: 'ACTIVE' } } });
      if (waiting > 0 && !input.overrideReason) throw errors.rule('STUDENTS_NOT_PROMOTED', `${waiting} ${waiting === 1 ? 'student has' : 'students have'} not been moved to ${to.name} yet. Finish the promotion, or give a reason for going ahead without them.`);
      await tx.academicYear.update({ where: { id: from.id }, data: { status: 'CLOSED', updatedBy: actor.userId } });
      await tx.academicYear.update({ where: { id: to.id }, data: { status: 'ACTIVE', updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'academic_year.rollover', entityType: 'academic_year', entityId: to.id, after: { closed: from.name, opened: to.name, notPromoted: waiting }, ...(input.overrideReason ? { reason: input.overrideReason } : {}) });
      return { closed: from.name, opened: to.name };
    });
  }
}

@Controller()
export class PromotionController {
  constructor(private readonly promotion: Promotion) {}

  @RequirePermission('promotion.manage')
  @Get('promotion-runs')
  async all() {
    return list(await this.promotion.all());
  }

  @RequirePermission('promotion.manage')
  @Post('promotion-runs')
  create(@Body(new Valid(createPromotionRunSchema)) b: In<typeof createPromotionRunSchema>, @CurrentActor() actor: Actor) {
    return this.promotion.create(b, actor);
  }

  @RequirePermission('promotion.manage')
  @Get('promotion-runs/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.promotion.get(id);
  }

  @RequirePermission('promotion.manage')
  @Put('promotion-runs/:id/items/:itemId')
  setItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body(new Valid(promotionItemSchema)) b: In<typeof promotionItemSchema>, @CurrentActor() actor: Actor) {
    return this.promotion.setItem(id, itemId, b, actor);
  }

  @RequirePermission('promotion.manage')
  @Post('promotion-runs/:id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.promotion.submit(id, actor);
  }

  @RequirePermission('promotion.manage')
  @Post('promotion-runs/:id/execute')
  @HttpCode(200)
  execute(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.promotion.execute(id, actor);
  }

  @RequirePermission('academic_years.rollover')
  @Post('academic-years/rollover')
  @HttpCode(200)
  rollover(@Body(new Valid(rolloverSchema)) b: In<typeof rolloverSchema>, @CurrentActor() actor: Actor) {
    return this.promotion.rollover(b, actor);
  }
}
