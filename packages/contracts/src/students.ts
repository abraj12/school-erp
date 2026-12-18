import { z } from 'zod';

const name = z.string().trim().min(1).max(100);
const date = z.iso.date();
const reason = z.string().trim().min(3).max(500);

export const studentStatuses = ['ACTIVE', 'SUSPENDED', 'TRANSFERRED', 'WITHDRAWN', 'GRADUATED', 'DECEASED'] as const;
export const genders = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'] as const;
export const guardianRelations = ['FATHER', 'MOTHER', 'LEGAL_GUARDIAN', 'OTHER'] as const;

const identity = {
  firstName: name,
  lastName: name.optional(),
  dateOfBirth: date.optional(),
  gender: z.enum(genders).optional(),
};
export const createStudentSchema = z.object({ ...identity, admittedOn: date });
export const updateStudentSchema = z.object({ ...identity, lastName: name.nullable(), dateOfBirth: date.nullable() }).partial();
export const studentAccountSchema = z.object({ email: z.email().max(200) });
export const studentQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(studentStatuses).optional(),
});

export const allocateSchema = z.object({
  sectionId: z.uuid(),
  studentIds: z.array(z.uuid()).min(1).max(200).refine((ids) => new Set(ids).size === ids.length, 'A student is listed twice.'),
  joinedOn: date,
  overrideReason: reason.optional(),
});
export const sectionChangeSchema = z.object({
  sectionId: z.uuid(),
  effectiveOn: date,
  reason,
  overrideReason: reason.optional(),
});
export const statusChangeSchema = z.object({
  to: z.enum(studentStatuses),
  effectiveOn: date,
  reason,
  overrideClearance: z.boolean().default(false),
});

const phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use the full number with country code, for example +919876543210');

/** Portal access is deliberately absent: it is granted by inviting the guardian. */
export const updateGuardianSchema = z
  .object({
    firstName: name,
    lastName: name.nullable(),
    phone: phone.nullable(),
    email: z.email().nullable(),
    relation: z.enum(guardianRelations),
    isPrimary: z.boolean(),
    pickupAllowed: z.boolean(),
    isFeePayer: z.boolean(),
  })
  .partial();

const flags = {
  relation: z.enum(guardianRelations),
  isPrimary: z.boolean().default(false),
  portalAccess: z.boolean().default(false),
  pickupAllowed: z.boolean().default(false),
  isFeePayer: z.boolean().default(false),
};
export const linkGuardianSchema = z.union([
  z.object({ guardianId: z.uuid(), ...flags }),
  z.object({
    firstName: name,
    lastName: name.optional(),
    phone: phone.optional(),
    email: z.email().optional(),
    ...flags,
  }),
]);

export interface StudentListItem {
  id: string;
  admissionNo: string;
  firstName: string;
  lastName: string | null;
  status: (typeof studentStatuses)[number];
}
export interface StudentGuardianView {
  guardianId: string;
  firstName: string;
  lastName: string | null;
  phone: string | null;
  email: string | null;
  relation: (typeof guardianRelations)[number];
  isPrimary: boolean;
  portalAccess: boolean;
  pickupAllowed: boolean;
  isFeePayer: boolean;
  /** Set when the field is, or will become, a way to sign in to their account, so staff cannot edit it. */
  emailLocked: boolean;
  phoneLocked: boolean;
}
export interface StudentView extends StudentListItem {
  admittedOn: string;
  dateOfBirth: string | null;
  gender: (typeof genders)[number];
  enrollments: {
    id: string;
    status: string;
    year: string;
    academicYearId: string;
    class: string;
    section: string;
    sectionId: string;
    rollNo: number | null;
    joinedOn: string;
    leftOn: string | null;
  }[];
  /** Present only for callers with guardians.read. */
  guardians?: StudentGuardianView[];
  siblings?: StudentListItem[];
}
