import { z } from 'zod';

const name = z.string().trim().min(1).max(150);
const reason = z.string().trim().min(3).max(500);
const date = z.iso.date();
/** Money is always a whole number of paise. */
export const paise = z.int().min(1).max(100_000_000_000);

export const feeHeadKinds = ['TUITION', 'ADMISSION', 'EXAM', 'TRANSPORT', 'HOSTEL', 'MESS', 'LIBRARY_FINE', 'OTHER'] as const;
export const createFeeHeadSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/, 'Use capital letters, digits and underscores'),
  name,
  kind: z.enum(feeHeadKinds),
});

export const feeItemSchema = z.object({
  feeHeadId: z.uuid(),
  amount: paise,
  months: z
    .array(z.int().min(1).max(12))
    .min(1)
    .refine((m) => new Set(m).size === m.length, 'A month is listed twice.'),
  dueDay: z.int().min(1).max(28),
  prorate: z.boolean().default(false),
  once: z.boolean().default(false),
});
export const feeStructureSchema = z.object({
  academicYearId: z.uuid(),
  name,
  classId: z.uuid().optional(),
  items: z.array(feeItemSchema).min(1).max(100),
});

export const schemeKinds = ['SCHOLARSHIP', 'CONCESSION', 'SIBLING', 'STAFF_WARD', 'RTE'] as const;
export const createSchemeSchema = z
  .object({ name, kind: z.enum(schemeKinds), calc: z.enum(['FLAT', 'PERCENT']), value: paise, feeHeadIds: z.array(z.uuid()).min(1).max(100) })
  .refine((v) => v.calc !== 'PERCENT' || v.value <= 100, { path: ['value'], message: 'A percentage is between 1 and 100.' });
export const proposeAwardSchema = z.object({ schemeId: z.uuid(), studentId: z.uuid(), academicYearId: z.uuid(), reason });
export const reasonSchema = z.object({ reason });
export const cancelInvoiceSchema = z.object({
  reason,
  /** Move anything already paid against the invoice back to the student's advance balance. */
  releasePayments: z.boolean().default(false),
});

export const approvalDecisionSchema = z
  .object({ decision: z.enum(['APPROVE', 'REJECT']), comment: z.string().trim().min(1).max(500).optional() })
  .refine((v) => v.decision !== 'REJECT' || v.comment, { path: ['comment'], message: 'Say why you are refusing this.' });
export const createDelegationSchema = z
  .object({ toUserId: z.uuid(), validFrom: date, validUntil: date })
  .refine((v) => v.validUntil >= v.validFrom, { path: ['validUntil'], message: 'The last day cannot be before the first.' });

export const invoiceRunSchema = z.object({
  academicYearId: z.uuid(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use the form YYYY-MM'),
  classId: z.uuid().optional(),
});
export const createInvoiceSchema = z.object({
  studentId: z.uuid(),
  academicYearId: z.uuid(),
  dueDate: date,
  lines: z.array(z.object({ feeHeadId: z.uuid(), amount: paise, description: name })).min(1).max(100),
});
export const invoiceQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
  studentId: z.uuid().optional(),
  status: z.enum(['ISSUED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED']).optional(),
});
export const lateFeeRuleSchema = z
  .object({ feeHeadId: z.uuid(), name, graceDays: z.int().min(0).max(365), kind: z.enum(['FLAT', 'PERCENT', 'PER_DAY']), value: paise, cap: paise.optional() })
  .refine((v) => v.kind !== 'PERCENT' || v.value <= 100, { path: ['value'], message: 'A percentage is between 1 and 100.' });

export interface LateFeeRuleView {
  id: string;
  name: string;
  head: string;
  graceDays: number;
  kind: 'FLAT' | 'PERCENT' | 'PER_DAY';
  value: number;
  cap: number | null;
}
export interface FamilyStatement {
  children: { studentId: string; name: string; admissionNo: string; outstanding: number; advance: number }[];
  outstanding: number;
  advance: number;
}
/** Unpaid invoice amounts, grouped by how many days past their due date they are. */
export interface AgeingReport {
  asOf: string;
  notDue: number;
  upTo30: number;
  upTo60: number;
  upTo90: number;
  over90: number;
  total: number;
}
export const expenseFileSchema = z.object({ fileId: z.uuid() });
export const periodUnlockSchema = z.object({ from: date, reason });
export interface LedgerAccountEntries {
  account: string;
  from: string;
  to: string;
  opening: number;
  closing: number;
  lines: { entryNo: string; date: string; memo: string; debit: number; credit: number; balance: number }[];
}

export const counterMethods = ['CASH', 'CHEQUE', 'DD', 'BANK_TRANSFER', 'UPI_COUNTER', 'POS'] as const;
export const counterPaymentSchema = z
  .object({
    studentId: z.uuid(),
    method: z.enum(counterMethods),
    amount: paise,
    invoiceIds: z.array(z.uuid()).max(100).default([]),
    instrumentRef: z.string().trim().min(1).max(100).optional(),
    receivedOn: date,
  })
  .refine((v) => v.method === 'CASH' || v.instrumentRef, { path: ['instrumentRef'], message: 'Enter the cheque number or transaction reference.' });
