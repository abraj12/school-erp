import { z } from 'zod';

const name = z.string().trim().min(1).max(100);
const date = z.iso.date();

export const departmentKinds = ['ACADEMIC', 'ADMINISTRATIVE', 'SUPPORT'] as const;
export const employeeCategories = ['TEACHING', 'NON_TEACHING', 'SUPPORT'] as const;
export const employmentTypes = ['PERMANENT', 'PROBATION', 'CONTRACT', 'PART_TIME'] as const;
export const subjectKinds = ['THEORY', 'PRACTICAL', 'CO_SCHOLASTIC'] as const;

export const createDepartmentSchema = z.object({ name, kind: z.enum(departmentKinds) });
export const createEmployeeSchema = z.object({
  /** Existing sign-in account this employee uses, if any. */
  userId: z.uuid().optional(),
  firstName: name,
  lastName: name.optional(),
  departmentId: z.uuid(),
  designation: name,
  category: z.enum(employeeCategories),
  employment: z.enum(employmentTypes),
  joinedOn: date,
});
export const updateEmployeeSchema = z
  .object({ firstName: name, lastName: name.nullable(), departmentId: z.uuid(), designation: name, category: z.enum(employeeCategories), employment: z.enum(employmentTypes), joinedOn: date })
  .partial();
export const updateDepartmentSchema = z.object({ headId: z.uuid().nullable() });
export const updateSubjectSchema = z.object({ name, kind: z.enum(subjectKinds), archived: z.boolean() }).partial();
export const subjectQuerySchema = z.object({ includeArchived: z.stringbool().default(false) });
export const createSubjectSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name,
  kind: z.enum(subjectKinds),
});
export const createTeachingAssignmentSchema = z.object({
  employeeId: z.uuid(),
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  validFrom: date,
});
export const endTeachingAssignmentSchema = z.object({ validUntil: date });

export interface DepartmentView {
  id: string;
  name: string;
  kind: (typeof departmentKinds)[number];
  head: { id: string; name: string } | null;
}
export interface EmployeeView {
  id: string;
  employeeCode: string;
  firstName: string;
  lastName: string | null;
  department: string;
  departmentId: string;
  employment: (typeof employmentTypes)[number];
  joinedOn: string;
  designation: string;
  category: (typeof employeeCategories)[number];
  status: string;
}
export interface SubjectView {
  id: string;
  code: string;
  name: string;
  kind: (typeof subjectKinds)[number];
  archived: boolean;
}
export interface TeachingAssignmentView {
  id: string;
  teacher: string;
  class: string;
  section: string;
  subject: string;
  validFrom: string;
  validUntil: string | null;
}
