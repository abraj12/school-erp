import { z } from 'zod';
import type { AttachedFileView } from './files.js';

const name = z.string().trim().min(1).max(150);
const date = z.iso.date();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 08:30');

export const periodTemplateSchema = z.object({
  academicYearId: z.uuid(),
  name,
  days: z.array(z.int().min(0).max(6)).min(1).refine((d) => new Set(d).size === d.length, 'A weekday is listed twice.'),
  periods: z
    .array(z.object({ startsAt: time, endsAt: time, isBreak: z.boolean().default(false) }))
    .min(1)
    .max(30)
    .refine((ps) => ps.every((p, i) => p.endsAt > p.startsAt && (i === 0 || p.startsAt >= ps[i - 1]!.endsAt)), 'Periods must be in order and must not overlap.'),
});
export const yearQuerySchema = z.object({ academicYearId: z.uuid() });

export const timetableSchema = z.object({
  sectionId: z.uuid(),
  periodTemplateId: z.uuid(),
  effectiveFrom: date,
  slots: z
    .array(z.object({ weekday: z.int().min(0).max(6), periodId: z.uuid(), subjectId: z.uuid(), employeeId: z.uuid(), roomId: z.uuid().optional() }))
    .max(500)
    .refine((ss) => new Set(ss.map((x) => `${x.weekday}:${x.periodId}`)).size === ss.length, 'A period on one day has two lessons in it.'),
});

export const createSubstitutionsSchema = z.object({ employeeId: z.uuid(), date, reason: z.string().trim().min(3).max(500) });
export const cancelSubstitutionsSchema = z.object({ employeeId: z.uuid(), date });
export const substitutionQuerySchema = z.object({ date });
export const assignSubstituteSchema = z.object({ employeeId: z.uuid() });
export const respondSubstitutionSchema = z.object({ accept: z.boolean() });

export interface PeriodTemplateView {
  id: string;
  name: string;
  days: number[];
  periods: { id: string; sequence: number; startsAt: string; endsAt: string; isBreak: boolean }[];
}
export interface TimetableListItem {
  id: string;
  sectionId: string;
  class: string;
  section: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: 'DRAFT' | 'SUBMITTED' | 'PUBLISHED' | 'SUPERSEDED';
  lessons: number;
}
export interface LessonView {
  weekday: number;
  period: number;
  startsAt: string;
  endsAt: string;
  subject: string;
  teacher: string;
  class: string;
  section: string;
  room: string | null;
}
export interface SubstitutionView {
  id: string;
  date: string;
  period: number;
  startsAt: string;
  class: string;
  section: string;
  subject: string;
  absent: string;
  substitute: string | null;
  status: 'OPEN' | 'ASSIGNED' | 'ACCEPTED' | 'DECLINED' | 'COMPLETED' | 'CANCELLED';
}
export interface SubstituteSuggestion {
  employeeId: string;
  name: string;
  teachesSubject: boolean;
  lessonsThatDay: number;
}

const marksStatus = z.enum(['PRESENT', 'ABSENT', 'EXEMPT', 'MALPRACTICE']);
const percent = z.int().min(0).max(100);

export const gradingSchemeSchema = z.object({
  name,
  bands: z
    .array(z.object({ grade: z.string().trim().min(1).max(10), min: percent, max: percent }))
    .min(1)
    .max(30)
    .refine((bands) => {
      const sorted = [...bands].sort((a, b) => a.min - b.min);
      return sorted[0]!.min === 0 && sorted.at(-1)!.max === 100 && sorted.every((b, i) => b.max >= b.min && (i === 0 || b.min === sorted[i - 1]!.max + 1));
    }, 'Grade bands must cover 0 to 100 with no gaps and no overlaps.'),
});
export const setGradingSchemeSchema = z.object({ schemeId: z.uuid() });
export const classSubjectSchema = z.object({ academicYearId: z.uuid(), classId: z.uuid(), subjectId: z.uuid() });

export const examKinds = ['UNIT', 'MIDTERM', 'FINAL', 'PRACTICAL', 'INTERNAL'] as const;
export const examSchema = z.object({ academicYearId: z.uuid(), termId: z.uuid(), name, kind: z.enum(examKinds), weightPct: z.int().min(1).max(100) });
export const examPaperSchema = z
  .object({ classSubjectId: z.uuid(), date, startsAt: time, durationMin: z.int().min(10).max(600), maxMarks: z.int().min(1).max(1000), passMarks: z.int().min(0) })
  .refine((v) => v.passMarks <= v.maxMarks, { path: ['passMarks'], message: 'Pass marks cannot be more than the maximum.' });
