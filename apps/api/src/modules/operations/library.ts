import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import {
  bookCopySchema, bookTitleSchema, issueBookSchema, libraryFinesSchema, libraryPolicySchema, returnBookSchema,
  type BookTitleView, type LibraryPolicyView, type LoanView,
} from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import type { LibraryMemberKind, Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { Invoices } from '../finance/invoices.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { fullName, isoDay, isUniqueViolation, list } from './shared.js';

type In<S extends z.ZodType> = z.output<S>;
const addDays = (date: string, n: number) => isoDay(new Date(Date.parse(date) + n * 86_400_000));

@Injectable()
export class Library {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly invoices: Invoices,
  ) {}

  private today() {
    return istDate(this.clock.now());
  }

  async policies(): Promise<LibraryPolicyView[]> {
    const rows = await this.db.libraryPolicy.findMany({ orderBy: { memberKind: 'asc' } });
    return rows.map((p) => ({ memberKind: p.memberKind, maxLoans: p.maxLoans, loanDays: p.loanDays, maxRenewals: p.maxRenewals, finePerDay: Number(p.finePerDay), fineCap: Number(p.fineCap), feeHeadId: p.feeHeadId }));
  }

  async setPolicy(input: In<typeof libraryPolicySchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.libraryPolicy.findUnique({ where: { memberKind: input.memberKind }, select: { maxLoans: true, loanDays: true, maxRenewals: true } });
      const p = await tx.libraryPolicy.upsert({ where: { memberKind: input.memberKind }, create: { ...input, finePerDay: 0, fineCap: 0, createdBy: actor.userId }, update: { ...input, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'library_policy.set', entityType: 'library_policy', entityId: p.id, ...(before ? { before } : {}), after: input });
      return { memberKind: input.memberKind };
    });
  }

  async setFines(input: In<typeof libraryFinesSchema>, actor: Actor) {
    if (!(await this.db.feeHead.count({ where: { id: input.feeHeadId, archivedAt: null } }))) throw errors.notFound();
    return this.db.$transaction(async (tx) => {
      const before = await tx.libraryPolicy.findUnique({ where: { memberKind: 'STUDENT' } });
      if (!before) throw errors.rule('POLICY_MISSING', 'Ask the librarian to set how many books students may borrow first.');
      await tx.libraryPolicy.update({ where: { id: before.id }, data: { ...input, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'library_fines.set', entityType: 'library_policy', entityId: before.id, before: { finePerDay: Number(before.finePerDay), fineCap: Number(before.fineCap), feeHeadId: before.feeHeadId }, after: input });
      return { memberKind: 'STUDENT' as const };
    });
  }

  async titles(): Promise<BookTitleView[]> {
    const rows = await this.db.bookTitle.findMany({ where: { archivedAt: null }, orderBy: { title: 'asc' }, take: 1000, include: { bookCopyTitle: { select: { status: true } } } });
    return rows.map((b) => ({ id: b.id, title: b.title, authors: b.authors, category: b.category, copies: b.bookCopyTitle.length, available: b.bookCopyTitle.filter((c) => c.status === 'AVAILABLE').length }));
  }

  createTitle(input: In<typeof bookTitleSchema>, actor: Actor) {
    return this.db.bookTitle.create({ data: { ...input, isbn: input.isbn ?? null, createdBy: actor.userId }, select: { id: true } });
  }

  async addCopy(titleId: string, input: In<typeof bookCopySchema>, actor: Actor) {
    if (!(await this.db.bookTitle.count({ where: { id: titleId } }))) throw errors.notFound();
    try {
      return await this.db.bookCopy.create({ data: { titleId, accessionNo: input.accessionNo, shelf: input.shelf ?? null, createdBy: actor.userId }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.conflict('COPY_EXISTS', 'A copy with this accession number already exists.');
      throw e;
    }
  }

  private async borrower(tx: Tx, input: In<typeof issueBookSchema>): Promise<{ personId: string; kind: LibraryMemberKind; name: string }> {
    if (input.admissionNo) {
      const s = await tx.student.findFirst({ where: { admissionNo: input.admissionNo, status: 'ACTIVE' }, include: { person: true } });
      if (!s) throw errors.notFound();
      return { personId: s.personId, kind: 'STUDENT', name: fullName(s.person) };
    }
    const e = await tx.employee.findFirst({ where: { employeeCode: input.employeeCode!, status: { in: ['ACTIVE', 'ON_NOTICE'] } }, include: { person: true } });
    if (!e) throw errors.notFound();
    return { personId: e.personId, kind: 'EMPLOYEE', name: fullName(e.person) };
  }

  private async policyFor(tx: Tx, kind: LibraryMemberKind) {
    const p = await tx.libraryPolicy.findUnique({ where: { memberKind: kind } });
    if (!p) throw errors.rule('POLICY_MISSING', `Set how many books ${kind === 'STUDENT' ? 'students' : 'staff'} may borrow, and for how long, before lending.`);
    return p;
  }

  async issue(input: In<typeof issueBookSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      const who = await this.borrower(tx, input);
      // The borrower's row is the lock for their loan count, the copy's row for the copy.
      await tx.$executeRaw`SELECT 1 FROM persons WHERE id = ${who.personId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT 1 FROM book_copies WHERE accession_no = ${input.accessionNo} FOR UPDATE`;
      const copy = await tx.bookCopy.findUnique({ where: { accessionNo: input.accessionNo }, include: { title: true } });
      if (!copy) throw errors.notFound();
      if (copy.status !== 'AVAILABLE') {
        const why = { ON_LOAN: 'is out with somebody', LOST: 'is recorded as lost', DAMAGED: 'is recorded as damaged', WITHDRAWN: 'has been withdrawn' }[copy.status];
        throw errors.rule('COPY_NOT_AVAILABLE', `Copy ${copy.accessionNo} of ${copy.title.title} ${why}.`);
      }
      const policy = await this.policyFor(tx, who.kind);
      const today = this.today();
      if (!input.overrideReason) {
        const open = await tx.loan.findMany({ where: { borrowerId: who.personId, returnedOn: null }, select: { dueOn: true } });
        const late = open.filter((l) => isoDay(l.dueOn) < today).length;
        if (late) throw errors.rule('OVERDUE_BOOKS', `${who.name} has ${late} overdue ${late === 1 ? 'book' : 'books'}. Take ${late === 1 ? 'it' : 'them'} back first, or give a reason for lending anyway.`);
        if (open.length >= policy.maxLoans) throw errors.rule('LOAN_LIMIT', `${who.name} already has ${open.length} of the ${policy.maxLoans} books allowed. Give a reason to lend another.`);
      }
      const dueOn = addDays(today, policy.loanDays);
      const loan = await tx.loan.create({ data: { copyId: copy.id, borrowerId: who.personId, memberKind: who.kind, issuedOn: new Date(today), dueOn: new Date(dueOn), overrideReason: input.overrideReason ?? null, createdBy: actor.userId }, select: { id: true } });
      await tx.bookCopy.update({ where: { id: copy.id }, data: { status: 'ON_LOAN', updatedBy: actor.userId } });
      if (input.overrideReason) await audit(tx, actor, { action: 'loan.override', entityType: 'loan', entityId: loan.id, reason: input.overrideReason });
      return { id: loan.id, title: copy.title.title, borrower: who.name, dueOn };
    });
  }

  async giveBack(input: In<typeof returnBookSchema>, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM book_copies WHERE accession_no = ${input.accessionNo} FOR UPDATE`;
      const copy = await tx.bookCopy.findUnique({ where: { accessionNo: input.accessionNo }, include: { title: true, loanCopy: { where: { returnedOn: null } } } });
      if (!copy) throw errors.notFound();
      const loan = copy.loanCopy[0];
      if (!loan) throw errors.rule('NOT_ON_LOAN', `Copy ${copy.accessionNo} of ${copy.title.title} is not recorded as being out with anybody.`);
      const today = this.today();
      const policy = await this.policyFor(tx, loan.memberKind);
      const daysLate = Math.max(0, Math.round((Date.parse(today) - loan.dueOn.getTime()) / 86_400_000));
      const fine = loan.memberKind === 'STUDENT' ? Math.min(daysLate * Number(policy.finePerDay), Number(policy.fineCap)) : 0;
      let invoiceId: string | null = null;
      if (fine > 0) {
        const enrollment = await tx.enrollment.findFirst({ where: { student: { personId: loan.borrowerId } }, orderBy: { joinedOn: 'desc' } });
        if (!enrollment || !policy.feeHeadId) throw errors.rule('FINE_NOT_POSSIBLE', 'A fine is due, but it cannot be invoiced: the student has no class on record or no fee head is set for fines. Fix that and scan the book again.');
        invoiceId = (await this.invoices.issue(tx, {
          studentId: enrollment.studentId, academicYearId: enrollment.academicYearId, periodKey: 'library-fine', dueDate: addDays(today, 14),
          lines: [{ feeHeadId: policy.feeHeadId, amount: fine, description: `Library fine: ${copy.title.title}, ${daysLate} ${daysLate === 1 ? 'day' : 'days'} late`, kind: 'CHARGE', sourceKey: `loan:${loan.id}` }],
        }, actor)).id;
        await audit(tx, actor, { action: 'loan.fine_invoiced', entityType: 'loan', entityId: loan.id, after: { invoiceId, fine, daysLate } });
      }
      await tx.loan.update({ where: { id: loan.id }, data: { returnedOn: new Date(today), fine, fineInvoiceId: invoiceId, updatedBy: actor.userId } });
      await tx.bookCopy.update({ where: { id: copy.id }, data: { status: input.condition === 'OK' ? 'AVAILABLE' : input.condition, updatedBy: actor.userId } });
      return { daysLate, fine };
    });
  }

  async renew(id: string, actor: Actor) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM loans WHERE id = ${id}::uuid FOR UPDATE`;
      const loan = await tx.loan.findFirst({ where: { id, returnedOn: null } });
      if (!loan) throw errors.notFound();
      const policy = await this.policyFor(tx, loan.memberKind);
      if (isoDay(loan.dueOn) < this.today()) throw errors.rule('OVERDUE_BOOKS', 'This book is already overdue. It has to come back before it can go out again.');
      if (loan.renewals >= policy.maxRenewals) throw errors.rule('RENEWAL_LIMIT', `This book has been renewed ${loan.renewals} ${loan.renewals === 1 ? 'time' : 'times'}, which is the most allowed.`);
      const dueOn = addDays(isoDay(loan.dueOn), policy.loanDays);
      await tx.loan.update({ where: { id }, data: { dueOn: new Date(dueOn), renewals: { increment: 1 }, updatedBy: actor.userId } });
      return { dueOn };
    });
  }

  private async views(where: Prisma.LoanWhereInput): Promise<LoanView[]> {
    const today = this.today();
    const rows = await this.db.loan.findMany({ where: { ...where, returnedOn: null }, orderBy: { dueOn: 'asc' }, take: 500, include: { borrower: true, copy: { include: { title: true } } } });
    return rows.map((l) => ({ id: l.id, accessionNo: l.copy.accessionNo, title: l.copy.title.title, borrower: fullName(l.borrower), dueOn: isoDay(l.dueOn), overdue: isoDay(l.dueOn) < today }));
  }

  open() {
    return this.views({});
  }

  mine(personId: string) {
    return this.views({ borrowerId: personId });
  }

  async forChild(personId: string, studentId: string) {
    const link = await this.db.studentGuardian.findFirst({ where: { studentId, portalAccess: true, guardian: { personId } }, select: { student: { select: { personId: true } } } });
    if (!link) throw errors.notFound();
    return this.views({ borrowerId: link.student.personId });
  }
}

