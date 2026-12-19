import { z } from 'zod';
import type { AttachedFileView } from './files.js';

const name = z.string().trim().min(1).max(200);
const text = z.string().trim().min(1).max(5000);
const instant = z.iso.datetime({ offset: true });

const fileIds = z.array(z.uuid()).max(3).refine((v) => new Set(v).size === v.length, 'A file is listed twice.').optional();
export const startConversationSchema = z.object({ studentId: z.uuid(), employeeId: z.uuid(), body: text, fileIds });
export const messageSchema = z.object({ body: text, fileIds });
export const moderationReasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });
export const ptmEventSchema = z.object({ academicYearId: z.uuid(), name: z.string().trim().min(1).max(150), date: z.iso.date() });
export const ptmSlotsSchema = z.object({
  startsAt: z.iso.datetime({ offset: true }),
  minutes: z.int().min(5).max(60),
  count: z.int().min(1).max(20).default(1),
});
export const bookSlotSchema = z.object({ studentId: z.uuid() });
export const slotNotesSchema = z.object({ notes: z.string().trim().min(1).max(2000) });
export interface PtmEventView {
  id: string;
  name: string;
  date: string;
}
export interface TeacherPtmView extends PtmEventView {
  slots: { id: string; startsAt: string; endsAt: string; student: string | null; guardian: string | null; notes: string | null }[];
}
export interface ChildPtmEvent extends PtmEventView {
  teachers: { employeeId: string; name: string; slots: { id: string; startsAt: string; endsAt: string; free: boolean; mine: boolean }[] }[];
}
export interface TeacherOption {
  id: string;
  name: string;
  subjects: string[];
}
export interface ConversationListItem {
  id: string;
  student: string;
  with: string;
}
export interface ConversationView extends ConversationListItem {
  messages: { id: string; body: string; fromStaff: boolean; at: string; files: AttachedFileView[] }[];
}

export const courseSchema = z.object({ classId: z.uuid(), subjectId: z.uuid(), title: name });
export const lessonSchema = z.object({ title: name, body: z.string().trim().min(1).max(50_000) });
export const publishedSchema = z.object({ published: z.boolean() });
export interface CourseView {
  id: string;
  title: string;
  class: string;
  subject: string;
  published: boolean;
  lessons: number;
}
export interface ChildCourse {
  id: string;
  title: string;
  subject: string;
  lessons: { id: string; title: string; body: string; done: boolean }[];
}

export const onlineClassSchema = z.object({ sectionId: z.uuid(), subjectId: z.uuid(), title: name, startsAt: instant, link: z.url({ protocol: /^https$/ }).max(2000) });
export interface OnlineClassView {
  id: string;
  title: string;
  subject: string;
  class: string;
  startsAt: string;
  link: string;
}

export const questionKinds = ['CHOICE', 'WRITTEN'] as const;
export const questionSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('CHOICE').default('CHOICE'), subjectId: z.uuid(), text, options: z.array(name).min(2).max(8), correct: z.int().min(0) }),
    z.object({ kind: z.literal('WRITTEN'), subjectId: z.uuid(), text, maxMarks: z.int().min(1).max(100) }),
  ])
  .refine((v) => v.kind === 'WRITTEN' || v.correct < v.options.length, { path: ['correct'], message: 'The right answer has to be one of the options.' });
export interface QuestionView {
  id: string;
  subject: string;
  kind: (typeof questionKinds)[number];
  maxMarks: number;
  text: string;
  options: string[];
  correct: number;
  approved: boolean;
}
export const assessmentSchema = z.object({ sectionId: z.uuid(), subjectId: z.uuid(), title: name, durationMin: z.int().min(1).max(300), questionIds: z.array(z.uuid()).min(1).max(200) });
export const submitAttemptSchema = z.object({
  answers: z.array(z.int().min(-1).max(20)).max(200),
  written: z.record(z.uuid(), z.string().max(4000)).default({}),
});
export const gradeAttemptSchema = z.object({ marks: z.record(z.uuid(), z.int().min(0).max(100)) });
export interface AttemptForMarking {
  id: string;
  student: string;
  submittedAt: string;
  graded: boolean;
  written: { questionId: string; text: string; maxMarks: number; answer: string; marks: number | null }[];
}
export interface AssessmentView {
  id: string;
  title: string;
  class: string;
  subject: string;
  status: 'DRAFT' | 'OPEN' | 'RELEASED';
  questions: number;
  submitted: number;
  toMark: number;
}
export interface ChildAssessment {
  id: string;
  title: string;
  subject: string;
  durationMin: number;
  questions: number;
  state: 'NOT_STARTED' | 'IN_PROGRESS' | 'SUBMITTED';
  score: number | null;
  outOf: number;
}
export interface AttemptView {
  id: string;
  endsAt: string;
  questions: { id: string; kind: (typeof questionKinds)[number]; maxMarks: number; text: string; options: string[] }[];
}