export const examTransitionSchema = z.object({ to: z.enum(['SCHEDULED', 'IN_PROGRESS', 'MARKS_ENTRY', 'MODERATION', 'APPROVED']) });

const markValue = z.number().min(0).max(1000).multipleOf(0.01).optional();
const marksMatchStatus = (v: { status: string; marks?: number | undefined }) => (v.status === 'PRESENT') === (v.marks !== undefined);
export const sectionQuery = z.object({ sectionId: z.uuid() });
export const saveMarksSchema = z.object({
  sectionId: z.uuid(),
  rows: z
    .array(z.object({ enrollmentId: z.uuid(), status: marksStatus, marks: markValue, revision: z.int().min(1).optional() })
      .refine(marksMatchStatus, 'Enter marks for a student who sat the paper, and none for one who did not.'))
    .min(1)
    .max(500)
    .refine((r) => new Set(r.map((x) => x.enrollmentId)).size === r.length, 'A student is listed twice.'),
});
export const moderateMarkSchema = z
  .object({ status: marksStatus, marks: markValue, note: z.string().trim().min(3).max(500) })
  .refine(marksMatchStatus, 'Enter marks for a student who sat the paper, and none for one who did not.');

export const reportCardTargetSchema = z
  .object({ sectionId: z.uuid(), kind: z.enum(['TERM', 'ANNUAL']), termId: z.uuid().optional() })
  .refine((v) => (v.kind === 'TERM') === (v.termId !== undefined), { path: ['termId'], message: 'Choose a term for a term report card, and none for an annual one.' });
export const remarksSchema = z.object({ remarks: z.string().trim().max(1000) });
export const revokeSchema = z.object({ reason: z.string().trim().min(3).max(500) });
export const studentQuery = z.object({ student: z.uuid() });

export interface GradingSchemeView {
  id: string;
  name: string;
  bands: { grade: string; min: number; max: number }[];
}
export interface ClassSubjectView {
  id: string;
  classId: string;
  class: string;
  subjectId: string;
  subject: string;
}
export type ExamStatus = 'DRAFT' | 'SCHEDULED' | 'IN_PROGRESS' | 'MARKS_ENTRY' | 'MODERATION' | 'APPROVED' | 'PUBLISHED' | 'REVOKED';
export interface ExamView {
  id: string;
  name: string;
  kind: (typeof examKinds)[number];
  weightPct: number;
  status: ExamStatus;
  termId: string;
  term: string;
  papers: { id: string; class: string; classId: string; subject: string; date: string; startsAt: string; durationMin: number; maxMarks: number; passMarks: number }[];
}
export interface MarkRowView {
  enrollmentId: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  status: 'PRESENT' | 'ABSENT' | 'EXEMPT' | 'MALPRACTICE' | null;
  marks: number | null;
  revision: number | null;
}
export const paperFilterQuery = z.object({ paperId: z.uuid().optional() });
export const rankQuery = z.object({ classId: z.uuid() });
export const seatingSchema = z.object({
  roomIds: z.array(z.uuid()).min(1).max(60).refine((r) => new Set(r).size === r.length, 'A room is listed twice.'),
});
export const admitCardQuery = z.object({ classId: z.uuid(), sectionId: z.uuid().optional() });
export interface SeatView {
  roomId: string;
  room: string;
  seatNo: number;
  enrollmentId: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  class: string;
  section: string;
}
export interface ModerationRow {
  id: string;
  paperId: string;
  subject: string;
  class: string;
  section: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  status: 'PRESENT' | 'ABSENT' | 'EXEMPT' | 'MALPRACTICE';
  marks: number | null;
  maxMarks: number;
  note: string | null;
}
export interface RankRow {
  rank: number;
  enrollmentId: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  section: string;
  total: number;
  maxTotal: number;
  percent: number;
}
export interface MarksPaperView {
  paperId: string;
  exam: string;
  subject: string;
  class: string;
  sectionId: string;
  section: string;
  maxMarks: number;
  status: ExamStatus;
}
export interface CompletionRow {
  paperId: string;
  subject: string;
  class: string;
  section: string;
  teachers: string[];
  entered: number;
  total: number;
}
export interface ReportSnapshot {
  student: string;
  admissionNo: string;
  class: string;
  section: string;
  year: string;
  term: string | null;
  kind: 'TERM' | 'ANNUAL';
  subjects: {
    name: string;
    papers: { exam: string; marks: string; max: number }[];
    pct: number | null;
    grade: string | null;
    pass: boolean;
    withheld: boolean;
  }[];
  overallPct: number | null;
  grade: string | null;
  result: 'PASS' | 'FAIL' | 'WITHHELD';
  attendance: { percent: number | null; workingDays: number };
}
export interface ReportCardView {
  id: string;
  student: string;
  version: number;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PUBLISHED' | 'REVOKED';
  remarks: string | null;
  snapshot: ReportSnapshot;
}
export interface ChildReportCard {
  id: string;
  title: string;
  overallPct: number | null;
  grade: string | null;
  result: 'PASS' | 'FAIL' | 'WITHHELD';
  subjects: ReportSnapshot['subjects'];
  remarks: string | null;
}

