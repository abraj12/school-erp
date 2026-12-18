import { z } from 'zod';

const name = z.string().trim().min(1).max(150);
const date = z.iso.date();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 15:30');

export const vehicleSchema = z.object({ registrationNo: z.string().trim().min(3).max(20), capacity: z.int().min(1).max(200), insuranceUntil: date, fitnessUntil: date });
export const routeSchema = z.object({ code: z.string().trim().min(1).max(20), name, stops: z.array(name).min(1).max(100) });
export const tripTemplateSchema = z.object({ routeId: z.uuid(), direction: z.enum(['PICKUP', 'DROP']), vehicleId: z.uuid(), driverId: z.uuid(), attendantId: z.uuid().optional(), startsAt: time });
export const transportAllocationSchema = z.object({ studentId: z.uuid(), stopId: z.uuid(), tripTemplateId: z.uuid(), validFrom: date });
export const endSeatSchema = z.object({ lastDay: date });
export interface RiderView {
  id: string;
  student: string;
  stop: string;
  validFrom: string;
  validUntil: string | null;
}
export const createTripSchema = z.object({ tripTemplateId: z.uuid(), date });
export const boardingSchema = z.object({ studentId: z.uuid(), kind: z.enum(['BOARDED', 'ALIGHTED', 'NO_SHOW']) });
export const endTripSchema = z.object({ busChecked: z.boolean() });
export const locationSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

export interface VehicleView {
  id: string;
  registrationNo: string;
  capacity: number;
  insuranceUntil: string;
  fitnessUntil: string;
  fit: boolean;
}
export interface RouteView {
  id: string;
  code: string;
  name: string;
  stops: { id: string; name: string }[];
}
export interface TripTemplateView {
  id: string;
  route: string;
  routeId: string;
  direction: 'PICKUP' | 'DROP';
  vehicle: string;
  driver: string;
  startsAt: string;
  students: number;
  capacity: number;
}
export interface TripView {
  id: string;
  date: string;
  route: string;
  direction: 'PICKUP' | 'DROP';
  vehicle: string;
  startsAt: string;
  status: 'SCHEDULED' | 'LIVE' | 'COMPLETED' | 'CANCELLED';
  students: { id: string; name: string; stop: string; mark: 'BOARDED' | 'ALIGHTED' | 'NO_SHOW' | null }[];
}
export interface ChildBus {
  bus: { registrationNo: string; lat: number; lng: number; at: string } | null;
}
export interface TransportOptions {
  staff: { id: string; name: string }[];
  students: { id: string; name: string }[];
}

export const hostelSchema = z.object({ name });
export const wardenSchema = z.object({ employeeId: z.uuid() });
export const bedSchema = z.object({ room: name, code: name });
export const hostelApplicationSchema = z.object({ hostelId: z.uuid(), studentId: z.uuid(), academicYearId: z.uuid() });
export const hostelDecisionSchema = z.object({ approve: z.boolean() });
export const assignBedSchema = z.object({ bedId: z.uuid(), from: date });
export const openRollCallSchema = z.object({ date, slot: z.enum(['MORNING', 'EVENING', 'NIGHT']) });
export const rollCallMarks = ['PRESENT', 'ON_LEAVE', 'OUTING', 'SICK_BAY', 'MISSING'] as const;
export const submitRollCallSchema = z.object({ records: z.array(z.object({ admissionId: z.uuid(), status: z.enum(rollCallMarks) })).max(2000) });
export const hostelVisitorSchema = z.object({ name, relation: name, phone: z.string().trim().min(6).max(20) });

export interface HostelView {
  id: string;
  name: string;
  beds: number;
  residents: number;
}
export interface BedView {
  id: string;
  label: string;
  free: boolean;
}
export interface ResidentView {
  id: string;
  student: string;
  status: 'APPLIED' | 'APPROVED' | 'REJECTED' | 'ACTIVE' | 'CHECKED_OUT';
  bed: string | null;
  consent: boolean;
}
export interface RollCallView {
  id: string;
  status: 'OPEN' | 'SUBMITTED';
  /** `expected` is where a child who is out on a leave should be, so the call is not read as a missing child. */
  residents: { admissionId: string; student: string; expected: 'OUTING' | 'ON_LEAVE' | null }[];
}
export interface HostelVisitorView {
  id: string;
  name: string;
  relation: string;
  phone: string;
}
export interface ChildHostel {
  id: string;
  hostel: string;
  status: ResidentView['status'];
  consent: boolean;
  visitors: HostelVisitorView[];
}
export interface HostelOptions {
  students: { id: string; name: string }[];
  staff: { id: string; name: string }[];
  academicYears: { id: string; name: string }[];
}

