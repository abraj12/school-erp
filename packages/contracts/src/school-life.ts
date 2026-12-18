import { z } from 'zod';

const name = z.string().trim().min(1).max(150);
const code = z.string().trim().min(1).max(30);

export const buildingKinds = ['ACADEMIC', 'ADMIN', 'HOSTEL', 'SPORTS', 'OTHER'] as const;
export const roomKinds = ['CLASSROOM', 'LAB', 'OFFICE', 'STORE', 'HALL', 'DORMITORY', 'OTHER'] as const;
export const createBuildingSchema = z.object({ code, name, kind: z.enum(buildingKinds) });
export const createRoomSchema = z.object({
  buildingId: z.uuid(), code, name, floor: z.int().min(-5).max(100), kind: z.enum(roomKinds), capacity: z.int().min(1).max(100_000),
});
export const createBookingSchema = z
  .object({ roomId: z.uuid(), purpose: name, startsAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }) })
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), { path: ['endsAt'], message: 'The booking must end after it starts.' });
export const bookingDecisionSchema = z.object({ decision: z.enum(['APPROVED', 'REJECTED', 'CANCELLED']) });

export const exitEmployeeSchema = z.object({ exitedOn: z.iso.date(), reason: z.string().trim().min(3).max(500) });

export const audienceSchema = z
  .object({
    staff: z.boolean().optional(),
    guardians: z
      .union([
        z.strictObject({ all: z.literal(true) }),
        z.strictObject({ classIds: z.array(z.uuid()).min(1).max(100) }),
        z.strictObject({ sectionIds: z.array(z.uuid()).min(1).max(500) }),
      ])
      .optional(),
  })
  .refine((v) => v.staff || v.guardians, 'Choose who this announcement is for.');
export type Audience = z.output<typeof audienceSchema>;
export const announcementSchema = z.object({
  title: name,
  body: z.string().trim().min(1).max(5000),
  audience: audienceSchema,
  requiresAck: z.boolean().optional(),
});
export const scheduleAnnouncementSchema = z.object({ publishAt: z.iso.datetime({ offset: true }) });
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use hours and minutes, like 21:00.');
export const notificationPreferencesSchema = z
  .object({ emailOn: z.boolean(), smsOn: z.boolean(), pushOn: z.boolean(), quietFrom: clock.nullable(), quietUntil: clock.nullable() })
  .refine((v) => (v.quietFrom === null) === (v.quietUntil === null), { path: ['quietUntil'], message: 'Give both the start and the end of quiet hours, or neither.' });
export type NotificationPreferences = z.output<typeof notificationPreferencesSchema>;
export const audiencePreviewSchema = z.object({ audience: audienceSchema });

export const homeQuerySchema = z.object({ student: z.uuid() });

export interface BuildingView {
  id: string;
  code: string;
  name: string;
  kind: (typeof buildingKinds)[number];
}
export interface RoomView {
  id: string;
  code: string;
  name: string;
  building: string;
  floor: number;
  kind: (typeof roomKinds)[number];
  capacity: number;
}
export interface BookingView {
  id: string;
  room: string;
  purpose: string;
  startsAt: string;
  endsAt: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
}
export interface AnnouncementView {
  id: string;
  title: string;
  body: string;
  audience: Audience;
  status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'RETRACTED';
  publishAt: string | null;
  requiresAck: boolean;
}
export interface MyAnnouncement {
  id: string;
  title: string;
  body: string;
  publishedAt: string | null;
  requiresAck: boolean;
  acknowledged: boolean;
}
export interface AckSummary {
  recipients: number;
  acknowledged: number;
  pending: { personId: string; name: string }[];
}
export interface DeliveryLogRow {
  id: string;
  event: string;
  channel: string;
  status: string;
  error: string | null;
  destination: string | null;
  createdAt: string;
}
export interface TeachingToday {
  date: string;
  sections: {
    id: string;
    class: string;
    section: string;
    register: 'NOT_A_SCHOOL_DAY' | 'NOT_TAKEN' | 'OPEN' | 'SUBMITTED' | 'LOCKED';
  }[];
}
export interface ChildView {
  id: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  class: string | null;
  section: string | null;
}
export interface PortalHome {
  attendance: {
    percent: number | null;
    workingDays: number;
    today: 'PRESENT' | 'ABSENT' | 'LATE' | 'HALF_DAY' | 'ON_LEAVE' | 'EXCUSED' | null;
  } | null;
}