export const homeworkSchema = z.object({
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  title: name,
  instructions: z.string().trim().min(1).max(5000),
  dueAt: z.iso.datetime({ offset: true }),
  maxMarks: z.int().min(1).max(1000).optional(),
  allowLate: z.boolean().default(false),
  online: z.boolean().default(false),
});
const feedback = z.string().trim().min(1).max(2000);
export const evaluateSchema = z.object({ marks: z.int().min(0).optional(), feedback: feedback.optional() });
export const returnSchema = z.object({ feedback });
export const tickSchema = z.object({ enrollmentId: z.uuid(), marks: z.int().min(0).optional(), feedback: feedback.optional() });
export const submitHomeworkSchema = z.object({ student: z.uuid(), text: z.string().trim().min(1).max(20_000) });

export const materialSchema = z
  .object({
    classId: z.uuid(),
    sectionId: z.uuid().optional(),
    subjectId: z.uuid(),
    kind: z.enum(['LINK', 'VIDEO', 'FILE']),
    title: name,
    // Only https: a stored javascript: or file: link would run or open in a parent's browser.
    url: z.url({ protocol: /^https$/ }).max(2000).optional(),
  })
  .refine((v) => v.kind === 'FILE' || v.url !== undefined, { path: ['url'], message: 'Give the link to share.' });
/** Attaches an upload to the record named in the path. */
export const attachFileSchema = z.object({ fileId: z.uuid() });
export const publishMaterialSchema = z.object({ published: z.boolean() });

export interface HomeworkView {
  id: string;
  title: string;
  instructions: string;
  subject: string;
  class: string;
  section: string;
  dueAt: string;
  maxMarks: number | null;
  allowLate: boolean;
  online: boolean;
  status: 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'CANCELLED';
}
export interface HomeworkMatrixRow {
  enrollmentId: string;
  firstName: string;
  lastName: string | null;
  submission: {
    id: string;
    attempt: number;
    text: string | null;
    late: boolean;
    status: 'SUBMITTED' | 'RETURNED' | 'EVALUATED';
    marks: number | null;
    feedback: string | null;
  } | null;
}
export interface ChildHomework {
  id: string;
  title: string;
  instructions: string;
  subject: string;
  dueAt: string;
  online: boolean;
  maxMarks: number | null;
  state: 'PENDING' | 'SUBMITTED' | 'RETURNED' | 'EVALUATED';
  marks: number | null;
  feedback: string | null;
  /** Only files that have passed the virus check. */
  files: AttachedFileView[];
}
export interface StudyMaterialView {
  id: string;
  title: string;
  url: string;
  kind: 'LINK' | 'VIDEO' | 'FILE';
  subject: string;
  class: string;
  section: string | null;
  published: boolean;
  /** For parents, only files that have passed the virus check. */
  files: AttachedFileView[];
}
export interface AttentionRow {
  studentId: string;
  student: string;
  class: string;
  section: string;
  reasons: string[];
}

export const createPromotionRunSchema = z
  .object({ fromYearId: z.uuid(), toYearId: z.uuid() })
  .refine((v) => v.fromYearId !== v.toYearId, { path: ['toYearId'], message: 'Choose a different year to promote into.' });
