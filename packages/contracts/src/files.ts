import { z } from 'zod';

export const uploadIntentSchema = z.object({
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().min(1).max(150),
  sizeBytes: z.number().int().positive(),
  // PUBLIC is assigned by the server when content is published, never by the uploader.
  classification: z.enum(['INTERNAL', 'CONFIDENTIAL', 'RESTRICTED']),
});
export type UploadIntentInput = z.infer<typeof uploadIntentSchema>;

/** A file attached to a record, with where its virus scan has got to. */
export interface AttachedFileView {
  id: string;
  name: string;
  scan: 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR';
}

export const setPhotoSchema = z.object({ fileId: z.uuid() });
export interface StudentPhotoView {
  /** The photo on show: the newest one that has passed its virus check. */
  fileId: string | null;
  /** Set when a newer upload is still being checked, or was turned away. */
  pending: 'PENDING' | 'INFECTED' | 'ERROR' | null;
}

export const studentDocumentKinds = ['BIRTH_CERTIFICATE', 'TRANSFER_CERTIFICATE', 'MARKSHEET', 'ADDRESS_PROOF', 'MEDICAL', 'OTHER'] as const;
export const addStudentDocumentSchema = z.object({ kind: z.enum(studentDocumentKinds), fileId: z.uuid() });
export const documentDecisionSchema = z.object({ verified: z.boolean() });
export interface StudentDocumentView {
  id: string;
  kind: (typeof studentDocumentKinds)[number];
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  file: AttachedFileView;
}
