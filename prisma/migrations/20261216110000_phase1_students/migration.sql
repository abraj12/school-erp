CREATE TYPE "StudentStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'TRANSFERRED', 'WITHDRAWN', 'GRADUATED', 'DECEASED');
CREATE TYPE "EnrollmentStatus" AS ENUM ('ACTIVE', 'TRANSFERRED_SECTION', 'PROMOTED', 'DETAINED', 'LEFT', 'COMPLETED');
CREATE TYPE "GuardianRelation" AS ENUM ('FATHER', 'MOTHER', 'LEGAL_GUARDIAN', 'OTHER');

CREATE TABLE students (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id uuid NOT NULL UNIQUE REFERENCES persons (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  admission_no text NOT NULL UNIQUE,
  admitted_on date NOT NULL,
  status "StudentStatus" NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE enrollments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  section_id uuid NOT NULL REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  roll_no integer,
  status "EnrollmentStatus" NOT NULL DEFAULT 'ACTIVE',
  joined_on date NOT NULL,
  left_on date,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT enrollments_dates CHECK (left_on IS NULL OR left_on >= joined_on)
);
CREATE UNIQUE INDEX enrollments_one_active_per_year ON enrollments (student_id, academic_year_id) WHERE status = 'ACTIVE';
CREATE INDEX "enrollments_student_id_idx" ON enrollments (student_id);
CREATE INDEX "enrollments_section_id_status_idx" ON enrollments (section_id, status);
CREATE INDEX "enrollments_academic_year_id_idx" ON enrollments (academic_year_id);

CREATE TABLE student_status_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  from_status "StudentStatus" NOT NULL,
  to_status "StudentStatus" NOT NULL,
  effective_on date NOT NULL,
  reason text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "student_status_events_student_id_idx" ON student_status_events (student_id);

CREATE TABLE guardians (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id uuid NOT NULL UNIQUE REFERENCES persons (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  occupation text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE student_guardians (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  guardian_id uuid NOT NULL REFERENCES guardians (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  relation "GuardianRelation" NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  portal_access boolean NOT NULL DEFAULT false,
  pickup_allowed boolean NOT NULL DEFAULT false,
  is_fee_payer boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "student_guardians_student_id_guardian_id_key" ON student_guardians (student_id, guardian_id);
CREATE UNIQUE INDEX student_guardians_one_primary ON student_guardians (student_id) WHERE is_primary;
CREATE INDEX "student_guardians_guardian_id_idx" ON student_guardians (guardian_id);

SELECT add_actor_foreign_keys();