export const promotionItemSchema = z.object({
  outcome: z.enum(['PROMOTE', 'DETAIN', 'GRADUATE', 'LEAVE', 'HOLD']),
  targetSectionId: z.uuid().optional(),
  note: z.string().trim().max(500).optional(),
});
export const rolloverSchema = z.object({
  fromYearId: z.uuid(),
  toYearId: z.uuid(),
  overrideReason: z.string().trim().min(3).max(500).optional(),
});

export interface PromotionRunView {
  id: string;
  from: string;
  to: string;
  toYearId: string;
  status: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'EXECUTED' | 'FAILED';
  items: {
    id: string;
    student: string;
    current: string;
    outcome: 'PROMOTE' | 'DETAIN' | 'GRADUATE' | 'LEAVE' | 'HOLD';
    targetSectionId: string | null;
    target: string | null;
    note: string | null;
    error: string | null;
    done: boolean;
  }[];
}
export type PromotionRunListItem = Omit<PromotionRunView, 'items'>;

const eventFields = {
  title: name,
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  audience: z
    .object({
      staff: z.boolean().optional(),
      guardians: z.union([z.strictObject({ all: z.literal(true) }), z.strictObject({ classIds: z.array(z.uuid()).min(1).max(100) })]).optional(),
    })
    .refine((v) => v.staff || v.guardians, 'Choose who this event is for.'),
};
const endsAfterStart = (v: { startsAt: string; endsAt: string }) => Date.parse(v.endsAt) > Date.parse(v.startsAt);
const endsAfterStartMessage = { path: ['endsAt'], message: 'The event must end after it starts.' };
export const eventSchema = z.object({ academicYearId: z.uuid(), ...eventFields }).refine(endsAfterStart, endsAfterStartMessage);
export const updateEventSchema = z.object(eventFields).refine(endsAfterStart, endsAfterStartMessage);
export const calendarQuerySchema = z
  .object({ from: date, to: date })
  .refine((v) => v.to >= v.from && Date.parse(v.to) - Date.parse(v.from) <= 400 * 86_400_000, { path: ['to'], message: 'Choose a shorter range.' });

export const certificateKinds = ['BONAFIDE', 'CHARACTER', 'STUDY', 'TRANSFER', 'PARTICIPATION'] as const;
export const prepareCertificateSchema = z.object({ kind: z.enum(certificateKinds), studentId: z.uuid(), purpose: z.string().trim().min(3).max(500) });

export const documentCategories = ['CIRCULAR', 'POLICY', 'FORM', 'MINUTES', 'OTHER'] as const;
const documentBody = z.string().trim().min(1).max(100_000);
export const createDocumentSchema = z.object({ title: name, category: z.enum(documentCategories), body: documentBody });
export const reviseDocumentSchema = z.object({ body: documentBody, changeNote: z.string().trim().min(3).max(500) });

export const syncSchema = z.object({
  operations: z
    .array(z.object({
      clientId: z.uuid(),
      type: z.literal('attendance.register'),
      sectionId: z.uuid(),
      date,
      records: z
        .array(z.object({ enrollmentId: z.uuid(), status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'ON_LEAVE', 'EXCUSED']) }))
        .min(1)
        .max(500),
    }))
    .min(1)
    .max(100),
});

export interface EventView {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED';
  audience: { staff?: boolean; guardians?: { all: true } | { classIds: string[] } };
}
export interface CalendarItem {
  id: string;
  kind: 'EVENT' | 'HOLIDAY' | 'EXAM';
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
}
export interface CertificateView {
  id: string;
  certificateNo: string;
  kind: (typeof certificateKinds)[number];
  student: string;
  purpose: string;
  status: 'REQUESTED' | 'APPROVED' | 'ISSUED' | 'REJECTED' | 'REVOKED';
}
export interface ChildCertificate {
  id: string;
  title: string;
  issuedOn: string;
}
export interface SchoolDocumentListItem {
  id: string;
  docNumber: string;
  title: string;
  category: (typeof documentCategories)[number];
  status: 'DRAFT' | 'IN_REVIEW' | 'APPROVED' | 'ARCHIVED';
}
export interface SchoolDocumentView extends SchoolDocumentListItem {
  version: number;
  body: string;
}

export interface TeachingPair {
  sectionId: string;
  classId: string;
  class: string;
  section: string;
  subjectId: string;
  subject: string;
}
