import { z } from 'zod';

export const attendanceDeviceSchema = z.object({ name: z.string().trim().min(1).max(150), kind: z.enum(['STAFF_ATTENDANCE', 'GATE']) });
export const deviceEventSchema = z.object({
  deviceId: z.uuid(),
  timestamp: z.int().min(0),
  eventId: z.string().min(8).max(100),
  cardNo: z.string().min(1).max(100),
  occurredAt: z.iso.datetime({ offset: true }),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
export interface AttendanceDeviceView {
  id: string;
  name: string;
  kind: 'STAFF_ATTENDANCE' | 'GATE';
  disabled: boolean;
}
export interface DeviceEventView {
  id: string;
  device: string;
  person: string | null;
  cardNo: string;
  occurredAt: string;
  result: 'RECORDED' | 'UNKNOWN_CARD';
}
export interface AttendancePatternRow {
  studentId: string;
  student: string;
  class: string;
  section: string;
  patterns: string[];
}
export interface FeeForecast {
  monthlyEstimate: number | null;
  basedOnMonths: number;
  outstanding: number;
}
export const aiDraftRequestSchema = z.object({ kind: z.literal('ATTENDANCE_SUMMARY'), sectionId: z.uuid() });
export const aiDecisionSchema = z.object({ approve: z.boolean() });
export interface AiDraftView {
  id: string;
  text: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
}

export const classComparisonQuery = z.object({ examId: z.uuid() });
export const classTrendQuery = z.object({ sectionId: z.uuid() });
export interface ClassComparisonRow {
  class: string;
  section: string;
  subject: string;
  /** Children whose marks are counted: those who sat the paper. */
  students: number;
  /** Average as a percentage of the paper's total, to one decimal place. */
  average: number;
  passed: number;
}
export interface ClassTrendPoint {
  examId: string;
  exam: string;
  average: number;
}
