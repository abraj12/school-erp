import { z } from 'zod';

const client = z.enum(['web', 'mobile']);
const identifier = z.string().trim().min(3).max(254);
const password = z.string().min(1).max(256);
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, e.g. +919876543210');

export const loginSchema = z.object({ identifier, password, client });
export const mfaVerifySchema = z
  .object({
    challengeToken: z.string().min(10).max(200),
    client,
    code: z.string().min(1).max(20).optional(),
    recoveryCode: z.string().min(1).max(40).optional(),
  })
  .refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode), 'Send either code or recoveryCode');
export const mfaConfirmSchema = z.object({ code: z.string().min(1).max(20) });
export const changePasswordSchema = z.object({ currentPassword: password, newPassword: password });
export const forgotPasswordSchema = z.object({ identifier });
export const resetPasswordSchema = z.object({ token: z.string().min(10).max(200), newPassword: password });
export const contactCodeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('EMAIL'), value: z.email().max(200) }),
  z.object({ kind: z.literal('PHONE'), value: z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use the full number with country code, for example +919876543210') }),
]);
export const contactVerifySchema = z.intersection(contactCodeSchema, z.object({ code: z.string().trim().regex(/^\d{6}$/), currentPassword: z.string().min(1).max(200) }));
export const otpRequestSchema = z.object({ phone });
export const otpVerifySchema = z.object({ phone, code: z.string().min(1).max(10), client });

export type ClientKind = z.infer<typeof client>;
export type SignInResult =
  | { status: 'SIGNED_IN'; csrfToken: string; token?: string }
  | { status: 'MFA_REQUIRED'; challengeToken: string };

export interface Me {
  id: string;
  loginIdentifier: string;
  name: string;
  roles: string[];
  permissions: string[];
  mfaEnabled: boolean;
  mfaSetupRequired: boolean;
  mustChangePassword: boolean;
  csrfToken: string;
}
