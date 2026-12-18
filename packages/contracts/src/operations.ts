import { z } from 'zod';
import type { AttachedFileView } from './files.js';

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
  /** From the card reader. */
  firstIn: string | null;
  lastOut: string | null;
  late: boolean;
}
export const staffHoursSchema = z.object({ startsAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 08:00'), graceMinutes: z.int().min(0).max(120) });
export type StaffHoursView = z.output<typeof staffHoursSchema>;
export interface RegularisationView {
  id: string;
  employee: string;
  date: string;
  requested: (typeof staffAttendanceStatuses)[number];
  reason: string;
}

export const leaveTypeSchema = z.object({
  code: z.string().trim().min(1).max(20), name, paid: z.boolean(), annualQuota: z.int().min(0).max(366),
  accrual: z.enum(['YEARLY', 'MONTHLY']).default('YEARLY'), carryForwardMax: z.int().min(0).max(366).default(0),
});
export const carryForwardSchema = z.object({ fromYear: z.string().regex(/^\d{4}$/) });
export const leaveYearQuery = z.object({ year: z.string().regex(/^\d{4}$/).optional() });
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
  accrual: 'YEARLY' | 'MONTHLY';
  carryForwardMax: number;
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
  resume: AttachedFileView | null;
}

export const resumeSchema = z.object({ fileId: z.uuid() });
export const interviewSchema = z.object({ scheduledAt: instant, panel: z.string().trim().min(2).max(300) });
export const interviewScoreSchema = z.object({ score: z.int().min(0).max(100), outcome: z.enum(['RECOMMENDED', 'ON_HOLD', 'NOT_RECOMMENDED']) });
export interface InterviewView {
  id: string;
  scheduledAt: string;
  panel: string;
  score: number | null;
  outcome: 'RECOMMENDED' | 'ON_HOLD' | 'NOT_RECOMMENDED' | null;
}

export const staffDocumentSchema = z.object({ kind: name, reference: name.optional(), expiresOn: date.optional(), fileId: z.uuid().optional() });
export const verifySchema = z.object({ verified: z.boolean() });
export interface StaffDocumentView {
  id: string;
  employee: string;
  kind: string;
  reference: string | null;
  expiresOn: string | null;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  file: { id: string; name: string; scan: 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR' } | null;
}

export const salaryComponentKinds = ['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION'] as const;
export const salaryComponentSchema = z.object({ code: z.string().trim().min(1).max(30), name, kind: z.enum(salaryComponentKinds), prorated: z.boolean().default(true) });
export const statutoryRuleSchema = z
  .object({
    code: z.string().trim().min(1).max(30),
    name,
    componentId: z.uuid(),
    basis: z.array(z.string().trim().min(1).max(30)).max(20),
    percentBps: z.int().min(1).max(10_000).optional(),
    baseCap: paise.optional(),
    slabs: z.array(z.object({ upTo: paise.nullable(), amount: paise })).min(1).max(30).optional(),
    minGross: paise.optional(),
    maxGross: paise.optional(),
  })
  .refine((v) => (v.percentBps === undefined) !== (v.slabs === undefined), { path: ['percentBps'], message: 'Give either a percentage or a table of amounts, not both.' })
  .refine((v) => !v.slabs || v.slabs.every((x, i) => i === 0 || (x.upTo !== null && v.slabs![i - 1]!.upTo !== null && x.upTo > v.slabs![i - 1]!.upTo!) || (x.upTo === null && i === v.slabs!.length - 1 && v.slabs![i - 1]!.upTo !== null)), { path: ['slabs'], message: 'Each step must reach higher pay than the one before, and only the last may have no limit.' });
export const ruleActiveSchema = z.object({ active: z.boolean() });
export interface StatutoryRuleView {
  id: string;
  code: string;
  name: string;
  component: string;
  basis: string[];
  percentBps: number | null;
  baseCap: number | null;
  slabs: { upTo: number | null; amount: number }[] | null;
  minGross: number | null;
  maxGross: number | null;
  active: boolean;
}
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
export const stockCountSchema = z.object({
  note: z.string().trim().min(3).max(500),
  lines: z.array(z.object({ itemId: z.uuid(), counted: z.int().min(0).max(10_000_000) })).min(1).max(500)
    .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'An item is listed twice.'),
});
export const disposeAssetSchema = z.object({ reason: text });
export interface StockVariance {
  itemId: string;
  item: string;
  before: number;
  counted: number;
  difference: number;
}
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

/** How many books and for how long. What a late book costs is set separately, by the Accountant. */
export const libraryPolicySchema = z.object({ memberKind: z.enum(['STUDENT', 'EMPLOYEE']), maxLoans: z.int().min(1).max(100), loanDays: z.int().min(1).max(365), maxRenewals: z.int().min(0).max(20) });
/** Late fines for students, in paise. The ceilings (Rs 100 a day, Rs 5,000 a book) exist to stop a mistyped figure reaching parents. */
export const libraryFinesSchema = z.object({ finePerDay: z.int().min(0).max(10_000), fineCap: z.int().min(0).max(500_000), feeHeadId: z.uuid() });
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
  replacementCost: number | null;
}
export const reservationSchema = z
  .object({ titleId: z.uuid(), admissionNo: z.string().trim().min(1).optional(), employeeCode: z.string().trim().min(1).optional() })
  .refine((v) => (v.admissionNo === undefined) !== (v.employeeCode === undefined), 'Enter an admission number or a staff code, one of the two.');
