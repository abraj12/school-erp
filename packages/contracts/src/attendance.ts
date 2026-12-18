import { z } from 'zod';

export const attendanceStatuses = ['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'ON_LEAVE', 'EXCUSED'] as const;
export type AttendanceStatus = (typeof attendanceStatuses)[number];

export const attendanceSectionsQuerySchema = z.object({ date: z.iso.date() });
export const openRegisterSchema = z.object({ sectionId: z.uuid(), date: z.iso.date() });
export const saveRecordsSchema = z.object({
  records: z
    .array(z.object({ enrollmentId: z.uuid(), status: z.enum(attendanceStatuses) }))
    .min(1)
    .max(500)
    .refine((r) => new Set(r.map((x) => x.enrollmentId)).size === r.length, 'A student is listed twice.'),
});
export const correctRecordSchema = z.object({
  status: z.enum(attendanceStatuses),
  reason: z.string().trim().min(3).max(500),
});

export const attendanceHistoryQuerySchema = z.object({ academicYearId: z.uuid() });
export const createLeaveRequestSchema = z
  .object({ from: z.iso.date(), to: z.iso.date(), reason: z.string().trim().min(3).max(500) })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'The end date cannot be before the start date.' });
export const leaveDecisionSchema = z.object({ decision: z.enum(['APPROVED', 'REJECTED', 'CANCELLED']) });

export interface LeaveRequestView {
  id: string;
  from: string;
  to: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
}
export interface AttendanceHistoryView {
  academicYearId: string;
  /** Working days that count towards the percentage. */
  workingDays: number;
  /** Past working days for which no register was submitted. */
  unrecordedDays: number;
  percent: number | null;
  counts: Record<AttendanceStatus, number>;
  days: { date: string; status: AttendanceStatus | null }[];
}
export const monthlyQuerySchema = z.object({ sectionId: z.uuid(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Give the month as YYYY-MM.') });
export const lowAttendanceQuerySchema = z.object({
  academicYearId: z.uuid(),
  below: z.coerce.number().min(1).max(100).default(75),
  sectionId: z.uuid().optional(),
});
export interface MonthlyRegisterView {
  sectionId: string;
  class: string;
  section: string;
  month: string;
  /** The working days of the month so far. */
  dates: string[];
  rows: {
    enrollmentId: string;
    firstName: string;
    lastName: string | null;
    admissionNo: string;
    /** Null where no register was submitted, or the student was not in the section that day. */
    days: Record<string, AttendanceStatus | null>;
    present: number;
    absent: number;
    late: number;
    onLeave: number;
    percent: number | null;
  }[];
}
export interface LowAttendanceRow {
  studentId: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  class: string;
  section: string;
  workingDays: number;
  absent: number;
  percent: number;
}
export interface AttendanceBoardRow {
  sectionId: string;
  class: string;
  section: string;
  enrolled: number;
  state: 'NOT_A_SCHOOL_DAY' | 'NOT_TAKEN' | 'OPEN' | 'SUBMITTED' | 'LOCKED';
  absent: number;
}

export interface AttendanceSectionView {
  id: string;
  class: string;
  section: string;
  register: { id: string; status: 'OPEN' | 'SUBMITTED' | 'LOCKED' } | null;
}
export interface RegisterView {
  id: string;
  date: string;
  status: 'OPEN' | 'SUBMITTED' | 'LOCKED';
  class: string;
  section: string;
  students: {
    enrollmentId: string;
    recordId: string | null;
    firstName: string;
    lastName: string | null;
    admissionNo: string;
    status: AttendanceStatus | null;
    /** An approved leave request covers this date. */
    onLeave: boolean;
  }[];
}
