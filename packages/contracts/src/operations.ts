import { z } from 'zod';

const name = z.string().trim().min(1).max(150);
const text = z.string().trim().min(3).max(2000);
const date = z.iso.date();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month such as 2027-06');
const paise = z.int().min(0).max(1_000_000_000_00);
const instant = z.iso.datetime({ offset: true });

export const staffAttendanceStatuses = ['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'ON_LEAVE', 'ON_DUTY'] as const;
const staffStatus = z.enum(staffAttendanceStatuses);
export const staffAttendanceSchema = z.object({
  date,
  records: z.array(z.object({ employeeId: z.uuid(), status: staffStatus })).min(1).max(1000),
});
export const dateQuerySchema = z.object({ date });
export const monthQuerySchema = z.object({ month });
export const monthLockSchema = z.object({ month });
export const regularisationSchema = z.object({ date, requested: staffStatus, reason: text });
export const approveSchema = z.object({ approve: z.boolean() });

export interface StaffAttendanceRow {
  employeeId: string;
  name: string;
  status: (typeof staffAttendanceStatuses)[number] | null;
}
export interface RegularisationView {
  id: string;
  employee: string;
  date: string;
  requested: (typeof staffAttendanceStatuses)[number];
  reason: string;
}

export const leaveTypeSchema = z.object({ code: z.string().trim().min(1).max(20), name, paid: z.boolean(), annualQuota: z.int().min(0).max(366) });
export const staffLeaveSchema = z
  .object({ leaveTypeId: z.uuid(), fromDate: date, toDate: date, halfDay: z.boolean().default(false), reason: text })
  .refine((v) => v.toDate >= v.fromDate, { path: ['toDate'], message: 'The last day cannot be before the first.' })
  .refine((v) => !v.halfDay || v.fromDate === v.toDate, { path: ['halfDay'], message: 'Half a day has to start and end on the same date.' })
  .refine((v) => v.fromDate.slice(0, 4) === v.toDate.slice(0, 4), { path: ['toDate'], message: 'Ask separately for the days in each calendar year.' });

export interface LeaveTypeView {
  id: string;
  code: string;
  name: string;
  paid: boolean;
  annualQuota: number;
}
export interface StaffLeaveView {
  id: string;
  employee: string;
  type: string;
  fromDate: string;
  toDate: string;
  days: number;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
}
export interface MyLeave {
  balances: { id: string; code: string; name: string; remaining: number }[];
  requests: StaffLeaveView[];
}

export const dutyKinds = ['GATE', 'BUS', 'EXAM', 'HOSTEL', 'CORRIDOR', 'EVENT', 'OTHER'] as const;
export const dutySchema = z
  .object({ employeeId: z.uuid(), duty: z.enum(dutyKinds), startsAt: instant, endsAt: instant, location: name.optional() })
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), { path: ['endsAt'], message: 'The duty must end after it starts.' });
export interface DutyView {
  id: string;
  employee: string;
  duty: (typeof dutyKinds)[number];
  startsAt: string;
  endsAt: string;
  location: string | null;
}

export const jobOpeningSchema = z.object({ title: name, departmentId: z.uuid(), positions: z.int().min(1).max(500), description: text });
export const jobApplicationSchema = z.object({ openingId: z.uuid(), firstName: name, lastName: name.optional(), email: z.email().optional(), phone: z.string().trim().min(6).max(20).optional() });
/** OFFER_PENDING and OFFERED are reached through the offer endpoint and the Principal's decision, HIRED through hiring. */
export const jobTransitionSchema = z.object({ to: z.enum(['SHORTLISTED', 'INTERVIEW', 'DEMO', 'ACCEPTED', 'REJECTED', 'WITHDRAWN']) });
export const jobChecksSchema = z.object({ policeVerified: z.boolean(), qualificationsVerified: z.boolean() });
export const hireSchema = z.object({
  designation: name,
  category: z.enum(['TEACHING', 'NON_TEACHING', 'SUPPORT']),
  employment: z.enum(['PERMANENT', 'PROBATION', 'CONTRACT', 'PART_TIME']),
  joinedOn: date,
});
export interface JobOpeningView {
  id: string;
  title: string;
  department: string;
  positions: number;
  status: 'OPEN' | 'ON_HOLD' | 'FILLED' | 'CLOSED';
}
export interface JobApplicationView {
  id: string;
  opening: string;
  departmentId: string;
  name: string;
  status: 'RECEIVED' | 'SHORTLISTED' | 'INTERVIEW' | 'DEMO' | 'OFFER_PENDING' | 'OFFERED' | 'ACCEPTED' | 'HIRED' | 'REJECTED' | 'WITHDRAWN';
  policeVerified: boolean;
  qualificationsVerified: boolean;
}

