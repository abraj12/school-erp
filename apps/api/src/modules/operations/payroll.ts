import { Body, Controller, Get, Header, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, StreamableFile, type OnModuleInit } from '@nestjs/common';
import {
  bankAccountSchema, payrollAdjustmentSchema, payrollRunSchema, ruleActiveSchema, salaryComponentSchema, salaryStructureSchema, statutoryRuleSchema,
  type BankAccountView, type PayrollRunListItem, type PayrollRunView, type PayslipView, type SalaryComponentView, type SalaryStructureView, type StatutoryRuleView,
} from '@erp/contracts';
import PDFDocument from 'pdfkit';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Config } from '../../common/config.js';
import { FieldCrypto } from '../../common/crypto.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { PayrollStatus, Prisma, SalaryComponentKind } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Approvals } from '../finance/approvals.js';
import { accountId, post } from '../finance/ledger.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { leaveDates } from './hr.js';
import { fullName, isoDay, isUniqueViolation, list, myEmployee } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;
type Line = PayslipView['lines'][number] & { componentId: string; account: string };

const ACCOUNT_FOR: Record<SalaryComponentKind, string> = { EARNING: 'SALARY_EXPENSE', DEDUCTION: 'STATUTORY_PAYABLE', EMPLOYER_CONTRIBUTION: 'STATUTORY_PAYABLE' };
const csvField = (v: string) => {
  // A leading =, +, - or @ would be run as a formula by a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

@Injectable()
export class Payroll implements OnModuleInit {
  private readonly crypto: FieldCrypto;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) config: Config,
    private readonly approvals: Approvals,
  ) {
    this.crypto = new FieldCrypto(config.FIELD_ENCRYPTION_KEY);
  }

  onModuleInit() {
    this.approvals.register('PAYROLL', {
      approve: async (tx, c) => {
        const run = await tx.payrollRun.findUniqueOrThrow({ where: { id: c.entityId } });
        if (run.preparedBy === c.actor.userId || run.verifiedBy === c.actor.userId) throw this.sameperson();
        const r = await tx.payrollRun.updateMany({ where: { id: c.entityId, status: 'VERIFIED' }, data: { status: 'APPROVED', approvedBy: c.actor.userId, updatedBy: c.actor.userId } });
        if (r.count === 0) throw errors.rule('INVALID_TRANSITION', 'This payroll is no longer waiting for approval.');
      },
      reject: async (tx, c) => void (await tx.payrollRun.update({ where: { id: c.entityId }, data: { status: 'DRAFT', preparedBy: null, verifiedBy: null, returnComment: c.comment, updatedBy: c.actor.userId } })),
    });
  }

  private sameperson() {
    return errors.rule('SEPARATION_OF_DUTIES', 'Preparing, verifying and approving payroll have to be done by three different people.');
  }

  private today() {
    return istDate(this.clock.now());
  }

  // ---- set-up

  async components(): Promise<SalaryComponentView[]> {
    const rows = await this.db.salaryComponent.findMany({ where: { archivedAt: null }, orderBy: { id: 'asc' } });
    return rows.map((c) => ({ id: c.id, code: c.code, name: c.name, kind: c.kind, prorated: c.prorated }));
  }

  async createComponent(input: In<typeof salaryComponentSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (await tx.salaryComponent.count({ where: { code: input.code } })) throw errors.conflict('COMPONENT_EXISTS', 'A salary component with this code already exists.');
      const code = ACCOUNT_FOR[input.kind];
      await tx.$executeRaw`
        INSERT INTO ledger_accounts (code, name, type)
        VALUES (${code}, ${code === 'SALARY_EXPENSE' ? 'Salaries' : 'Statutory dues payable'}, ${code === 'SALARY_EXPENSE' ? 'EXPENSE' : 'LIABILITY'}::"AccountType")
        ON CONFLICT (code) DO NOTHING`;
      return tx.salaryComponent.create({ data: { ...input, ledgerAccountId: await accountId(tx, code), createdBy: actor.userId }, select: { id: true } });
    });
  }

  async rules(): Promise<StatutoryRuleView[]> {
    const rows = await this.db.statutoryRule.findMany({ include: { component: true }, orderBy: { code: 'asc' } });
    return rows.map((r) => ({
      id: r.id, code: r.code, name: r.name, component: r.component.name, basis: r.basis as string[], percentBps: r.percentBps,
      baseCap: r.baseCap === null ? null : Number(r.baseCap), slabs: r.slabs as StatutoryRuleView['slabs'],
      minGross: r.minGross === null ? null : Number(r.minGross), maxGross: r.maxGross === null ? null : Number(r.maxGross), active: r.active,
    }));
  }

  async createRule(input: In<typeof statutoryRuleSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const component = await tx.salaryComponent.findFirst({ where: { id: input.componentId, archivedAt: null } });
      if (!component) throw errors.notFound();
      if (component.kind === 'EARNING') throw errors.rule('NOT_A_DEDUCTION', 'A rule works out a deduction or the school\'s contribution, not an earning.');
      const codes = new Set((await tx.salaryComponent.findMany({ where: { kind: 'EARNING', archivedAt: null }, select: { code: true } })).map((c) => c.code));
      const unknown = input.basis.filter((c) => !codes.has(c));
      if (unknown.length) throw errors.rule('UNKNOWN_EARNING', `These are not earnings: ${unknown.join(', ')}.`);
      if ((await tx.statutoryRule.count({ where: { OR: [{ code: input.code }, { componentId: input.componentId }] } })) > 0) {
        throw errors.conflict('RULE_EXISTS', 'There is already a rule with this code, or for this component.');
      }
      const r = await tx.statutoryRule.create({
        data: {
          code: input.code, name: input.name, componentId: input.componentId, basis: input.basis, percentBps: input.percentBps ?? null,
          baseCap: input.baseCap ?? null, ...(input.slabs ? { slabs: input.slabs } : {}), minGross: input.minGross ?? null, maxGross: input.maxGross ?? null, createdBy: actor.userId,
        },
        select: { id: true },
      });
      await audit(tx, actor, { action: 'statutory_rule.created', entityType: 'statutory_rule', entityId: r.id, after: { code: input.code } });
      return r;
    });
  }

  async setRuleActive(id: string, active: boolean, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.statutoryRule.updateMany({ where: { id }, data: { active, updatedBy: actor.userId } });
      if (r.count === 0) throw errors.notFound();
      await audit(tx, actor, { action: active ? 'statutory_rule.activated' : 'statutory_rule.deactivated', entityType: 'statutory_rule', entityId: id });
      return { id, active };
    });
  }

  async structure(employeeId: string): Promise<SalaryStructureView | null> {
    const s = await this.db.salaryStructure.findFirst({ where: { employeeId }, orderBy: { effectiveFrom: 'desc' } });
    return s ? { effectiveFrom: isoDay(s.effectiveFrom), components: s.components as SalaryStructureView['components'] } : null;
  }

  async setStructure(employeeId: string, input: In<typeof salaryStructureSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.employee.count({ where: { id: employeeId } }))) throw errors.notFound();
      if ((await tx.salaryComponent.count({ where: { id: { in: input.components.map((c) => c.componentId) }, archivedAt: null } })) !== input.components.length) throw errors.notFound();
      const effectiveFrom = new Date(input.effectiveFrom);
      await tx.salaryStructure.upsert({
        where: { employeeId_effectiveFrom: { employeeId, effectiveFrom } },
        create: { employeeId, effectiveFrom, components: input.components, createdBy: actor.userId },
        update: { components: input.components, updatedBy: actor.userId },
      });
      // Amounts stay out of the audit log; who changed whose salary, and when, is what it records.
      await audit(tx, actor, { action: 'salary_structure.set', entityType: 'employee', entityId: employeeId, after: { effectiveFrom: input.effectiveFrom } });
      return { employeeId };
    });
  }

  async bankAccount(employeeId: string): Promise<BankAccountView | null> {
    const b = await this.db.employeeBankAccount.findUnique({ where: { employeeId } });
    return b ? { last4: b.last4, verified: b.verifiedBy !== null } : null;
  }

  async setBankAccount(employeeId: string, input: In<typeof bankAccountSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.employee.count({ where: { id: employeeId } }))) throw errors.notFound();
      const data = { dataEncrypted: this.crypto.encrypt(JSON.stringify(input)), last4: input.accountNumber.slice(-4), enteredBy: actor.userId!, verifiedBy: null, verifiedAt: null };
      await tx.employeeBankAccount.upsert({ where: { employeeId }, create: { employeeId, ...data, createdBy: actor.userId }, update: { ...data, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'employee_bank_account.set', entityType: 'employee', entityId: employeeId, after: { last4: data.last4 } });
      return { last4: data.last4, verified: false };
    });
  }

  async verifyBankAccount(employeeId: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const b = await tx.employeeBankAccount.findUnique({ where: { employeeId } });
      if (!b) throw errors.notFound();
      if (b.enteredBy === actor.userId) throw errors.rule('SEPARATION_OF_DUTIES', 'Bank details have to be verified by somebody other than the person who entered them.');
      // Conditional on the ciphertext, so details swapped a moment ago are not verified unseen.
      const r = await tx.employeeBankAccount.updateMany({ where: { id: b.id, dataEncrypted: b.dataEncrypted }, data: { verifiedBy: actor.userId, verifiedAt: this.clock.now(), updatedBy: actor.userId } });
      if (r.count === 0) throw errors.conflict('CHANGED', 'These bank details have just changed. Look at them again.');
      await audit(tx, actor, { action: 'employee_bank_account.verified', entityType: 'employee', entityId: employeeId });
      return { last4: b.last4, verified: true };
    });
  }

  async addAdjustment(input: In<typeof payrollAdjustmentSchema>, actor: Actor) {
    if (!(await this.db.employee.count({ where: { id: input.employeeId } }))) throw errors.notFound();
    if (!(await this.db.salaryComponent.count({ where: { id: input.componentId, archivedAt: null } }))) throw errors.notFound();
    return this.db.payrollAdjustment.create({ data: { ...input, createdBy: actor.userId }, select: { id: true } });
  }

  // ---- the run

  private async compute(tx: Tx, month: string): Promise<Omit<Prisma.PayslipCreateManyInput, 'runId'>[]> {
    const start = new Date(`${month}-01`);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
    const daysInMonth = end.getUTCDate();
    const components = new Map((await tx.salaryComponent.findMany({ include: { ledgerAccount: true } })).map((c) => [c.id, c]));
    const rules = await tx.statutoryRule.findMany({ where: { active: true }, orderBy: { code: 'asc' } });
    const employees = await tx.employee.findMany({
      where: { joinedOn: { lte: end }, OR: [{ exitedOn: null }, { exitedOn: { gte: start } }] },
      include: {
        person: true,
        salaryStructureEmployee: { where: { effectiveFrom: { lte: end } }, orderBy: { effectiveFrom: 'desc' }, take: 1 },
        staffAttendanceEmployee: { where: { date: { gte: start, lte: end } } },
        staffLeaveRequestEmployee: { where: { status: 'APPROVED', fromDate: { lte: end }, toDate: { gte: start }, leaveType: { paid: false } } },
        payrollAdjustmentEmployee: { where: { month } },
      },
      orderBy: { employeeCode: 'asc' },
    });
    const missing = employees.filter((e) => e.salaryStructureEmployee.length === 0);
    if (missing.length) throw errors.rule('SALARY_MISSING', `Enter a salary for these people before running payroll: ${missing.map((e) => fullName(e.person)).join(', ')}.`);

    return employees.map((e) => {
      const from = e.joinedOn > start ? e.joinedOn : start;
      const to = e.exitedOn && e.exitedOn < end ? e.exitedOn : end;
      const employed = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
      const [first, last] = [isoDay(from), isoDay(to)];
      // Loss of pay: each date counts once, at most a full day.
      const lost = new Map<string, number>();
      for (const a of e.staffAttendanceEmployee) {
        const d = isoDay(a.date);
        if (d < first || d > last) continue;
        if (a.status === 'ABSENT') lost.set(d, 1);
        if (a.status === 'HALF_DAY' && a.source !== 'LEAVE') lost.set(d, 0.5);
      }
      for (const r of e.staffLeaveRequestEmployee) {
        for (const d of leaveDates(isoDay(r.fromDate), isoDay(r.toDate))) {
          if (d >= first && d <= last) lost.set(d, r.halfDay ? 0.5 : 1);
        }
      }
      const lopDays = [...lost.values()].reduce((a, b) => a + b, 0);
      const factor = (employed - lopDays) / daysInMonth;
      const lines: Line[] = [];
      const add = (componentId: string, amount: number, name?: string) => {
        const c = components.get(componentId)!;
        lines.push({ componentId, name: name ?? c.name, kind: c.kind, amount, account: c.ledgerAccount.code });
      };
      for (const c of e.salaryStructureEmployee[0]!.components as SalaryStructureView['components']) {
        add(c.componentId, components.get(c.componentId)!.prorated ? Math.round(c.amount * factor) : c.amount);
      }
      for (const a of e.payrollAdjustmentEmployee) add(a.componentId, Number(a.amount), `${components.get(a.componentId)!.name}: ${a.note}`);
      // The school's own rates fill in what the salary does not state; a figure entered for the person wins.
      const earned = lines.filter((l) => l.kind === 'EARNING');
      const grossSoFar = earned.reduce((a, l) => a + l.amount, 0);
      for (const r of rules) {
        if (lines.some((l) => l.componentId === r.componentId)) continue;
        if ((r.minGross !== null && grossSoFar < Number(r.minGross)) || (r.maxGross !== null && grossSoFar > Number(r.maxGross))) continue;
        const basis = r.basis as string[];
        const base = earned.filter((l) => basis.length === 0 || basis.includes(components.get(l.componentId)!.code)).reduce((a, l) => a + l.amount, 0);
        const capped = r.baseCap === null ? base : Math.min(base, Number(r.baseCap));
        let amount = 0;
        if (r.percentBps !== null) amount = Math.round((capped * r.percentBps) / 10_000);
        else {
          const slab = (r.slabs as { upTo: number | null; amount: number }[]).find((x) => x.upTo === null || base <= x.upTo);
          amount = slab?.amount ?? 0;
        }
        if (amount > 0) add(r.componentId, amount, r.name);
      }
      const total = (kind: SalaryComponentKind) => lines.filter((l) => l.kind === kind).reduce((s, l) => s + l.amount, 0);
      const [gross, deductions, employerCost] = [total('EARNING'), total('DEDUCTION'), total('EMPLOYER_CONTRIBUTION')];
      if (deductions > gross) throw errors.rule('NEGATIVE_PAY', `Deductions for ${fullName(e.person)} come to more than their pay this month. Check their salary and adjustments.`);
      return { employeeId: e.id, snapshot: { employee: fullName(e.person), lines } as unknown as Prisma.InputJsonObject, gross, deductions, employerCost, net: gross - deductions, lopDays };
    });
  }

  async create(month: string, actor: Actor) {
    try {
      return await this.db.$transaction(async (tx) => {
        if (!(await tx.staffMonthLock.count({ where: { month } }))) throw errors.rule('MONTH_NOT_LOCKED', `Lock staff attendance for ${month} first, so it cannot change under the payroll.`);
        if (await tx.payrollRun.count({ where: { month, status: { not: 'CANCELLED' } } })) throw errors.conflict('RUN_EXISTS', `There is already a payroll for ${month}.`);
        const slips = await this.compute(tx, month);
        const run = await tx.payrollRun.create({ data: { month, createdBy: actor.userId }, select: { id: true } });
        await tx.payslip.createMany({ data: slips.map((s) => ({ ...s, runId: run.id, createdBy: actor.userId })) });
        await audit(tx, actor, { action: 'payroll_run.created', entityType: 'payroll_run', entityId: run.id, after: { month, employees: slips.length } });
        return run;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('RUN_EXISTS', `There is already a payroll for ${month}.`);
      throw e;
    }
  }

  async recompute(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM payroll_runs WHERE id = ${id}::uuid FOR UPDATE`;
      const run = await tx.payrollRun.findUnique({ where: { id } });
      if (!run) throw errors.notFound();
      if (run.status !== 'DRAFT') throw errors.rule('INVALID_TRANSITION', 'Only a draft payroll can be calculated again.');
      const slips = await this.compute(tx, run.month);
      await tx.payslip.deleteMany({ where: { runId: id } });
      await tx.payslip.createMany({ data: slips.map((s) => ({ ...s, runId: id, createdBy: actor.userId })) });
      return { id };
    });
  }

  async runs(): Promise<PayrollRunListItem[]> {
    const rows = await this.db.payrollRun.findMany({ orderBy: { month: 'desc' } });
    return rows.map((r) => ({ id: r.id, month: r.month, status: r.status }));
  }

  async get(id: string): Promise<PayrollRunView> {
    const r = await this.db.payrollRun.findUnique({
      where: { id },
      include: { payslipRun: { orderBy: { id: 'asc' }, include: { employee: { include: { person: true, employeeBankAccountEmployee: true } } } } },
    });
    if (!r) throw errors.notFound();
    return {
      id, month: r.month, status: r.status, returnComment: r.returnComment,
      payslips: r.payslipRun.map((p) => this.slipView(p, r.month)),
      notInBankFile: r.payslipRun.filter((p) => !p.employee.employeeBankAccountEmployee?.verifiedBy).map((p) => (p.snapshot as { employee: string }).employee),
    };
  }

  private slipView(p: { id: string; snapshot: Prisma.JsonValue; gross: bigint; deductions: bigint; employerCost: bigint; net: bigint; lopDays: Prisma.Decimal }, month: string): PayslipView {
    const s = p.snapshot as unknown as { employee: string; lines: Line[] };
    return { id: p.id, employee: s.employee, month, gross: Number(p.gross), deductions: Number(p.deductions), employerCost: Number(p.employerCost), net: Number(p.net), lopDays: Number(p.lopDays), lines: s.lines.map((l) => ({ name: l.name, kind: l.kind, amount: l.amount })) };
  }

  private async move(tx: Tx, id: string, from: PayrollStatus, data: Prisma.PayrollRunUncheckedUpdateManyInput) {
    const r = await tx.payrollRun.updateMany({ where: { id, status: from }, data });
    if (r.count === 0) {
      const run = await tx.payrollRun.findUnique({ where: { id }, select: { status: true } });
      if (!run) throw errors.notFound();
      throw errors.rule('INVALID_TRANSITION', `This payroll is ${run.status}. This step comes when it is ${from}.`);
    }
  }

  async prepare(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await this.move(tx, id, 'DRAFT', { status: 'PREPARED', preparedBy: actor.userId, returnComment: null });
      await audit(tx, actor, { action: 'payroll_run.prepared', entityType: 'payroll_run', entityId: id });
      return { status: 'PREPARED' as const };
    });
  }

  async verify(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const run = await tx.payrollRun.findUnique({ where: { id } });
      if (!run) throw errors.notFound();
      if (run.preparedBy === actor.userId) throw this.sameperson();
      await this.move(tx, id, 'PREPARED', { status: 'VERIFIED', verifiedBy: actor.userId });
      await this.approvals.submit(tx, { process: 'PAYROLL', entityType: 'payroll_run', entityId: id, summary: `Payroll for ${run.month}`, actor });
      await audit(tx, actor, { action: 'payroll_run.verified', entityType: 'payroll_run', entityId: id });
      return { status: 'VERIFIED' as const };
    });
  }

  async postRun(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await this.move(tx, id, 'APPROVED', { status: 'POSTED', updatedBy: actor.userId });
      const run = await tx.payrollRun.findUniqueOrThrow({ where: { id }, include: { payslipRun: true } });
      const totals = new Map<string, { debit: number; credit: number }>();
      const add = (account: string, side: 'debit' | 'credit', amount: number) => {
        const t = totals.get(account) ?? { debit: 0, credit: 0 };
        t[side] += amount;
        totals.set(account, t);
      };
      for (const p of run.payslipRun) {
        for (const l of (p.snapshot as unknown as { lines: Line[] }).lines) {
          if (l.kind === 'EARNING') add(l.account, 'debit', l.amount);
          if (l.kind === 'DEDUCTION') add(l.account, 'credit', l.amount);
          if (l.kind === 'EMPLOYER_CONTRIBUTION') {
            add('SALARY_EXPENSE', 'debit', l.amount);
            add(l.account, 'credit', l.amount);
          }
        }
        add('SALARY_PAYABLE', 'credit', Number(p.net));
      }
      await tx.$executeRaw`
        INSERT INTO ledger_accounts (code, name, type) VALUES
          ('SALARY_EXPENSE', 'Salaries', 'EXPENSE'), ('SALARY_PAYABLE', 'Salaries payable', 'LIABILITY')
        ON CONFLICT (code) DO NOTHING`;
      await post(tx, {
        date: this.today(), memo: `Payroll for ${run.month}`, sourceType: 'payroll_run', sourceId: id, userId: actor.userId,
        lines: [...totals].map(([account, t]) => ({ account, ...t })),
      });
      await audit(tx, actor, { action: 'payroll_run.posted', entityType: 'payroll_run', entityId: id });
      return { status: 'POSTED' as const };
    });
  }

  async pay(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await this.move(tx, id, 'POSTED', { status: 'PAID', updatedBy: actor.userId });
      const run = await tx.payrollRun.findUniqueOrThrow({ where: { id } });
      const sum = await tx.payslip.aggregate({ where: { runId: id, employee: { employeeBankAccountEmployee: { verifiedBy: { not: null } } } }, _sum: { net: true } });
      const paid = Number(sum._sum.net ?? 0n);
      if (paid > 0) {
        await post(tx, {
          date: this.today(), memo: `Salaries paid for ${run.month}`, sourceType: 'payroll_run', sourceId: id, userId: actor.userId,
          lines: [{ account: 'SALARY_PAYABLE', debit: paid }, { account: 'BANK', credit: paid }],
        });
      }
      await audit(tx, actor, { action: 'payroll_run.paid', entityType: 'payroll_run', entityId: id });
      return { status: 'PAID' as const, paid };
    });
  }

  async bankFile(id: string, actor: Actor): Promise<string> {
    const run = await this.db.payrollRun.findUnique({
      where: { id },
      include: { payslipRun: { include: { employee: { include: { employeeBankAccountEmployee: true } } } } },
    });
    if (!run) throw errors.notFound();
    if (run.status !== 'POSTED' && run.status !== 'PAID') throw errors.rule('INVALID_TRANSITION', 'The bank file is available once the payroll has been posted.');
    const lines = ['name,account_number,ifsc,amount'];
    for (const p of run.payslipRun) {
      const b = p.employee.employeeBankAccountEmployee;
      if (!b?.verifiedBy || p.net <= 0n) continue;
      const d = JSON.parse(this.crypto.decrypt(b.dataEncrypted)) as { holder: string; accountNumber: string; ifsc: string };
      lines.push([csvField(d.holder), d.accountNumber, d.ifsc, (Number(p.net) / 100).toFixed(2)].join(','));
    }
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'payroll_run.bank_file_downloaded', entityType: 'payroll_run', entityId: id }));
    return lines.join('\n') + '\n';
  }

  /**
   * A payslip as a PDF. A person gets their own once the salary has been paid; payroll staff can print any.
   * The school's own contributions are left off: they are not part of what the person was paid.
   */
  async payslipPdf(id: string, own: { personId: string } | null, actor: Actor): Promise<StreamableFile> {
    const slip = await this.db.payslip.findFirst({
      where: { id, ...(own ? { employee: { personId: own.personId }, run: { status: 'PAID' as const } } : {}) },
      include: { run: true, employee: { include: { person: true, department: true } } },
    });
    if (!slip) throw errors.notFound();
    const school = await this.db.schoolProfile.findFirst({ select: { name: true } });
    const lines = (slip.snapshot as unknown as { lines: Line[] }).lines;
    const money = (paise: number | bigint) => (Number(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Payslip, ${slip.run.month}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (x: Buffer) => chunks.push(x));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc.font('Helvetica-Bold').fontSize(16).text(school?.name ?? 'School', { align: 'center' }).moveDown(0.3);
    doc.fontSize(12).text(`Payslip for ${slip.run.month}`, { align: 'center' }).moveDown(1.5);
    doc.font('Helvetica').fontSize(10);
    doc.text(`Name: ${fullName(slip.employee.person)}`);
    doc.text(`Employee code: ${slip.employee.employeeCode}`);
    doc.text(`Designation: ${slip.employee.designation}${slip.employee.department ? `, ${slip.employee.department.name}` : ''}`);
    doc.text(`Days without pay this month: ${Number(slip.lopDays)}`).moveDown();
    const section = (title: string, kind: SalaryComponentKind, total: bigint, totalLabel: string) => {
      doc.font('Helvetica-Bold').text(title).moveDown(0.2);
      doc.font('Helvetica');
      for (const l of lines.filter((x) => x.kind === kind)) doc.text(`${l.name}: Rs. ${money(l.amount)}`);
      doc.font('Helvetica-Bold').text(`${totalLabel}: Rs. ${money(total)}`).moveDown();
    };
    section('Earnings', 'EARNING', slip.gross, 'Gross pay');
    section('Deductions', 'DEDUCTION', slip.deductions, 'Total deductions');
    doc.fontSize(13).text(`Net pay: Rs. ${money(slip.net)}`).moveDown(2);
    doc.font('Helvetica').fontSize(8).text('This is a computer-generated payslip.');
    doc.end();
    const bytes = await done;
    await this.db.$transaction((tx) => audit(tx, actor, { action: 'payslip.downloaded', entityType: 'payslip', entityId: id }));
    return new StreamableFile(bytes, { type: 'application/pdf', disposition: `attachment; filename="payslip-${slip.run.month}.pdf"` });
  }

  async myPayslips(personId: string): Promise<PayslipView[]> {
    const me = await myEmployee(this.db, personId);
    const rows = await this.db.payslip.findMany({ where: { employeeId: me.id, run: { status: 'PAID' } }, include: { run: true }, orderBy: { id: 'desc' }, take: 60 });
    return rows.map((p) => ({ ...this.slipView(p, p.run.month), employerCost: Number(p.employerCost) }));
  }
}

@Controller()
export class PayrollController {
  constructor(private readonly payroll: Payroll) {}

  @RequirePermission('payroll.read')
  @Get('salary-components')
  async components() {
    return list(await this.payroll.components());
  }

  @RequirePermission('payroll.prepare')
  @Post('salary-components')
  createComponent(@Body(new Valid(salaryComponentSchema)) b: In<typeof salaryComponentSchema>, @CurrentActor() actor: Actor) {
    return this.payroll.createComponent(b, actor);
  }

  @RequirePermission('payroll.read')
  @Get('statutory-rules')
  async rules() {
    return list(await this.payroll.rules());
  }

  @RequirePermission('payroll.prepare')
  @Post('statutory-rules')
  createRule(@Body(new Valid(statutoryRuleSchema)) b: In<typeof statutoryRuleSchema>, @CurrentActor() actor: Actor) {
    return this.payroll.createRule(b, actor);
  }

  @RequirePermission('payroll.prepare')
  @Post('statutory-rules/:id/active')
  @HttpCode(200)
  setRuleActive(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(ruleActiveSchema)) b: In<typeof ruleActiveSchema>, @CurrentActor() actor: Actor) {
    return this.payroll.setRuleActive(id, b.active, actor);
  }

  @RequirePermission('payroll.read')
  @Get('employees/:id/salary-structure')
  async structure(@Param('id', ParseUUIDPipe) id: string) {
    return { structure: await this.payroll.structure(id) };
  }

  @RequirePermission('payroll.prepare')
  @Put('employees/:id/salary-structure')
  setStructure(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(salaryStructureSchema)) b: In<typeof salaryStructureSchema>, @CurrentActor() actor: Actor) {
    return this.payroll.setStructure(id, b, actor);
  }

  @RequirePermission('payroll.read')
  @Get('employees/:id/bank-account')
  bankAccount(@Param('id', ParseUUIDPipe) id: string) {
    return this.payroll.bankAccount(id);
  }

  @RequirePermission('payroll.prepare')
  @Put('employees/:id/bank-account')
  setBankAccount(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(bankAccountSchema)) b: In<typeof bankAccountSchema>, @CurrentActor() actor: Actor) {
    return this.payroll.setBankAccount(id, b, actor);
  }

  @RequirePermission('payroll.verify')
  @Post('employees/:id/bank-account/verify')
  @HttpCode(200)
  verifyBankAccount(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.verifyBankAccount(id, actor);
  }

  @RequirePermission('payroll.prepare')
  @Post('payroll-adjustments')
  addAdjustment(@Body(new Valid(payrollAdjustmentSchema)) b: In<typeof payrollAdjustmentSchema>, @CurrentActor() actor: Actor) {
    return this.payroll.addAdjustment(b, actor);
  }

  @RequirePermission('payroll.read')
  @Get('payroll-runs')
  async runs() {
    return list(await this.payroll.runs());
  }

  @RequirePermission('payroll.prepare')
  @Post('payroll-runs')
  create(@Body(new Valid(payrollRunSchema)) b: In<typeof payrollRunSchema>, @CurrentActor() actor: Actor) {
    return this.payroll.create(b.month, actor);
  }

  @RequirePermission('payroll.read')
  @Get('payroll-runs/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.payroll.get(id);
  }

  @RequirePermission('payroll.prepare')
  @Post('payroll-runs/:id/recompute')
  @HttpCode(200)
  recompute(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.recompute(id, actor);
  }

  @RequirePermission('payroll.prepare')
  @Post('payroll-runs/:id/prepare')
  @HttpCode(200)
  prepare(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.prepare(id, actor);
  }

  @RequirePermission('payroll.verify')
  @Post('payroll-runs/:id/verify')
  @HttpCode(200)
  verify(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.verify(id, actor);
  }

  @RequirePermission('payroll.post')
  @Post('payroll-runs/:id/post')
  @HttpCode(200)
  postRun(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.postRun(id, actor);
  }

  @RequirePermission('payroll.post')
  @Post('payroll-runs/:id/pay')
  @HttpCode(200)
  pay(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.pay(id, actor);
  }

  @RequirePermission('payroll.post')
  @Get('payroll-runs/:id/bank-file.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="salaries.csv"')
  bankFile(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.bankFile(id, actor);
  }

  @RequirePermission('payroll.read')
  @Get('payslips/:id/pdf')
  payslipPdf(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.payroll.payslipPdf(id, null, actor);
  }

  /** Only the caller's own payslip, and only once the salary has been paid. */
  @Authenticated()
  @Get('me/payslips/:id/pdf')
  myPayslipPdf(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.payroll.payslipPdf(id, { personId: ctx.personId }, actor);
  }

  /** Only the caller's own payslips, and only once the salary has been paid. */
  @Authenticated()
  @Get('me/payslips')
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.payroll.myPayslips(ctx.personId));
  }
}
