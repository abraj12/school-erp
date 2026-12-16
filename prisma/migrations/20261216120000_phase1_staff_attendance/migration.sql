CREATE TYPE "DepartmentKind" AS ENUM ('ACADEMIC', 'ADMINISTRATIVE', 'SUPPORT');
CREATE TYPE "EmployeeCategory" AS ENUM ('TEACHING', 'NON_TEACHING', 'SUPPORT');
CREATE TYPE "EmploymentType" AS ENUM ('PERMANENT', 'PROBATION', 'CONTRACT', 'PART_TIME');
CREATE TYPE "EmployeeStatus" AS ENUM ('ACTIVE', 'ON_NOTICE', 'SUSPENDED', 'EXITED');
CREATE TYPE "SubjectKind" AS ENUM ('THEORY', 'PRACTICAL', 'CO_SCHOLASTIC');
CREATE TYPE "AttendanceMode" AS ENUM ('DAILY', 'SESSION', 'PERIOD');
CREATE TYPE "RegisterStatus" AS ENUM ('OPEN', 'SUBMITTED', 'LOCKED');
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'ON_LEAVE', 'EXCUSED');

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL UNIQUE,
  kind "DepartmentKind" NOT NULL,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE employees (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id uuid NOT NULL REFERENCES persons (id) ON DELETE RESTRICT ON UPDATE CASCADE UNIQUE,
  employee_code text NOT NULL UNIQUE,
  department_id uuid NOT NULL REFERENCES departments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  designation text NOT NULL,
  category "EmployeeCategory" NOT NULL,
  employment "EmploymentType" NOT NULL,
  joined_on date NOT NULL,
  exited_on date,
  status "EmployeeStatus" NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "employees_department_id_idx" ON employees (department_id);

CREATE TABLE subjects (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  kind "SubjectKind" NOT NULL,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE teaching_assignments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  section_id uuid NOT NULL REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  subject_id uuid NOT NULL REFERENCES subjects (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  valid_from date NOT NULL,
  valid_until date,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT teaching_assignments_dates CHECK (valid_until IS NULL OR valid_until >= valid_from)
);
CREATE INDEX "teaching_assignments_employee_id_idx" ON teaching_assignments (employee_id);
CREATE INDEX "teaching_assignments_section_id_idx" ON teaching_assignments (section_id);
CREATE INDEX "teaching_assignments_subject_id_idx" ON teaching_assignments (subject_id);

CREATE TABLE session_configs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE UNIQUE,
  weekly_off integer[] NOT NULL DEFAULT ARRAY[0],
  attendance_mode "AttendanceMode" NOT NULL DEFAULT 'DAILY',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
INSERT INTO session_configs (academic_year_id) SELECT id FROM academic_years;

CREATE TABLE attendance_registers (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  section_id uuid NOT NULL REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  date date NOT NULL,
  status "RegisterStatus" NOT NULL DEFAULT 'OPEN',
  submitted_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "attendance_registers_section_id_date_key" ON attendance_registers (section_id, date);

CREATE TABLE attendance_records (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  register_id uuid NOT NULL REFERENCES attendance_registers (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  enrollment_id uuid NOT NULL REFERENCES enrollments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status "AttendanceStatus" NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "attendance_records_register_id_enrollment_id_key" ON attendance_records (register_id, enrollment_id);
CREATE INDEX "attendance_records_enrollment_id_idx" ON attendance_records (enrollment_id);

SELECT add_actor_foreign_keys();