export const staffDocumentSchema = z.object({ kind: name, reference: name.optional(), expiresOn: date.optional() });
export const verifySchema = z.object({ verified: z.boolean() });
export interface StaffDocumentView {
  id: string;
  employee: string;
  kind: string;
  reference: string | null;
  expiresOn: string | null;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
}

export const salaryComponentKinds = ['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION'] as const;
export const salaryComponentSchema = z.object({ code: z.string().trim().min(1).max(30), name, kind: z.enum(salaryComponentKinds), prorated: z.boolean().default(true) });
export const salaryStructureSchema = z.object({
  effectiveFrom: date,
  components: z
    .array(z.object({ componentId: z.uuid(), amount: paise }))
    .min(1)
    .max(50)
    .refine((c) => new Set(c.map((x) => x.componentId)).size === c.length, 'A component is listed twice.'),
});
export const bankAccountSchema = z.object({
  holder: name,
  accountNumber: z.string().trim().regex(/^\d{6,20}$/, 'An account number is 6 to 20 digits.'),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Check the IFSC code. It looks like HDFC0001234.'),
});
export const payrollAdjustmentSchema = z.object({ employeeId: z.uuid(), componentId: z.uuid(), month, amount: paise.min(1), note: text });
export const payrollRunSchema = z.object({ month });

export interface SalaryComponentView {
  id: string;
  code: string;
  name: string;
  kind: (typeof salaryComponentKinds)[number];
  prorated: boolean;
}
export interface SalaryStructureView {
  effectiveFrom: string;
  components: { componentId: string; amount: number }[];
}
export interface BankAccountView {
  last4: string;
  verified: boolean;
}
export type PayrollStatus = 'DRAFT' | 'PREPARED' | 'VERIFIED' | 'APPROVED' | 'POSTED' | 'PAID' | 'CANCELLED';
export interface PayrollRunListItem {
  id: string;
  month: string;
  status: PayrollStatus;
}
export interface PayslipView {
  id: string;
  employee: string;
  month: string;
  gross: number;
  deductions: number;
  employerCost: number;
  net: number;
  lopDays: number;
  lines: { name: string; kind: (typeof salaryComponentKinds)[number]; amount: number }[];
}
export interface PayrollRunView extends PayrollRunListItem {
  returnComment: string | null;
  payslips: PayslipView[];
  notInBankFile: string[];
}

export const vendorSchema = z.object({ code: z.string().trim().min(1).max(30), name, gstin: z.string().trim().max(20).optional(), phone: z.string().trim().max(20).optional(), email: z.email().optional() });
export const vendorStatusSchema = z.object({ blocked: z.boolean(), reason: text.optional() }).refine((v) => !v.blocked || v.reason, { path: ['reason'], message: 'Say why the vendor is being blocked.' });
export interface VendorView {
  id: string;
  code: string;
  name: string;
  status: 'ACTIVE' | 'BLOCKED';
  bankLast4: string | null;
  bankConfirmed: boolean;
}

export const inventoryItemSchema = z.object({ sku: z.string().trim().min(1).max(50), name, unit: z.string().trim().min(1).max(30), kind: z.enum(['CONSUMABLE', 'ASSET']), reorderLevel: z.int().min(0).default(0) });
export interface InventoryItemView {
  id: string;
  sku: string;
  name: string;
  unit: string;
  kind: 'CONSUMABLE' | 'ASSET';
  reorderLevel: number;
  onHand: number;
  low: boolean;
}

export const requisitionSchema = z.object({
  items: z.array(z.object({ description: name, quantity: z.int().min(1).max(1_000_000) })).min(1).max(100),
  justification: text,
});
export interface RequisitionView {
  id: string;
  reqNo: string;
  items: { description: string; quantity: number }[];
  justification: string;
  status: 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'ORDERED' | 'CANCELLED';
}

