import { z } from 'zod';

/** Every setting the code reads, with its default and the range an administrator may choose from. */
export const SETTINGS = {
  'attendance.minimumPercent': { category: 'attendance', schema: z.number().min(0).max(100), default: 75 },
  'attendance.alertHoldMinutes': { category: 'attendance', schema: z.number().int().min(0).max(240), default: 15 },
  'attendance.registerLockHours': { category: 'attendance', schema: z.number().int().min(1).max(168), default: 24 },
  'fees.lateFeeGraceDays': { category: 'fees', schema: z.number().int().min(0).max(90), default: 7 },
  'hostel.missingEscalationMinutes': { category: 'hostel', schema: z.number().int().min(5).max(30), default: 15 },
  'transport.speedAlertKmph': { category: 'transport', schema: z.number().int().min(20).max(80), default: 50 },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);
