import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, type OnModuleInit } from '@nestjs/common';
import {
  createFeeHeadSchema, createSchemeSchema, feeOverrideSchema, feeStructureSchema, proposeAwardSchema, reasonSchema,
  type AwardView, type FeeHeadView, type FeeOverrideView, type FeeStructureView, type SchemeView,
} from '@erp/contracts';
import type { z } from 'zod';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { Approvals } from './approvals.js';

type In<S extends z.ZodType> = z.output<S>;
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const list = <T>(items: T[]) => ({ items, nextCursor: null });

@Injectable()
export class FeeConfig implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: Approvals,
  ) {}

  onModuleInit() {
    this.approvals.register('FEE_OVERRIDE', {
      approve: async (tx, c) => void (await tx.feeOverride.update({ where: { id: c.entityId }, data: { status: 'APPROVED', updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.feeOverride.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
    this.approvals.register('FEE_STRUCTURE', {
      approve: async (tx, c) => void (await tx.feeStructure.update({ where: { id: c.entityId }, data: { status: 'APPROVED', updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.feeStructure.update({ where: { id: c.entityId }, data: { status: 'DRAFT', updatedBy: c.actor.userId } })),
    });
    this.approvals.register('SCHOLARSHIP_AWARD', {
      approve: async (tx, c) => void (await tx.scholarshipAward.update({ where: { id: c.entityId }, data: { status: 'APPROVED', approvedBy: c.actor.userId, updatedBy: c.actor.userId } })),
      reject: async (tx, c) => void (await tx.scholarshipAward.update({ where: { id: c.entityId }, data: { status: 'REJECTED', updatedBy: c.actor.userId } })),
    });
  }

  async heads(): Promise<FeeHeadView[]> {
    const rows = await this.db.feeHead.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' }, include: { ledgerAccount: true } });
    return rows.map((h) => ({ id: h.id, code: h.code, name: h.name, kind: h.kind, account: h.ledgerAccount.name }));
  }

  async createHead(input: In<typeof createFeeHeadSchema>, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const account = await tx.ledgerAccount.create({ data: { code: `INCOME_${input.code}`, name: `${input.name} income`, type: 'INCOME', createdBy: actor.userId } });
        const h = await tx.feeHead.create({ data: { ...input, ledgerAccountId: account.id, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'fee_head.created', entityType: 'fee_head', entityId: h.id, after: input });
        return h;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('CODE_TAKEN', 'That fee head code is already in use.');
      throw e;
    }
  }

  async structures(): Promise<FeeStructureView[]> {
    const rows = await this.db.feeStructure.findMany({
      orderBy: { id: 'desc' },
      include: { academicYear: true, class: true, items: { include: { feeHead: true }, orderBy: { id: 'asc' } } },
    });
    return rows.map((s) => ({
      id: s.id, name: s.name, academicYearId: s.academicYearId, year: s.academicYear.name, classId: s.classId, className: s.class?.name ?? null, status: s.status,
      items: s.items.map((i) => ({ feeHeadId: i.feeHeadId, head: i.feeHead.name, amount: Number(i.amount), months: i.months, dueDay: i.dueDay, prorate: i.prorate, once: i.once })),
    }));
  }

  private async assertReferences(input: In<typeof feeStructureSchema>) {
    if (!(await this.db.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
    if (input.classId && !(await this.db.schoolClass.count({ where: { id: input.classId } }))) throw errors.notFound();
    const heads = [...new Set(input.items.map((i) => i.feeHeadId))];
    if ((await this.db.feeHead.count({ where: { id: { in: heads }, archivedAt: null } })) !== heads.length) throw errors.notFound();
  }

  async createStructure(input: In<typeof feeStructureSchema>, actor: Actor) {
    await this.assertReferences(input);
    return this.db.$transaction(async (tx) => {
      const s = await tx.feeStructure.create({
        data: { academicYearId: input.academicYearId, name: input.name, classId: input.classId ?? null, createdBy: actor.userId, items: { create: input.items } },
        select: { id: true },
      });
      await audit(tx, actor, { action: 'fee_structure.created', entityType: 'fee_structure', entityId: s.id });
      return s;
    });
  }

  async updateStructure(id: string, input: In<typeof feeStructureSchema>, actor: Actor) {
    await this.assertReferences(input);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM fee_structures WHERE id = ${id}::uuid FOR UPDATE`;
      const s = await tx.feeStructure.findUnique({ where: { id } });
      if (!s) throw errors.notFound();
      if (s.status !== 'DRAFT') throw errors.rule('INVALID_TRANSITION', 'Only a draft fee structure can be edited.');
      await tx.feeStructureItem.deleteMany({ where: { feeStructureId: id } });
      await tx.feeStructure.update({
        where: { id },
        data: { academicYearId: input.academicYearId, name: input.name, classId: input.classId ?? null, updatedBy: actor.userId, items: { create: input.items } },
      });
      await audit(tx, actor, { action: 'fee_structure.updated', entityType: 'fee_structure', entityId: id });
      return { id };
    });
  }

  async submitStructure(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.feeStructure.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SUBMITTED', updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.feeStructure.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only a draft fee structure can be sent for approval.');
      }
      const s = await tx.feeStructure.findUniqueOrThrow({ where: { id } });
      await this.approvals.submit(tx, { process: 'FEE_STRUCTURE', entityType: 'fee_structure', entityId: id, summary: `Fee structure: ${s.name}`, actor });
      return { id, status: 'SUBMITTED' as const };
    });
  }

  async simulate(id: string) {
    const s = await this.db.feeStructure.findUnique({ where: { id }, include: { items: true } });
    if (!s) throw errors.notFound();
    const students = await this.db.enrollment.count({
      where: { academicYearId: s.academicYearId, status: 'ACTIVE', student: { status: 'ACTIVE' }, ...(s.classId ? { section: { classId: s.classId } } : {}) },
    });
    const perStudent = s.items.reduce((sum, i) => sum + Number(i.amount) * (i.once ? 1 : i.months.length), 0);
    return { students, perStudent, total: perStudent * students };
  }

  async overrides(): Promise<FeeOverrideView[]> {
    const rows = await this.db.feeOverride.findMany({
      orderBy: { id: 'desc' },
      take: 500,
      include: { feeHead: true, academicYear: true, student: { include: { person: true } } },
    });
    return rows.map((o) => ({
      id: o.id, student: [o.student.person.firstName, o.student.person.lastName].filter(Boolean).join(' '),
      head: o.feeHead.name, year: o.academicYear.name, amount: Number(o.amount), reason: o.reason, status: o.status,
    }));
  }

  async requestOverride(input: In<typeof feeOverrideSchema>, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const head = await tx.feeHead.findUnique({ where: { id: input.feeHeadId } });
        const student = await tx.student.findUnique({ where: { id: input.studentId }, include: { person: true } });
        if (!head || !student || !(await tx.academicYear.count({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } }))) throw errors.notFound();
        const o = await tx.feeOverride.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
        const amount = input.amount === 0 ? 'not charged' : `at ₹${(input.amount / 100).toLocaleString('en-IN')} instead of the standard fee`;
        await this.approvals.submit(tx, {
          process: 'FEE_OVERRIDE', entityType: 'fee_override', entityId: o.id,
          summary: `${head.name} for ${student.person.firstName} ${amount}: ${input.reason}`, actor,
        });
        return o;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('ALREADY_EXISTS', 'This student already has a special amount for this fee, either waiting for approval or in force.');
      throw e;
    }
  }

  async endOverride(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.feeOverride.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'ENDED', updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.feeOverride.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only an approved special amount can be ended.');
      }
      await audit(tx, actor, { action: 'fee_override.ended', entityType: 'fee_override', entityId: id, reason });
      return { id, status: 'ENDED' as const };
    });
  }

  async schemes(): Promise<SchemeView[]> {
    const rows = await this.db.scholarshipScheme.findMany({ orderBy: { name: 'asc' } });
    return rows.map((s) => ({ id: s.id, name: s.name, kind: s.kind, calc: s.calc, value: Number(s.value), feeHeadIds: s.feeHeadIds }));
  }

  async createScheme(input: In<typeof createSchemeSchema>, actor: Actor) {
    if ((await this.db.feeHead.count({ where: { id: { in: input.feeHeadIds } } })) !== new Set(input.feeHeadIds).size) throw errors.notFound();
    try {
      return await this.db.$transaction(async (tx) => {
        const s = await tx.scholarshipScheme.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
        await audit(tx, actor, { action: 'scholarship_scheme.created', entityType: 'scholarship_scheme', entityId: s.id, after: input });
        return s;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('NAME_TAKEN', 'That name is already in use.');
      throw e;
    }
  }

  async awards(): Promise<AwardView[]> {
    const rows = await this.db.scholarshipAward.findMany({
      orderBy: { id: 'desc' },
      take: 500,
      include: { scheme: true, academicYear: true, student: { include: { person: true } } },
    });
    return rows.map((a) => ({
      id: a.id, scheme: a.scheme.name, studentId: a.studentId,
      student: [a.student.person.firstName, a.student.person.lastName].filter(Boolean).join(' '),
      year: a.academicYear.name, status: a.status, reason: a.reason,
    }));
  }

  async propose(input: In<typeof proposeAwardSchema>, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        const scheme = await tx.scholarshipScheme.findUnique({ where: { id: input.schemeId } });
        const student = await tx.student.findUnique({ where: { id: input.studentId }, include: { person: true } });
        if (!scheme || !student || !(await tx.academicYear.count({ where: { id: input.academicYearId } }))) throw errors.notFound();
        const a = await tx.scholarshipAward.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
        await this.approvals.submit(tx, {
          process: 'SCHOLARSHIP_AWARD', entityType: 'scholarship_award', entityId: a.id,
          summary: `${scheme.name} for ${[student.person.firstName, student.person.lastName].filter(Boolean).join(' ')}`, actor,
        });
        return a;
      });
    } catch (e) {
      if (isUnique(e)) throw errors.conflict('ALREADY_PROPOSED', 'This student already has this scheme proposed or approved for that year.');
      throw e;
    }
  }

  async revoke(id: string, reason: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.scholarshipAward.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'REVOKED', updatedBy: actor.userId } });
      if (r.count === 0) {
        if (!(await tx.scholarshipAward.count({ where: { id } }))) throw errors.notFound();
        throw errors.rule('INVALID_TRANSITION', 'Only an approved award can be revoked.');
      }
      await audit(tx, actor, { action: 'scholarship_award.revoked', entityType: 'scholarship_award', entityId: id, reason });
      return { id, status: 'REVOKED' as const };
    });
  }
}

@Controller()
export class FeeConfigController {
  constructor(private readonly fees: FeeConfig) {}

  @RequirePermission('fees.read')
  @Get('fee-heads')
  async heads() {
    return list(await this.fees.heads());
  }

  @RequirePermission('fees.manage')
  @Post('fee-heads')
  createHead(@Body(new Valid(createFeeHeadSchema)) b: In<typeof createFeeHeadSchema>, @CurrentActor() actor: Actor) {
    return this.fees.createHead(b, actor);
  }

  @RequirePermission('fees.read')
  @Get('fee-structures')
  async structures() {
    return list(await this.fees.structures());
  }

  @RequirePermission('fees.manage')
  @Post('fee-structures')
  createStructure(@Body(new Valid(feeStructureSchema)) b: In<typeof feeStructureSchema>, @CurrentActor() actor: Actor) {
    return this.fees.createStructure(b, actor);
  }

  @RequirePermission('fees.manage')
  @Put('fee-structures/:id')
  updateStructure(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(feeStructureSchema)) b: In<typeof feeStructureSchema>, @CurrentActor() actor: Actor) {
    return this.fees.updateStructure(id, b, actor);
  }

  @RequirePermission('fees.manage')
  @Post('fee-structures/:id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.fees.submitStructure(id, actor);
  }

  @RequirePermission('fees.read')
  @Post('fee-structures/:id/simulate')
  @HttpCode(200)
  simulate(@Param('id', ParseUUIDPipe) id: string) {
    return this.fees.simulate(id);
  }

  @RequirePermission('fees.read')
  @Get('fee-overrides')
  async overrides() {
    return list(await this.fees.overrides());
  }

  @RequirePermission('fees.manage')
  @Post('fee-overrides')
  requestOverride(@Body(new Valid(feeOverrideSchema)) b: In<typeof feeOverrideSchema>, @CurrentActor() actor: Actor) {
    return this.fees.requestOverride(b, actor);
  }

  @RequirePermission('scholarships.revoke')
  @Post('fee-overrides/:id/end')
  @HttpCode(200)
  endOverride(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(reasonSchema)) b: In<typeof reasonSchema>, @CurrentActor() actor: Actor) {
    return this.fees.endOverride(id, b.reason, actor);
  }

  @RequirePermission('scholarships.read')
  @Get('scholarship-schemes')
  async schemes() {
    return list(await this.fees.schemes());
  }

  @RequirePermission('scholarships.propose')
  @Post('scholarship-schemes')
  createScheme(@Body(new Valid(createSchemeSchema)) b: In<typeof createSchemeSchema>, @CurrentActor() actor: Actor) {
    return this.fees.createScheme(b, actor);
  }

  @RequirePermission('scholarships.read')
  @Get('scholarship-awards')
  async awards() {
    return list(await this.fees.awards());
  }

  @RequirePermission('scholarships.propose')
  @Post('scholarship-awards')
  propose(@Body(new Valid(proposeAwardSchema)) b: In<typeof proposeAwardSchema>, @CurrentActor() actor: Actor) {
    return this.fees.propose(b, actor);
  }

  @RequirePermission('scholarships.revoke')
  @Post('scholarship-awards/:id/revoke')
  @HttpCode(200)
  revoke(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(reasonSchema)) b: In<typeof reasonSchema>, @CurrentActor() actor: Actor) {
    return this.fees.revoke(id, b.reason, actor);
  }
}
