import { Inject, Injectable } from '@nestjs/common';
import type { ImportProblem, ImportResult, staffImportSchema, studentImportSchema } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db, Tx } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import type { Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import type { EmployeeCategory, EmploymentType, Gender, GuardianRelation } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { istDate } from '../calendar/working-days.js';
import { DEFAULT_SEQUENCES } from '../platform/application/numbering.js';
import { readChoice, readDate, readEmail, readPhone } from './cells.js';

type In<S extends z.ZodType> = z.output<S>;
type Row = { row: number; values: Record<string, string> };

const GENDERS: Record<string, Gender> = { male: 'MALE', m: 'MALE', boy: 'MALE', female: 'FEMALE', f: 'FEMALE', girl: 'FEMALE', other: 'OTHER' };
const RELATIONS: Record<string, GuardianRelation> = { father: 'FATHER', mother: 'MOTHER', legalguardian: 'LEGAL_GUARDIAN', guardian: 'LEGAL_GUARDIAN', other: 'OTHER' };
const CATEGORIES: Record<string, EmployeeCategory> = { teaching: 'TEACHING', nonteaching: 'NON_TEACHING', support: 'SUPPORT' };
const EMPLOYMENT: Record<string, EmploymentType> = { permanent: 'PERMANENT', probation: 'PROBATION', contract: 'CONTRACT', parttime: 'PART_TIME' };

const cell = (r: Row, key: string) => (r.values[key] ?? '').trim();
const nameKey = (first: string, last: string | null) => [first, last].filter(Boolean).join(' ').replace(/\s+/g, ' ').toLowerCase();
function splitName(full: string): { firstName: string; lastName: string | null } {
  const [first, ...rest] = full.replace(/\s+/g, ' ').split(' ');
  return { firstName: first!, lastName: rest.length ? rest.join(' ') : null };
}

interface PlannedGuardian {
  firstName: string;
  lastName: string | null;
  relation: GuardianRelation;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
}
interface PlannedStudent {
  admissionNo: string;
  firstName: string;
  lastName: string | null;
  dateOfBirth: string | null;
  gender: Gender;
  admittedOn: string;
  section: { id: string; academicYearId: string; joinedOn: Date } | null;
  guardians: PlannedGuardian[];
}
interface PlannedEmployee {
  employeeCode: string;
  firstName: string;
  lastName: string | null;
  departmentId: string;
  designation: string;
  category: EmployeeCategory;
  employment: EmploymentType;
  joinedOn: string;
  phone: string | null;
  email: string | null;
}

@Injectable()
export class ImportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Checking and importing are the same pass over the file. The plan is made inside the transaction
   * that carries it out, under a lock, so what was checked is what is written.
   */
  private run<T>(commit: boolean, plan: (tx: Tx) => Promise<{ add: T[]; alreadyHere: number; problems: ImportProblem[] }>, write: (tx: Tx, add: T[]) => Promise<void>): Promise<ImportResult> {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('data_import'))`;
        const { add, alreadyHere, problems } = await plan(tx);
        problems.sort((a, b) => a.row - b.row);
        const committed = commit && problems.length === 0;
        if (committed) await write(tx, add);
        return { committed, toAdd: add.length, alreadyHere, problems };
      },
      { timeout: 180_000, maxWait: 30_000 },
    );
  }

  /** Moves a number series past any imported numbers that look like its own, so it does not hand them out again. */
  private async reserve(tx: Tx, key: 'admission' | 'employee', numbers: string[]) {
    const def = DEFAULT_SEQUENCES[key]!;
    const shape = key === 'admission' ? /^ADM-\d{4}-(\d+)$/ : /^EMP-(\d+)$/;
    const highest = Math.max(0, ...numbers.map((n) => Number(shape.exec(n)?.[1] ?? 0)));
    if (highest === 0 || !Number.isSafeInteger(highest)) return;
    await tx.$executeRaw`
      INSERT INTO number_sequences (key, prefix_pattern, reset_policy, period_key, next_value)
      VALUES (${key}, ${def.pattern}, ${def.reset}::"ResetPolicy", '', ${highest + 1})
      ON CONFLICT (key) DO UPDATE SET next_value = GREATEST(number_sequences.next_value, ${highest + 1}), updated_at = now()`;
  }

  students(input: In<typeof studentImportSchema>, actor: Actor): Promise<ImportResult> {
    return this.run<PlannedStudent>(
      input.commit,
      async (tx) => {
        const year = await tx.academicYear.findFirst({ where: { id: input.academicYearId, status: { not: 'CLOSED' } } });
        if (!year) throw errors.notFound();
        // The same locks a manual allocation takes, held before seats are counted, so neither can overfill the other.
        await tx.$executeRaw`SELECT 1 FROM sections WHERE academic_year_id = ${year.id}::uuid ORDER BY id FOR UPDATE`;
        await tx.$executeRaw`SELECT 1 FROM academic_years WHERE id = ${year.id}::uuid FOR SHARE`;
        const sections = await tx.section.findMany({ where: { academicYearId: year.id }, include: { class: true, _count: { select: { enrollments: { where: { status: 'ACTIVE' } } } } } });
        const byName = new Map(sections.map((x) => [`${x.class.name}|${x.name}`.toLowerCase(), x]));
        const seats = new Map(sections.map((x) => [x.id, x.capacity - x._count.enrollments]));
        const numbers = input.rows.map((r) => cell(r, 'admissionNo')).filter(Boolean);
        const existing = new Map((await tx.student.findMany({ where: { admissionNo: { in: numbers } }, include: { person: true } })).map((x) => [x.admissionNo, x.person]));
        const today = istDate(this.clock.now());

        const add: PlannedStudent[] = [];
        const problems: ImportProblem[] = [];
        const seen = new Map<string, number>();
        let alreadyHere = 0;
        for (const r of input.rows) {
          const before = problems.length;
          const bad = (column: string, message: string) => void problems.push({ row: r.row, column, message });
          const required = (key: string, label: string) => {
            const v = cell(r, key);
            if (!v) bad(key, `${label} is required.`);
            return v;
          };
          const date = (key: string, text: string) => {
            if (!text) return null;
            const d = readDate(text);
            if (!d) bad(key, `"${text}" is not a date. Write it like 14/06/2014.`);
            else if (d > today) bad(key, 'This date is in the future.');
            return d;
          };

          const admissionNo = required('admissionNo', 'Admission number');
          const firstName = required('firstName', 'First name');
          const lastName = cell(r, 'lastName') || null;
          const admittedOn = date('admittedOn', required('admittedOn', 'Admission date'));
          const dateOfBirth = date('dateOfBirth', cell(r, 'dateOfBirth'));
          let gender: Gender = 'UNDISCLOSED';
          if (cell(r, 'gender')) {
            const g = readChoice(cell(r, 'gender'), GENDERS);
            if (g) gender = g;
            else bad('gender', 'Write Male, Female or Other, or leave it empty.');
          }

          if (admissionNo) {
            const first = seen.get(admissionNo);
            if (first !== undefined) {
              bad('admissionNo', `This admission number is also on row ${first}.`);
              continue;
            }
            seen.set(admissionNo, r.row);
            const here = existing.get(admissionNo);
            if (here) {
              if (firstName && nameKey(firstName, lastName) !== nameKey(here.firstName, here.lastName)) bad('admissionNo', `This admission number already belongs to ${[here.firstName, here.lastName].filter(Boolean).join(' ')}.`);
              else if (problems.length === before) alreadyHere++;
              continue;
            }
          }

          const [cls, sec] = [cell(r, 'class'), cell(r, 'section')];
          let section: PlannedStudent['section'] = null;
          let found: (typeof sections)[number] | undefined;
          if (cls || sec) {
            found = cls && sec ? byName.get(`${cls}|${sec}`.toLowerCase()) : undefined;
            if (!cls || !sec) bad('section', 'Fill in both Class and Section, or leave both empty.');
            else if (!found) bad('section', `There is no section ${cls} ${sec} in ${year.name}. Add it under Academics first.`);
            else if (admittedOn) {
              const admitted = new Date(admittedOn);
              section = { id: found.id, academicYearId: year.id, joinedOn: admitted > year.startsOn ? admitted : year.startsOn };
            }
          }

          const guardians: PlannedGuardian[] = [];
          for (const n of [1, 2] as const) {
            const k = `guardian${n}`;
            const [name, relationText, phoneText, emailText] = [cell(r, `${k}Name`), cell(r, `${k}Relation`), cell(r, `${k}Phone`), cell(r, `${k}Email`)];
            if (!name && !relationText && !phoneText && !emailText) continue;
            if (!name) {
              bad(`${k}Name`, "Enter the guardian's name, or clear their other details.");
              continue;
            }
            const relation = readChoice(relationText, RELATIONS);
            if (!relation) bad(`${k}Relation`, 'Write Father, Mother, Legal guardian or Other.');
            const phone = phoneText ? readPhone(phoneText) : null;
            if (phoneText && !phone) bad(`${k}Phone`, `"${phoneText}" is not a phone number. Write 10 digits, or start with + and the country code.`);
            const email = emailText ? readEmail(emailText) : null;
            if (emailText && !email) bad(`${k}Email`, `"${emailText}" is not an email address.`);
            if (relation) guardians.push({ ...splitName(name), relation, phone, email, isPrimary: guardians.length === 0 });
          }

          if (problems.length !== before) continue;
          if (found) {
            const left = seats.get(found.id)!;
            if (left <= 0) {
              bad('section', `${found.class.name} ${found.name} has ${found.capacity} seats, and they are all taken by this point in the file. Raise the number of seats under Academics, or move this student to another section.`);
              continue;
            }
            seats.set(found.id, left - 1);
          }
          add.push({ admissionNo, firstName, lastName, dateOfBirth, gender, admittedOn: admittedOn!, section, guardians });
        }
        return { add, alreadyHere, problems };
      },
      async (tx, add) => {
        if (add.length === 0) return;
        // One record per real person: a guardian is the same person if the name and the phone (or, without one, the email) match.
        const keyOf = (g: { firstName: string; lastName: string | null; phone: string | null; email: string | null }) =>
          g.phone ? `p|${g.phone}|${nameKey(g.firstName, g.lastName)}` : g.email ? `e|${g.email}|${nameKey(g.firstName, g.lastName)}` : null;
        const all = add.flatMap((x) => x.guardians);
        const phones = [...new Set(all.map((g) => g.phone).filter((x): x is string => x !== null))];
        const emails = [...new Set(all.map((g) => g.email).filter((x): x is string => x !== null))];
        const known = new Map<string, string>();
        for (const g of await tx.guardian.findMany({ where: { person: { OR: [{ primaryPhone: { in: phones } }, { email: { in: emails } }] } }, include: { person: true } })) {
          const person = { firstName: g.person.firstName, lastName: g.person.lastName };
          if (g.person.primaryPhone) known.set(keyOf({ ...person, phone: g.person.primaryPhone, email: null })!, g.id);
          if (g.person.email) known.set(keyOf({ ...person, phone: null, email: g.person.email.toLowerCase() })!, g.id);
        }
        const by = actor.userId;
        for (const x of add) {
          const person = await tx.person.create({ data: { firstName: x.firstName, lastName: x.lastName, gender: x.gender, dateOfBirth: x.dateOfBirth ? new Date(x.dateOfBirth) : null, createdBy: by }, select: { id: true } });
          const student = await tx.student.create({ data: { personId: person.id, admissionNo: x.admissionNo, admittedOn: new Date(x.admittedOn), createdBy: by }, select: { id: true } });
          if (x.section) await tx.enrollment.create({ data: { studentId: student.id, sectionId: x.section.id, academicYearId: x.section.academicYearId, joinedOn: x.section.joinedOn, createdBy: by } });
          const linked = new Set<string>();
          for (const g of x.guardians) {
            const key = keyOf(g);
            let id = key ? known.get(key) : undefined;
            if (!id) {
              const gp = await tx.person.create({ data: { firstName: g.firstName, lastName: g.lastName, primaryPhone: g.phone, email: g.email, createdBy: by }, select: { id: true } });
              id = (await tx.guardian.create({ data: { personId: gp.id, createdBy: by }, select: { id: true } })).id;
              if (key) known.set(key, id);
            }
            if (linked.has(id)) continue;
            linked.add(id);
            // Portal access and permission to collect the child are granted deliberately, later, never by a spreadsheet.
            await tx.studentGuardian.create({ data: { studentId: student.id, guardianId: id, relation: g.relation, isPrimary: g.isPrimary, createdBy: by } });
          }
        }
        await this.reserve(tx, 'admission', add.map((x) => x.admissionNo));
        await audit(tx, actor, { action: 'data_import.students', entityType: 'academic_year', entityId: input.academicYearId, after: { students: add.length } });
      },
    );
  }

  staff(input: In<typeof staffImportSchema>, actor: Actor): Promise<ImportResult> {
    return this.run<PlannedEmployee>(
      input.commit,
      async (tx) => {
        const departments = new Map((await tx.department.findMany({ where: { archivedAt: null } })).map((d) => [d.name.toLowerCase(), d.id]));
        const codes = input.rows.map((r) => cell(r, 'employeeCode')).filter(Boolean);
        const existing = new Map((await tx.employee.findMany({ where: { employeeCode: { in: codes } }, include: { person: true } })).map((x) => [x.employeeCode, x.person]));
        const today = istDate(this.clock.now());
        const add: PlannedEmployee[] = [];
        const problems: ImportProblem[] = [];
        const seen = new Map<string, number>();
        let alreadyHere = 0;
        for (const r of input.rows) {
          const before = problems.length;
          const bad = (column: string, message: string) => void problems.push({ row: r.row, column, message });
          const required = (key: string, label: string) => {
            const v = cell(r, key);
            if (!v) bad(key, `${label} is required.`);
            return v;
          };
          const employeeCode = required('employeeCode', 'Staff code');
          const firstName = required('firstName', 'First name');
          const lastName = cell(r, 'lastName') || null;
          if (employeeCode) {
            const first = seen.get(employeeCode);
            if (first !== undefined) {
              bad('employeeCode', `This staff code is also on row ${first}.`);
              continue;
            }
            seen.set(employeeCode, r.row);
            const here = existing.get(employeeCode);
            if (here) {
              if (firstName && nameKey(firstName, lastName) !== nameKey(here.firstName, here.lastName)) bad('employeeCode', `This staff code already belongs to ${[here.firstName, here.lastName].filter(Boolean).join(' ')}.`);
              else if (problems.length === before) alreadyHere++;
              continue;
            }
          }
          const department = required('department', 'Department');
          const departmentId = departments.get(department.toLowerCase());
          if (department && !departmentId) bad('department', `There is no department called ${department}. Add it under Staff first.`);
          const designation = required('designation', 'Designation');
          const categoryText = required('category', 'Category');
          const category = readChoice(categoryText, CATEGORIES);
          if (categoryText && !category) bad('category', 'Write Teaching, Non-teaching, Support.');
          const employmentText = required('employment', 'Employment');
          const employment = readChoice(employmentText, EMPLOYMENT);
          if (employmentText && !employment) bad('employment', 'Write Permanent, Probation, Contract, Part time.');
          const joinedText = required('joinedOn', 'Joining date');
          const joinedOn = joinedText ? readDate(joinedText) : null;
          if (joinedText && !joinedOn) bad('joinedOn', `"${joinedText}" is not a date. Write it like 01/06/2019.`);
          else if (joinedOn && joinedOn > today) bad('joinedOn', 'This date is in the future.');
          const phoneText = cell(r, 'phone');
          const phone = phoneText ? readPhone(phoneText) : null;
          if (phoneText && !phone) bad('phone', `"${phoneText}" is not a phone number. Write 10 digits, or start with + and the country code.`);
          const emailText = cell(r, 'email');
          const email = emailText ? readEmail(emailText) : null;
          if (emailText && !email) bad('email', `"${emailText}" is not an email address.`);
          if (problems.length !== before) continue;
          add.push({ employeeCode, firstName, lastName, departmentId: departmentId!, designation, category: category!, employment: employment!, joinedOn: joinedOn!, phone, email });
        }
        return { add, alreadyHere, problems };
      },
      async (tx, add) => {
        if (add.length === 0) return;
        for (const x of add) {
          const person = await tx.person.create({ data: { firstName: x.firstName, lastName: x.lastName, primaryPhone: x.phone, email: x.email, createdBy: actor.userId }, select: { id: true } });
          await tx.employee.create({ data: { personId: person.id, employeeCode: x.employeeCode, departmentId: x.departmentId, designation: x.designation, category: x.category, employment: x.employment, joinedOn: new Date(x.joinedOn), createdBy: actor.userId } });
        }
        await this.reserve(tx, 'employee', add.map((x) => x.employeeCode));
        await audit(tx, actor, { action: 'data_import.staff', entityType: 'user', entityId: actor.userId!, after: { staff: add.length } });
      },
    );
  }
}