@Controller()
export class LibraryController {
  constructor(private readonly library: Library) {}

  @RequirePermission('library.manage')
  @Get('library/policies')
  async policies() {
    return list(await this.library.policies());
  }

  @RequirePermission('library.manage')
  @Put('library/policies')
  setPolicy(@Body(new Valid(libraryPolicySchema)) b: In<typeof libraryPolicySchema>, @CurrentActor() actor: Actor) {
    return this.library.setPolicy(b, actor);
  }

  @RequirePermission('fees.manage')
  @Put('library/fines')
  setFines(@Body(new Valid(libraryFinesSchema)) b: In<typeof libraryFinesSchema>, @CurrentActor() actor: Actor) {
    return this.library.setFines(b, actor);
  }

  @RequirePermission('library.manage')
  @Get('library/titles')
  async titles() {
    return list(await this.library.titles());
  }

  @RequirePermission('library.manage')
  @Post('library/titles')
  createTitle(@Body(new Valid(bookTitleSchema)) b: In<typeof bookTitleSchema>, @CurrentActor() actor: Actor) {
    return this.library.createTitle(b, actor);
  }

  @RequirePermission('library.manage')
  @Post('library/titles/:id/copies')
  addCopy(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(bookCopySchema)) b: In<typeof bookCopySchema>, @CurrentActor() actor: Actor) {
    return this.library.addCopy(id, b, actor);
  }

  @RequirePermission('library.manage')
  @Get('library/loans')
  async open() {
    return list(await this.library.open());
  }

  @RequirePermission('library.manage')
  @Post('library/loans')
  issue(@Body(new Valid(issueBookSchema)) b: In<typeof issueBookSchema>, @CurrentActor() actor: Actor) {
    return this.library.issue(b, actor);
  }

  @RequirePermission('library.manage')
  @Post('library/loans/:id/renew')
  @HttpCode(200)
  renew(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.library.renew(id, actor);
  }

  @RequirePermission('library.manage')
  @Post('library/returns')
  @HttpCode(200)
  giveBack(@Body(new Valid(returnBookSchema)) b: In<typeof returnBookSchema>, @CurrentActor() actor: Actor) {
    return this.library.giveBack(b, actor);
  }

  /** Only books the caller has out themselves. */
  @Authenticated()
  @Get('me/loans')
  async mine(@Auth() ctx: AuthContext) {
    return list(await this.library.mine(ctx.personId));
  }

  /** Only for a student the caller is linked to with portal access. */
  @Authenticated()
  @Get('me/children/:id/loans')
  async child(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return list(await this.library.forChild(ctx.personId, id));
  }
}