export const mealKinds = ['BREAKFAST', 'LUNCH', 'SNACKS', 'DINNER'] as const;
export const mealVenueSchema = z.object({ name });
export const menuSchema = z.object({ venueId: z.uuid(), date, meal: z.enum(mealKinds), items: z.string().trim().min(1).max(1000) });
export const mealSubscriptionSchema = z.object({ venueId: z.uuid(), studentId: z.uuid(), validFrom: date });
export const mealServeSchema = z.object({ venueId: z.uuid(), studentId: z.uuid(), meal: z.enum(mealKinds) });
export const canteenItemSchema = z.object({ venueId: z.uuid(), name, price: z.int().min(1).max(100_000_00) });
export const canteenSaleSchema = z.object({
  venueId: z.uuid(),
  method: z.enum(['CASH', 'UPI']),
  lines: z.array(z.object({ itemId: z.uuid(), quantity: z.int().min(1).max(1000) })).min(1).max(100),
});

export interface MealVenueView {
  id: string;
  name: string;
}
export interface VenueToday {
  headcount: number;
  served: Record<(typeof mealKinds)[number], number>;
  subscribers: { id: string; name: string }[];
  items: { id: string; name: string; price: number }[];
}
export interface ChildMenuItem {
  date: string;
  meal: (typeof mealKinds)[number];
  venue: string;
  items: string;
}

export interface FleetBus {
  tripId: string;
  route: string;
  direction: 'PICKUP' | 'DROP';
  vehicle: string;
  driver: string;
  riders: number;
  lat: number | null;
  lng: number | null;
  lastHeardAt: string | null;
  /** Running, but nothing has been heard from the bus for several minutes. */
  quiet: boolean;
}

const instant = z.iso.datetime({ offset: true });
export const hostelLeaveSchema = z
  .object({ kind: z.enum(['OUTING', 'HOME_LEAVE']), fromAt: instant, untilAt: instant, destination: name, reason: z.string().trim().min(3).max(500) })
  .refine((v) => Date.parse(v.untilAt) > Date.parse(v.fromAt), { path: ['untilAt'], message: 'The leave must end after it begins.' });
export interface HostelLeaveView {
  id: string;
  admissionId: string;
  student: string;
  kind: 'OUTING' | 'HOME_LEAVE';
  fromAt: string;
  untilAt: string;
  destination: string;
  reason: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'OUT' | 'BACK';
  /** Still out after the time was up. */
  overdue: boolean;
}

export const hostelInspectionSchema = z.object({
  date,
  area: name,
  cleanliness: z.int().min(1).max(5),
  safety: z.int().min(1).max(5),
  maintenance: z.int().min(1).max(5),
  notes: z.string().trim().max(1000).optional(),
});
export interface HostelInspectionView {
  id: string;
  date: string;
  area: string;
  cleanliness: number;
  safety: number;
  maintenance: number;
  notes: string | null;
  inspector: string;
  needsAttention: boolean;
}

export const mealRebateSchema = z
  .object({ studentId: z.uuid(), from: date, until: date, reason: z.string().trim().min(3).max(300) })
  .refine((v) => v.until >= v.from, { path: ['until'], message: 'The last day cannot be before the first.' });
export interface MealRebateView {
  id: string;
  student: string;
  from: string;
  until: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
}

export const hostelDepositSchema = z.object({
  amount: z.int().min(1).max(100_000_000),
  method: z.enum(['CASH', 'CHEQUE', 'DD', 'BANK_TRANSFER', 'UPI_COUNTER', 'POS']),
  receivedOn: date,
});
export const depositRefundSchema = z
  .object({ deduction: z.int().min(0).max(100_000_000), reason: z.string().trim().min(3).max(300).optional() })
  .refine((v) => v.deduction === 0 || v.reason !== undefined, { path: ['reason'], message: 'Say what the deduction is for.' });
export interface HostelDepositView {
  id: string;
  student: string;
  amount: number;
  method: string;
  receivedOn: string;
  status: 'HELD' | 'REFUND_REQUESTED' | 'REFUNDED';
  deduction: number;
  refunded: number | null;
}