export const purchaseOrderSchema = z.object({
  vendorId: z.uuid(),
  requisitionId: z.uuid().optional(),
  lines: z.array(z.object({ itemId: z.uuid(), quantity: z.int().min(1).max(1_000_000), unitPrice: paise })).min(1).max(100),
});
export const goodsReceiptSchema = z.object({
  receivedOn: date,
  lines: z
    .array(z.object({ orderLineId: z.uuid(), accepted: z.int().min(0), rejected: z.int().min(0).default(0) }))
    .min(1)
    .max(100)
    .refine((ls) => new Set(ls.map((l) => l.orderLineId)).size === ls.length, 'An order line is listed twice.')
    .refine((ls) => ls.some((l) => l.accepted + l.rejected > 0), 'Enter how many arrived.'),
});
export const closeOrderSchema = z.object({ reason: text });
export const vendorBillSchema = z.object({ billNo: name, amount: paise.min(1), billedOn: date, kind: z.enum(['SUPPLIES', 'ASSETS']) });
export type PurchaseOrderStatus = 'PENDING_APPROVAL' | 'DRAFT' | 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CLOSED' | 'CANCELLED';
export interface PurchaseOrderListItem {
  id: string;
  poNo: string;
  vendor: string;
  total: number;
  status: PurchaseOrderStatus;
}
export interface PurchaseOrderView extends PurchaseOrderListItem {
  lines: { id: string; item: string; unit: string; quantity: number; received: number; unitPrice: number }[];
}
export interface VendorBillView {
  id: string;
  billNo: string;
  vendor: string;
  poNo: string;
  amount: number;
  status: 'MATCHED' | 'HELD' | 'REJECTED' | 'PAID';
}

export const itemRequestSchema = z.object({ itemId: z.uuid(), quantity: z.int().min(1).max(1_000_000), purpose: text });
export interface ItemRequestView {
  id: string;
  item: string;
  unit: string;
  quantity: number;
  purpose: string;
}

export const assignAssetSchema = z
  .object({ employeeId: z.uuid().optional(), roomId: z.uuid().optional() })
  .refine((v) => (v.employeeId === undefined) !== (v.roomId === undefined), 'Choose either a person or a room.');
export interface AssetView {
  id: string;
  assetTag: string;
  item: string;
  status: 'IN_STORE' | 'ASSIGNED' | 'IN_REPAIR' | 'LOST' | 'DISPOSED';
  holder: string | null;
}

export const workOrderSchema = z.object({ description: text, priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'EMERGENCY']).default('NORMAL'), roomId: z.uuid().optional(), assetId: z.uuid().optional() });
export const assignWorkSchema = z.object({ employeeId: z.uuid() });
export const workProgressSchema = z.object({ to: z.enum(['IN_PROGRESS', 'WAITING', 'DONE']), note: text });
export interface WorkOrderView {
  id: string;
  woNo: string;
  description: string;
  priority: 'LOW' | 'NORMAL' | 'HIGH' | 'EMERGENCY';
  status: 'OPEN' | 'ASSIGNED' | 'IN_PROGRESS' | 'WAITING' | 'DONE' | 'VERIFIED' | 'CANCELLED';
  assignee: string | null;
}

export const libraryPolicySchema = z
  .object({ memberKind: z.enum(['STUDENT', 'EMPLOYEE']), maxLoans: z.int().min(1).max(100), loanDays: z.int().min(1).max(365), maxRenewals: z.int().min(0).max(20), finePerDay: paise, fineCap: paise, feeHeadId: z.uuid().optional() })
  .refine((v) => v.memberKind === 'EMPLOYEE' || v.finePerDay === 0 || v.feeHeadId !== undefined, { path: ['feeHeadId'], message: 'Choose the fee head that late fines are invoiced under.' })
  .refine((v) => v.memberKind === 'STUDENT' || v.finePerDay === 0, { path: ['finePerDay'], message: 'Fines are invoiced to students only. Leave this at 0 for staff.' });
export interface LibraryPolicyView {
  memberKind: 'STUDENT' | 'EMPLOYEE';
  maxLoans: number;
  loanDays: number;
  maxRenewals: number;
  finePerDay: number;
  fineCap: number;
  feeHeadId: string | null;
}
export const bookTitleSchema = z.object({ title: name, authors: name, category: name, isbn: z.string().trim().max(20).optional() });
export const bookCopySchema = z.object({ accessionNo: z.string().trim().min(1).max(50), shelf: name.optional() });
export interface BookTitleView {
  id: string;
  title: string;
  authors: string;
  category: string;
  copies: number;
  available: number;
}
export const issueBookSchema = z
  .object({ accessionNo: z.string().trim().min(1), admissionNo: z.string().trim().min(1).optional(), employeeCode: z.string().trim().min(1).optional(), overrideReason: text.optional() })
  .refine((v) => (v.admissionNo === undefined) !== (v.employeeCode === undefined), 'Enter an admission number or a staff code, one of the two.');
export const returnBookSchema = z.object({ accessionNo: z.string().trim().min(1), condition: z.enum(['OK', 'DAMAGED', 'LOST']) });
export interface LoanView {
  id: string;
  accessionNo: string;
  title: string;
  borrower: string;
  dueOn: string;
  overdue: boolean;
}
