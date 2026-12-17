import { z } from 'zod';

const rows = z
  .array(z.object({ row: z.int().min(1), values: z.record(z.string(), z.string().max(500)) }))
  .min(1, 'The file has no rows to import.')
  .max(5000, 'Import at most 5,000 rows at a time.');
export const studentImportSchema = z.object({ academicYearId: z.uuid(), commit: z.boolean(), rows });
export const staffImportSchema = z.object({ commit: z.boolean(), rows });

export interface ImportProblem {
  row: number;
  column: string;
  message: string;
}
export interface ImportResult {
  committed: boolean;
  toAdd: number;
  alreadyHere: number;
  problems: ImportProblem[];
}

/** The columns of each template, in order. The screen maps Excel headings to keys with these. */
export const studentImportColumns = [
  { key: 'admissionNo', heading: 'Admission number', required: true },
  { key: 'firstName', heading: 'First name', required: true },
  { key: 'lastName', heading: 'Last name', required: false },
  { key: 'dateOfBirth', heading: 'Date of birth', required: false },
  { key: 'gender', heading: 'Gender', required: false },
  { key: 'admittedOn', heading: 'Admission date', required: true },
  { key: 'class', heading: 'Class', required: false },
  { key: 'section', heading: 'Section', required: false },
  { key: 'guardian1Name', heading: 'Guardian 1 name', required: false },
  { key: 'guardian1Relation', heading: 'Guardian 1 relation', required: false },
  { key: 'guardian1Phone', heading: 'Guardian 1 phone', required: false },
  { key: 'guardian1Email', heading: 'Guardian 1 email', required: false },
  { key: 'guardian2Name', heading: 'Guardian 2 name', required: false },
  { key: 'guardian2Relation', heading: 'Guardian 2 relation', required: false },
  { key: 'guardian2Phone', heading: 'Guardian 2 phone', required: false },
  { key: 'guardian2Email', heading: 'Guardian 2 email', required: false },
] as const;
export const staffImportColumns = [
  { key: 'employeeCode', heading: 'Staff code', required: true },
  { key: 'firstName', heading: 'First name', required: true },
  { key: 'lastName', heading: 'Last name', required: false },
  { key: 'department', heading: 'Department', required: true },
  { key: 'designation', heading: 'Designation', required: true },
  { key: 'category', heading: 'Category', required: true },
  { key: 'employment', heading: 'Employment', required: true },
  { key: 'joinedOn', heading: 'Joining date', required: true },
  { key: 'phone', heading: 'Phone', required: false },
  { key: 'email', heading: 'Email', required: false },
] as const;