export const titleCostSchema = z.object({ replacementCost: paise.nullable() });
export const waiveFineSchema = z.object({ reason: text });
export interface LoanFineView {
  id: string;
  title: string;
  member: string;
  returnedOn: string;
  amount: number;
  invoiceStatus: string;
}
export interface ReservationView {
  id: string;
  title: string;
  member: string;
  ready: boolean;
  since: string;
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

export const visitSchema = z.object({ name, phone: z.string().trim().min(6).max(20), hostEmployeeId: z.uuid(), purpose: text });
export const blockVisitorSchema = z.object({ blocked: z.boolean(), reason: text.optional() }).refine((v) => !v.blocked || v.reason, { path: ['reason'], message: 'Say why this person is being blocked.' });
export interface VisitView {
  id: string;
  visitorId: string;
  visitor: string;
  host: string;
  purpose: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'DENIED' | 'CHECKED_IN' | 'CHECKED_OUT';
}
export interface PersonOption {
  id: string;
  name: string;
}

export const gatePassSchema = z
  .object({ kind: z.enum(['STUDENT_EARLY_EXIT', 'STAFF_EXIT']), studentId: z.uuid().optional(), employeeId: z.uuid().optional(), escortId: z.uuid().optional(), reason: text, validFrom: instant, validUntil: instant })
  .refine((v) => (v.kind === 'STUDENT_EARLY_EXIT') === (v.studentId !== undefined), { path: ['studentId'], message: 'Choose the student.' })
  .refine((v) => (v.kind === 'STAFF_EXIT') === (v.employeeId !== undefined), { path: ['employeeId'], message: 'Choose the staff member.' })
  .refine((v) => (v.kind === 'STUDENT_EARLY_EXIT') === (v.escortId !== undefined), { path: ['escortId'], message: 'Choose the guardian the child will leave with.' })
  .refine((v) => Date.parse(v.validUntil) > Date.parse(v.validFrom), { path: ['validUntil'], message: 'The pass must end after it starts.' });
export interface GatePassView {
  id: string;
  passNo: string;
  kind: 'STUDENT_EARLY_EXIT' | 'STAFF_EXIT';
  person: string;
  escort: string | null;
  reason: string;
  validFrom: string;
  validUntil: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'USED_OUT' | 'RETURNED' | 'CANCELLED';
}
export interface GatePassOptions {
  students: { id: string; name: string; guardians: PersonOption[] }[];
  staff: PersonOption[];
}

export const materialPassSchema = z
  .object({ direction: z.enum(['OUT', 'IN']), description: text, carriedBy: name, returnable: z.boolean(), reason: text, validFrom: instant, validUntil: instant })
  .refine((v) => Date.parse(v.validUntil) > Date.parse(v.validFrom), { path: ['validUntil'], message: 'The pass must end after it starts.' })
  .refine((v) => !(v.direction === 'IN' && v.returnable), { path: ['returnable'], message: 'Goods coming in are received at the gate; there is nothing to take back out.' });
export interface MaterialPassView {
  id: string;
  passNo: string;
  direction: 'OUT' | 'IN';
  description: string;
  carriedBy: string;
  returnable: boolean;
  reason: string;
  validFrom: string;
  validUntil: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'OUT' | 'RETURNED' | 'CLOSED';
}
export type GateScanView = { type: 'PERSON'; pass: GatePassView } | { type: 'MATERIAL'; pass: MaterialPassView };

export const incidentSchema = z.object({ occurredAt: instant, location: name, severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']), description: text });
export const incidentStatusSchema = z.object({ to: z.enum(['INVESTIGATING', 'RESOLVED', 'CLOSED']) });
export interface IncidentView {
  id: string;
  incidentNo: string;
  occurredAt: string;
  location: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  description: string;
  status: 'OPEN' | 'INVESTIGATING' | 'RESOLVED' | 'CLOSED';
}

export const emergencyBroadcastSchema = z
  .object({ title: name, body: text, toStaff: z.boolean(), toGuardians: z.boolean() })
  .refine((v) => v.toStaff || v.toGuardians, { path: ['toStaff'], message: 'Choose who the alert goes to.' });
export interface EmergencyBroadcastView {
  id: string;
  title: string;
  body: string;
  sentAt: string;
  toStaff: boolean;
  toGuardians: boolean;
}

const medical = z.string().trim().max(2000);
export const healthProfileSchema = z.object({ bloodGroup: z.string().trim().max(10), allergies: medical, conditions: medical, medications: medical, emergencySummary: z.string().trim().max(500) });
export type HealthProfileData = z.infer<typeof healthProfileSchema>;
export const healthVisitSchema = z.object({ complaint: text, treatment: text, outcome: z.enum(['RETURNED_TO_CLASS', 'SENT_HOME', 'REFERRED', 'OBSERVATION']) });
export const searchQuerySchema = z.object({ q: z.string().trim().min(2).max(100) });
export interface HealthVisitView {
  id: string;
  visitedAt: string;
  complaint: string;
  treatment: string;
  outcome: 'RETURNED_TO_CLASS' | 'SENT_HOME' | 'REFERRED' | 'OBSERVATION';
}
export interface HealthStudentOption {
  id: string;
  name: string;
  admissionNo: string;
}

export const complaintCategories = ['ACADEMIC', 'FACILITIES', 'FEES', 'TRANSPORT', 'STAFF_CONDUCT', 'SAFETY', 'HOSTEL', 'OTHER'] as const;
export const complaintSchema = z.object({ category: z.enum(complaintCategories), subject: name, description: text, confidential: z.boolean().default(false) });
export const complaintMessageSchema = z.object({ body: text, internal: z.boolean().default(false) });
export const complaintReplySchema = z.object({ body: text });
export const complaintStatusSchema = z.object({ to: z.enum(['IN_PROGRESS', 'RESOLVED', 'CLOSED']) });
export interface ComplaintListItem {
  id: string;
  ticketNo: string;
  category: (typeof complaintCategories)[number];
  subject: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
  confidential: boolean;
  overdue: boolean;
}
export interface ComplaintView extends ComplaintListItem {
  description: string;
  messages: { id: string; body: string; internal: boolean; fromStaff: boolean; at: string }[];
}

export const issueIdCardsSchema = z
  .object({ kind: z.enum(['STUDENT', 'STAFF']), sectionId: z.uuid().optional(), validUntil: date })
  .refine((v) => (v.kind === 'STUDENT') === (v.sectionId !== undefined), { path: ['sectionId'], message: 'Choose a class for student cards.' });
export const idCardStatusSchema = z.object({ to: z.enum(['LOST', 'REVOKED']) });
export const idCardPrintQuerySchema = z.object({ kind: z.enum(['STUDENT', 'STAFF']) });
export interface IdCardView {
  id: string;
  cardNo: string;
  kind: 'STUDENT' | 'STAFF';
  name: string;
  validUntil: string;
  status: 'ACTIVE' | 'LOST' | 'REVOKED';
}
