import { z } from 'zod';
import type { AttachedFileView } from './files.js';
import { genders, guardianRelations } from './students.js';

const name = z.string().trim().min(1).max(100);
const date = z.iso.date();
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use the full number with country code, for example +919876543210');
const text = z.string().trim().min(1).max(500);

export const enquirySources = ['WEBSITE', 'WALK_IN', 'PHONE', 'REFERRAL', 'EVENT'] as const;
export const enquiryStatuses = ['NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'APPLIED', 'CLOSED_LOST'] as const;

const enquiryFields = {
  childName: z.string().trim().min(1).max(200),
  classId: z.uuid(),
  academicYearId: z.uuid(),
  contactName: z.string().trim().min(1).max(200),
  contactPhone: phone,
  contactEmail: z.email().optional(),
};
export const publicEnquirySchema = z.object({
  ...enquiryFields,
  /** Hidden from people. Anything that fills it in is a bot. */
  company: z.string().max(500).optional(),
});
export const createEnquirySchema = z.object({ ...enquiryFields, source: z.enum(enquirySources) });
export const enquiryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
  status: z.enum(enquiryStatuses).optional(),
});
export const enquiryTransitionSchema = z
  .object({ to: z.enum(['CONTACTED', 'VISIT_SCHEDULED', 'CLOSED_LOST']), lostReason: text.optional() })
  .refine((v) => v.to !== 'CLOSED_LOST' || v.lostReason, { path: ['lostReason'], message: 'Say why the enquiry was lost.' });
export const createFollowupSchema = z.object({ dueOn: date, note: text });
export const convertEnquirySchema = z.object({ admissionCycleId: z.uuid() });

export const createCycleSchema = z
  .object({ academicYearId: z.uuid(), name, opensOn: date, closesOn: date })
  .refine((v) => v.closesOn >= v.opensOn, { path: ['closesOn'], message: 'The closing date cannot be before the opening date.' });
export const seatsSchema = z.object({
  seats: z
    .array(z.object({ classId: z.uuid(), seats: z.int().min(0).max(10_000) }))
    .max(100)
    .refine((s) => new Set(s.map((x) => x.classId)).size === s.length, 'A class is listed twice.'),
});

export const applicationStatuses = [
  'DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'TEST_SCHEDULED', 'WAITLISTED',
  'OFFERED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'REGISTERED', 'EXPIRED',
] as const;
export type ApplicationStatus = (typeof applicationStatuses)[number];

const applicantSchema = z.object({
  firstName: name,
  lastName: name.optional(),
  dateOfBirth: date.optional(),
  gender: z.enum(genders).optional(),
});
const applicantGuardianSchema = z.object({
  firstName: name,
  lastName: name.optional(),
  phone,
  email: z.email().optional(),
  relation: z.enum(guardianRelations),
});
export const createApplicationSchema = z.object({
  admissionCycleId: z.uuid(),
  classId: z.uuid(),
  applicant: applicantSchema,
  guardians: z.array(applicantGuardianSchema).min(1).max(4),
});
export const publicApplicationSchema = z.object({
  admissionCycleId: z.uuid(),
  classId: z.uuid(),
  applicant: applicantSchema,
  guardian: applicantGuardianSchema,
  /** Hidden from people. Anything that fills it in is a bot. */
  company: z.string().max(500).optional(),
});
export const trackApplicationSchema = z.object({ token: z.string().min(20).max(200) });
export interface AdmissionOptions {
  cycles: { id: string; name: string; closesOn: string; classes: { id: string; name: string }[] }[];
}
export interface ApplicationReceipt {
  applicationNo: string;
  token: string;
}
export interface ApplicationProgress {
  applicationNo: string;
  child: string;
  className: string;
  /** Deliberately coarse: an offer, a waiting list and a refusal all read as DECIDED. */
  progress: 'RECEIVED' | 'IN_REVIEW' | 'DECIDED' | 'ADMITTED' | 'CLOSED';
}
export const applicationFileSchema = z.object({ fileId: z.uuid() });
export const recordAssessmentSchema = z.object({ score: z.number().min(0).max(9999).nullable(), remarks: text.nullable() }).partial();
export const assignEnquirySchema = z.object({ assignedTo: z.uuid().nullable() });
export interface FunnelView {
  enquiries: number;
  applications: number;
  underReview: number;
  offered: number;
  accepted: number;
  registered: number;
  closed: number;
  seats: number;
}
export const applicationTransitionSchema = z.object({
  to: z.enum(['SUBMITTED', 'UNDER_REVIEW', 'TEST_SCHEDULED', 'WAITLISTED', 'OFFERED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN']),
  reason: text.optional(),
  offerExpiresOn: date.optional(),
  seatOverride: z.boolean().default(false),
});
export const applicationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
});
export const createAssessmentSchema = z.object({
  kind: z.enum(['TEST', 'INTERVIEW']),
  scheduledAt: z.iso.datetime({ offset: true }),
  score: z.number().min(0).max(9999).optional(),
  remarks: text.optional(),
});
export const verifyDocumentSchema = z.object({ verification: z.enum(['PENDING', 'VERIFIED', 'REJECTED']) });
export const createDocumentTypeSchema = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'Use capital letters, digits and underscores'),
  name,
  appliesTo: z.enum(['STUDENT', 'EMPLOYEE', 'SCHOOL', 'VEHICLE', 'VENDOR']),
  required: z.boolean().default(false),
});
export const registerApplicationSchema = z.object({
  admittedOn: date,
  consent: z.object({ method: z.enum(['PAPER_FORM', 'ONLINE_OTP']), noticeVersion: name }),
  /** Applicant guardians (by position) that the officer has confirmed are people already on record. */
  linkGuardians: z.array(z.object({ index: z.int().min(0).max(3), guardianId: z.uuid() })).max(4).default([]),
});

export interface EnquiryListItem {
  id: string;
  childName: string;
  className: string;
  contactName: string;
  contactPhone: string;
  source: (typeof enquirySources)[number];
  status: (typeof enquiryStatuses)[number];
  createdAt: string;
}
export interface EnquiryView extends EnquiryListItem {
  contactEmail: string | null;
  lostReason: string | null;
  assignedTo: { id: string; name: string } | null;
  followups: { id: string; dueOn: string; note: string; done: boolean }[];
}
export interface AdmissionCycleView {
  id: string;
  academicYearId: string;
  name: string;
  opensOn: string;
  closesOn: string;
  seats: { classId: string; className: string; seats: number; taken: number }[];
}
export interface ApplicationListItem {
  id: string;
  applicationNo: string;
  applicantName: string;
  className: string;
  status: ApplicationStatus;
}
export interface ApplicationView extends ApplicationListItem {
  admissionCycleId: string;
  classId: string;
  applicant: z.output<typeof applicantSchema>;
  guardians: z.output<typeof applicantGuardianSchema>[];
  offerExpiresOn: string | null;
  decisionReason: string | null;
  studentId: string | null;
  documents: { documentTypeId: string; name: string; required: boolean; verification: 'PENDING' | 'VERIFIED' | 'REJECTED'; file: AttachedFileView | null }[];
  assessments: { id: string; kind: 'TEST' | 'INTERVIEW'; scheduledAt: string; score: number | null; remarks: string | null }[];
  guardianMatches: { index: number; guardianId: string; name: string }[];
}
export interface EnquiryOptions {
  classes: { id: string; name: string }[];
  years: { id: string; name: string }[];
}
export interface DocumentTypeView {
  id: string;
  key: string;
  name: string;
  appliesTo: string;
  required: boolean;
}
