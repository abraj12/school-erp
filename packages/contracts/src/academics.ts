import { z } from 'zod';

const name = z.string().trim().min(1).max(100);
const date = z.iso.date();

export const createAcademicYearSchema = z
  .object({ name, startsOn: date, endsOn: date })
  .refine((v) => v.endsOn > v.startsOn, { path: ['endsOn'], message: 'The end date must be after the start date.' });

export const academicYearStatuses = ['PLANNED', 'ACTIVE', 'CLOSING', 'CLOSED'] as const;
export const academicYearTransitionSchema = z.object({ to: z.enum(academicYearStatuses) });

export const cloneYearSchema = z.object({ fromYearId: z.uuid() });

export const classStages = ['PRE_PRIMARY', 'PRIMARY', 'MIDDLE', 'SECONDARY', 'SENIOR'] as const;
export const createClassSchema = z.object({ name, level: z.int().min(-5).max(20), stage: z.enum(classStages) });
export const updateClassSchema = createClassSchema.partial();

const capacity = z.int().min(1).max(1000);
export const createSectionSchema = z.object({ academicYearId: z.uuid(), classId: z.uuid(), name, capacity });
export const updateSectionSchema = z.object({ name, capacity, classTeacherId: z.uuid().nullable() }).partial();
export const sectionQuerySchema = z.object({ academicYearId: z.uuid() });

export interface AcademicYearView {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
  status: (typeof academicYearStatuses)[number];
}
export interface ClassView {
  id: string;
  name: string;
  level: number;
  stage: (typeof classStages)[number];
}
export interface SectionView {
  classTeacher: { id: string; name: string } | null;
  id: string;
  name: string;
  capacity: number;
  enrolled: number;
  class: { id: string; name: string };
}