export const clearPaymentSchema = z.object({ clearedOn: date });
export const paymentQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
  studentId: z.uuid().optional(),
});
export const cashClosingSchema = z.object({ date, counted: z.int().min(0), note: z.string().trim().max(500).optional() });

export const onlineOrderSchema = z.object({ studentId: z.uuid(), invoiceIds: z.array(z.uuid()).max(100).default([]) });
export const onlineConfirmationSchema = z.object({
  orderId: z.string().min(1).max(100),
  paymentId: z.string().min(1).max(100),
  signature: z.string().min(1).max(256),
});

export const createRefundSchema = z.object({ paymentId: z.uuid(), amount: paise, reason });
export const completeRefundSchema = z.object({ reference: name, paidFrom: z.enum(['BANK', 'CASH', 'GATEWAY_CLEARING']) });
export const settlementSchema = z.object({
  providerSettlementId: name,
  amount: paise,
  fees: z.int().min(0),
  tax: z.int().min(0),
  settledOn: date,
  utr: name.optional(),
  providerPaymentIds: z.array(z.string().min(1)).min(1).max(5000),
});

export const createExpenseCategorySchema = z.object({ name });
export const expenseSchema = z.object({ categoryId: z.uuid(), payee: name, amount: paise, incurredOn: date, description: reason });
export const payExpenseSchema = z.object({ paidFrom: z.enum(['BANK', 'CASH']), reference: name, paidOn: date });
export const budgetSchema = z.object({ financialYear: z.string().regex(/^\d{4}-\d{2}$/), categoryId: z.uuid(), amount: paise });
export const financialYearQuerySchema = z.object({ financialYear: z.string().regex(/^\d{4}-\d{2}$/) });

export const voucherSchema = z
  .object({
    date,
    memo: reason,
    lines: z
      .array(
        z
          .object({ accountId: z.uuid(), debit: z.int().min(0).default(0), credit: z.int().min(0).default(0) })
          .refine((l) => (l.debit > 0) !== (l.credit > 0), 'Each line is either a debit or a credit.'),
      )
      .min(2)
      .max(200),
  })
  .refine((v) => v.lines.reduce((s, l) => s + l.debit - l.credit, 0) === 0, { path: ['lines'], message: 'Debits and credits must be equal.' });
export const periodLockSchema = z.object({ throughDate: date, reason });
export const createLedgerAccountSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/, 'Use capital letters, digits and underscores'),
  name,
  type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']),
});
export const asOfQuerySchema = z.object({ asOf: date.optional() });
export const reminderRuleSchema = z.object({ enabled: z.boolean(), offsetDays: z.int().min(-60).max(365) });

