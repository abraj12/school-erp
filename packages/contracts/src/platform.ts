import { z } from 'zod';

export const schoolProfileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  legalName: z.string().trim().min(1).max(200),
  board: z.string().trim().min(1).max(100),
  affiliationNo: z.string().trim().max(100).nullish(),
  udiseCode: z.string().trim().max(20).nullish(),
  address: z.object({
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(1).max(100),
    state: z.string().trim().min(1).max(100),
    postalCode: z.string().trim().min(3).max(12),
  }),
  phone: z.string().trim().min(5).max(20),
  email: z.email(),
  website: z.url({ protocol: /^https?$/ }).nullish(),
  /** Required when the profile already exists: the value the client last read. */
  updatedAt: z.iso.datetime().optional(),
});
export type SchoolProfileInput = z.infer<typeof schoolProfileSchema>;

export const settingValueSchema = z.object({ value: z.unknown() });
export const sequenceUpdateSchema = z.object({ nextValue: z.number().int().positive() });
export const integrationProviderSchema = z.enum([
  'RAZORPAY', 'RESEND', 'SMS', 'WHATSAPP', 'FCM', 'S3', 'GPS', 'BIOMETRIC', 'RFID', 'AI', 'SENTRY',
]);
export const integrationUpdateSchema = z.object({
  enabled: z.boolean(),
  secretRef: z.string().max(300),
  config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export const backupRunSchema = z.object({
  kind: z.enum(['SNAPSHOT', 'LOGICAL', 'FILES', 'RESTORE_DRILL']),
  status: z.enum(['RUNNING', 'SUCCESS', 'FAILED']),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  location: z.string().max(500),
  sizeBytes: z.number().int().nonnegative().optional(),
  checksum: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
});

export interface IntegrationView {
  key: 'EMAIL' | 'TEXT_MESSAGES' | 'ONLINE_PAYMENTS' | 'FILE_STORAGE' | 'VIRUS_CHECK' | 'AI_SUMMARIES';
  name: string;
  /** What the school uses it for, in plain words. */
  what: string;
  state: 'CONNECTED' | 'NOT_CONNECTED';
  /** What is missing, or what to do about it. Never a value. */
  howTo: string;
}

export interface SetupStep {
  key: 'PROFILE' | 'YEAR' | 'CLASSES' | 'SUBJECTS' | 'GRADING' | 'STAFF' | 'STUDENTS' | 'FEES';
  done: boolean;
}
