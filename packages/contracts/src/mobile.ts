import { z } from 'zod';
import { attendanceStatuses } from './attendance.js';
import { mealKinds, rollCallMarks } from './residential.js';

/** What the phone can do with no signal. Everything else (payments, approvals, results, messages) needs a connection. */
export const syncOperationTypes = ['ATTENDANCE_REGISTER', 'HOSTEL_ROLL_CALL', 'TRIP_BOARDING', 'MEAL_SERVED', 'GATE_PASS'] as const;
export type SyncOperationType = (typeof syncOperationTypes)[number];

export const syncPayloads = {
  ATTENDANCE_REGISTER: z.object({
    sectionId: z.uuid(),
    date: z.iso.date(),
    records: z.array(z.object({ enrollmentId: z.uuid(), status: z.enum(attendanceStatuses) })).min(1).max(500),
  }),
  HOSTEL_ROLL_CALL: z.object({
    hostelId: z.uuid(),
    date: z.iso.date(),
    slot: z.enum(['MORNING', 'EVENING', 'NIGHT']),
    records: z.array(z.object({ admissionId: z.uuid(), status: z.enum(rollCallMarks) })).max(2000),
  }),
  TRIP_BOARDING: z.object({ tripId: z.uuid(), studentId: z.uuid(), kind: z.enum(['BOARDED', 'ALIGHTED', 'NO_SHOW']) }),
  MEAL_SERVED: z.object({ venueId: z.uuid(), studentId: z.uuid(), meal: z.enum(mealKinds) }),
  GATE_PASS: z.object({ passId: z.uuid(), direction: z.enum(['out', 'in']) }),
} as const satisfies Record<SyncOperationType, z.ZodType>;

/** The type is checked on the server one operation at a time, so one unknown type never turns away the rest. */
export const syncRequestSchema = z.object({
  operations: z
    .array(z.object({ clientUuid: z.uuid(), type: z.string().max(40), payload: z.unknown(), occurredAt: z.iso.datetime({ offset: true }) }))
    .max(100),
});

export type SyncStatus = 'APPLIED' | 'DUPLICATE' | 'REJECTED' | 'RETRY';
export interface SyncResult {
  clientUuid: string;
  status: SyncStatus;
  /** Set when REJECTED or RETRY. */
  code?: string;
  message?: string;
}

export interface MobileBootstrap {
  serverTime: string;
  person: { name: string };
  roles: string[];
  /** Today's sections the person may take attendance for, with their students. */
  sections: { id: string; class: string; section: string; students: { enrollmentId: string; name: string; rollNo: number | null }[] }[];
  hostels: { id: string; name: string; residents: { admissionId: string; name: string }[] }[];
  trips: { id: string; route: string; direction: string; status: string; students: { id: string; name: string; stop: string; mark: string | null }[] }[];
  venues: { id: string; name: string; subscribers: { id: string; name: string }[] }[];
  gatePasses: { id: string; passNo: string; kind: string; person: string; validUntil: string; status: string }[];
}