export interface FeeHeadView {
  id: string;
  code: string;
  name: string;
  kind: (typeof feeHeadKinds)[number];
  account: string;
}
export interface FeeStructureView {
  id: string;
  name: string;
  academicYearId: string;
  year: string;
  classId: string | null;
  className: string | null;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'RETIRED';
  items: { feeHeadId: string; head: string; amount: number; months: number[]; dueDay: number; prorate: boolean; once: boolean }[];
}
export interface SchemeView {
  id: string;
  name: string;
  kind: (typeof schemeKinds)[number];
  calc: 'FLAT' | 'PERCENT';
  value: number;
  feeHeadIds: string[];
}
export interface AwardView {
  id: string;
  scheme: string;
  studentId: string;
  student: string;
  year: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'REVOKED';
  reason: string;
}
export interface ApprovalItem {
  id: string;
  process: string;
  summary: string;
  amount: number | null;
  requestedBy: string;
  requestedAt: string;
}
export interface InvoiceRunView {
  id: string;
  period: string;
  status: 'PREVIEW' | 'APPROVED' | 'RUNNING' | 'DONE' | 'FAILED';
  invoices: number;
  total: number;
  students: number;
  /** How many invoices the preview planned, so a run in progress can show how far along it is. */
  expected?: number;
  /** Children who use the bus or the hostel in that month but would not be charged for it. */
  unbilled: { service: 'TRANSPORT' | 'HOSTEL' | 'MESS'; student: string }[];
}
export const stopFareSchema = z.object({ feeHeadId: z.uuid().nullable() });
export interface StopFareView {
  stopId: string;
  route: string;
  stop: string;
  feeHeadId: string | null;
}
export interface InvoiceListItem {
  id: string;
  invoiceNo: string;
  studentId: string;
  student: string;
  admissionNo: string;
  period: string;
  dueDate: string;
  total: number;
  paid: number;
  status: 'DRAFT' | 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'CANCELLED';
}
export interface InvoiceView extends InvoiceListItem {
  lines: { id: string; head: string; kind: 'CHARGE' | 'CONCESSION' | 'LATE_FEE' | 'ADJUSTMENT'; amount: number; description: string }[];
}
export interface PaymentListItem {
  id: string;
  receiptNo: string | null;
  studentId: string;
  student: string;
  method: 'ONLINE' | (typeof counterMethods)[number];
  amount: number;
  status: 'INITIATED' | 'PENDING' | 'CAPTURED' | 'FAILED' | 'EXPIRED' | 'BOUNCED' | 'REVERSED';
  receivedOn: string | null;
  instrumentRef: string | null;
  issue: string | null;
}
export interface ReceiptView extends PaymentListItem {
  school: { name: string; legalName: string } | null;
  admissionNo: string;
  allocations: { invoiceNo: string; amount: number }[];
  advance: number;
}
export interface FeeStatementView {
  invoices: InvoiceListItem[];
  payments: PaymentListItem[];
  advance: number;
  outstanding: number;
}
export interface PortalFees {
  outstanding: number;
  advance: number;
  invoices: InvoiceView[];
  receipts: { id: string; receiptNo: string; amount: number; receivedOn: string }[];
  onlinePayments: boolean;
}
export interface OnlineOrder {
  paymentId: string;
  orderId: string;
  amount: number;
  keyId: string;
}
export interface RefundView {
  id: string;
  receiptNo: string | null;
  student: string;
  amount: number;
  reason: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
}
export interface CashClosingView {
  id: string;
  cashier: string;
  date: string;
  expected: number;
  counted: number;
  status: 'OPEN' | 'SUBMITTED' | 'VERIFIED';
  note: string | null;
}
export interface ExpenseView {
  id: string;
  expenseNo: string;
  category: string;
  payee: string;
  amount: number;
  incurredOn: string;
  description: string;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'PAID' | 'CANCELLED';
  mine: boolean;
}
export interface LedgerAccountView {
  id: string;
  code: string;
  name: string;
  type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
}
export interface TrialBalance {
  asOf: string;
  rows: { code: string; name: string; type: string; debit: number; credit: number }[];
  totalDebit: number;
  totalCredit: number;
}
export interface JournalEntryView {
  id: string;
  entryNo: string;
  date: string;
  memo: string;
  source: string;
  reversed: boolean;
  lines: { account: string; debit: number; credit: number }[];
}
export interface BudgetRow {
  category: string;
  budget: number;
  spent: number;
}
export interface ReminderRuleView {
  key: string;
  offsetDays: number;
  enabled: boolean;
}
export interface DefaulterRow {
  studentId: string;
  admissionNo: string;
  student: string;
  outstanding: number;
  oldestDue: string;
  daysOverdue: number;
}
export interface AdminDashboard {
  asOf: string;
  attendance?: { sections: number; submitted: number; absent: number };
  money?: { collectedToday: number; collectedThisMonth: number; outstanding: number };
  admissions?: { newEnquiries: number; openApplications: number };
  approvals: number;
}

export const feeOverrideSchema = z.object({
  studentId: z.uuid(),
  academicYearId: z.uuid(),
  feeHeadId: z.uuid(),
  /** Paise per billing, replacing the standard amount. Zero means this fee is not charged. */
  amount: z.int().min(0).max(100_000_000_000),
  reason,
});
export const bankStatementSchema = z.object({
  lines: z
    .array(z.object({ date, reference: name, description: z.string().trim().max(500), amount: paise }))
    .min(1)
    .max(5000),
});
export const resolveBankLineSchema = z.object({ note: reason });
export const periodQuerySchema = z
  .object({ from: date, to: date })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'The end date cannot be before the start date.' });

export interface FeeOverrideView {
  id: string;
  student: string;
  head: string;
  year: string;
  amount: number;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ENDED';
}
export interface BankLineView {
  id: string;
  date: string;
  reference: string;
  description: string;
  amount: number;
  status: 'MATCHED' | 'UNMATCHED' | 'MISMATCH' | 'RESOLVED';
  matchedTo: string | null;
  note: string | null;
}
export interface MonthEndCheck {
  key: 'trial_balance' | 'fees_receivable' | 'student_advances' | 'gateway_clearing';
  ok: boolean;
  /** What the ledger says, in paise. */
  books: number;
  /** What the invoices, payments and advances say it should be, in paise. */
  records: number;
}
interface StatementLine {
  name: string;
  amount: number;
}
export interface IncomeExpenditure {
  from: string;
  to: string;
  income: StatementLine[];
  totalIncome: number;
  expenditure: StatementLine[];
  totalExpenditure: number;
  surplus: number;
}
export interface BalanceSheet {
  asOf: string;
  assets: StatementLine[];
  totalAssets: number;
  liabilities: StatementLine[];
  totalLiabilities: number;
  equity: StatementLine[];
  totalEquity: number;
}
