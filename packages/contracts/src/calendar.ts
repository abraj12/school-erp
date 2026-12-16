import { z } from 'zod';
import { classStages } from './academics.js';

const date = z.iso.date();
const name = z.string().trim().min(1).max(150);

export const leaveTreatments = ['ABSENT', 'PRESENT', 'EXCLUDED'] as const;
export const sessionConfigSchema = z.object({
  weeklyOff: z
    .array(z.int().min(0).max(6))
    .max(6, 'At least one day of the week must be a school day.')
    .refine((d) => new Set(d).size === d.length, 'A weekday is listed twice.'),
  leaveTreatment: z.enum(leaveTreatments),
});

const range = <T extends { from: string; to: string }>(v: T) => v.to >= v.from;
export const createTermSchema = z
  .object({ name, startsOn: date, endsOn: date })
  .refine((v) => v.endsOn >= v.startsOn, { path: ['endsOn'], message: 'The end date cannot be before the start date.' });

export const holidayKinds = ['HOLIDAY', 'WORKING_DAY'] as const;
export const createHolidaySchema = z
  .object({
    academicYearId: z.uuid(),
    kind: z.enum(holidayKinds),
    title: name,
    from: date,
    to: date,
    /** Leave out for the whole school. */
    stages: z.array(z.enum(classStages)).min(1).optional(),
    /** Required when attendance has already been taken on the dates being closed. */
    confirmVoid: z.boolean().default(false),
  })
  .refine(range, { path: ['to'], message: 'The end date cannot be before the start date.' });
export const holidayQuerySchema = z.object({ academicYearId: z.uuid() });
export const workingDaysQuerySchema = z
  .object({ from: date, to: date, classId: z.uuid() })
  .refine(range, { path: ['to'], message: 'The end date cannot be before the start date.' })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 400 * 86_400_000, { path: ['to'], message: 'Choose a shorter range.' });

export type SessionConfigView = z.output<typeof sessionConfigSchema>;
export interface TermView {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
}
export interface HolidayView {
  id: string;
  kind: (typeof holidayKinds)[number];
  title: string;
  from: string;
  to: string;
  stages: (typeof classStages)[number][] | null;
}
