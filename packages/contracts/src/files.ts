import { z } from 'zod';

export const uploadIntentSchema = z.object({
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().min(1).max(150),
  sizeBytes: z.number().int().positive(),
  // PUBLIC is assigned by the server when content is published, never by the uploader.
  classification: z.enum(['INTERNAL', 'CONFIDENTIAL', 'RESTRICTED']),
});
export type UploadIntentInput = z.infer<typeof uploadIntentSchema>;