export const labSchema = z.object({ name });
export const labBookingSchema = z
  .object({ labId: z.uuid(), startsAt: instant, endsAt: instant, purpose: name })
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), { path: ['endsAt'], message: 'The booking must end after it starts.' });
export interface LabView {
  id: string;
  name: string;
}
export interface LabBookingView {
  id: string;
  lab: string;
  startsAt: string;
  endsAt: string;
  purpose: string;
}

export const staffReviewSchema = z.object({ employeeId: z.uuid(), reviewerEmployeeId: z.uuid(), period: z.string().trim().min(4).max(30) });
export const reviewTextSchema = z.object({ text });
export interface StaffReviewView {
  id: string;
  employee: string;
  reviewer: string;
  period: string;
  status: 'SELF_DUE' | 'REVIEW_DUE' | 'DONE' | 'SHARED';
  selfText: string | null;
  reviewText: string | null;
  role: 'SUBJECT' | 'REVIEWER' | 'HR';
}

export const websitePageSchema = z.object({ slug: z.string().trim().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use small letters, numbers and dashes, such as about-us'), title: name, body: z.string().trim().min(1).max(100_000), inMenu: z.boolean().default(false), menuOrder: z.int().min(0).max(99).default(0) });
export interface WebsitePageView {
  id: string;
  slug: string;
  title: string;
  body: string;
  published: boolean;
  inMenu: boolean;
  menuOrder: number;
  hasImage: boolean;
}
export interface PublicPage {
  slug: string;
  title: string;
  body: string;
  hasImage: boolean;
}
export interface MenuItem {
  slug: string;
  title: string;
}
export const newsSchema = z.object({ title: name, body: z.string().trim().min(3).max(20_000) });
export interface NewsView {
  id: string;
  title: string;
  body: string;
  published: boolean;
  publishedAt: string | null;
}
export interface PublicNews {
  id: string;
  title: string;
  body: string;
  publishedAt: string;
}

export const albumSchema = z.object({ title: name });
export const photoSchema = z.object({ data: z.string().min(8).max(900_000) });
export const publishAlbumSchema = z.object({ consentConfirmed: z.boolean() });
export interface AlbumView {
  id: string;
  title: string;
  published: boolean;
  photos: string[];
}

export const achievementSchema = z.object({ studentId: z.uuid(), title: name });
export interface AchievementView {
  id: string;
  student: string;
  title: string;
  approved: boolean;
}
export interface ChildAchievement {
  id: string;
  title: string;
}

export const alumniSchema = z.object({ studentId: z.uuid(), consentNote: z.string().trim().min(3).max(500) });
export interface AlumniView {
  id: string;
  name: string;
  admissionNo: string;
  consentNote: string;
}

export const whatsappSchema = z.object({ optedIn: z.boolean() });

export const reportKinds = ['FEES_OUTSTANDING', 'ATTENDANCE_TODAY'] as const;
export const reportScheduleSchema = z.object({ report: z.enum(reportKinds), weekday: z.int().min(0).max(6) });
export interface ReportScheduleView {
  id: string;
  report: (typeof reportKinds)[number];
  weekday: number;
}

/** What a reviewer sees before choosing to read a conversation: who is talking and how much, never what was said. */
export interface ReviewerThread {
  id: string;
  student: string;
  parent: string;
  teacher: string;
  messages: number;
  lastAt: string | null;
}

export interface ReportEntry {
  key: 'STUDENTS' | 'STAFF' | 'FEES_OUTSTANDING';
  title: string;
  description: string;
}
export interface ReportResult {
  key: ReportEntry['key'];
  title: string;
  columns: string[];
  rows: (string | number)[][];
}
