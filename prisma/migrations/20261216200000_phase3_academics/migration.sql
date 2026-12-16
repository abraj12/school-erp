CREATE TYPE "TimetableStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'PUBLISHED', 'SUPERSEDED');
CREATE TYPE "SubstitutionStatus" AS ENUM ('OPEN', 'ASSIGNED', 'ACCEPTED', 'DECLINED', 'COMPLETED', 'CANCELLED');
CREATE TYPE "ExamKind" AS ENUM ('UNIT', 'MIDTERM', 'FINAL', 'PRACTICAL', 'INTERNAL');
CREATE TYPE "ExamStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'IN_PROGRESS', 'MARKS_ENTRY', 'MODERATION', 'APPROVED', 'PUBLISHED', 'REVOKED');
CREATE TYPE "MarkStatus" AS ENUM ('PRESENT', 'ABSENT', 'EXEMPT', 'MALPRACTICE');
CREATE TYPE "ReportCardKind" AS ENUM ('TERM', 'ANNUAL');
CREATE TYPE "ReportCardStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'PUBLISHED', 'REVOKED');
CREATE TYPE "HomeworkStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CLOSED', 'CANCELLED');
CREATE TYPE "SubmissionStatus" AS ENUM ('SUBMITTED', 'RETURNED', 'EVALUATED');
CREATE TYPE "MaterialKind" AS ENUM ('LINK', 'VIDEO');
CREATE TYPE "PromotionStatus" AS ENUM ('DRAFT', 'REVIEW', 'APPROVED', 'EXECUTED', 'FAILED');
CREATE TYPE "PromotionOutcome" AS ENUM ('PROMOTE', 'DETAIN', 'GRADUATE', 'LEAVE', 'HOLD');
CREATE TYPE "CertificateKind" AS ENUM ('TRANSFER', 'BONAFIDE', 'CHARACTER', 'STUDY', 'PARTICIPATION');
CREATE TYPE "CertificateStatus" AS ENUM ('REQUESTED', 'APPROVED', 'ISSUED', 'REJECTED', 'REVOKED');

CREATE TABLE class_subjects (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  class_id uuid NOT NULL REFERENCES classes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  subject_id uuid NOT NULL REFERENCES subjects (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "class_subjects_academic_year_id_class_id_subject_id_key" ON class_subjects (academic_year_id, class_id, subject_id);
CREATE INDEX "class_subjects_class_id_idx" ON class_subjects (class_id);
CREATE INDEX "class_subjects_subject_id_idx" ON class_subjects (subject_id);

CREATE TABLE period_templates (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  days integer[] NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "period_templates_academic_year_id_name_key" ON period_templates (academic_year_id, name);

CREATE TABLE periods (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  period_template_id uuid NOT NULL REFERENCES period_templates (id) ON DELETE CASCADE ON UPDATE CASCADE,
  sequence integer NOT NULL,
  starts_at text NOT NULL CHECK (starts_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends_at text NOT NULL CHECK (ends_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  is_break boolean NOT NULL DEFAULT false,
  CONSTRAINT periods_range CHECK (ends_at > starts_at)
);
CREATE UNIQUE INDEX "periods_period_template_id_sequence_key" ON periods (period_template_id, sequence);

CREATE TABLE timetables (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  section_id uuid NOT NULL REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  period_template_id uuid NOT NULL REFERENCES period_templates (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  effective_from date NOT NULL,
  effective_to date,
  status "TimetableStatus" NOT NULL DEFAULT 'DRAFT',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "timetables_section_id_status_idx" ON timetables (section_id, status);
CREATE INDEX "timetables_academic_year_id_idx" ON timetables (academic_year_id);
CREATE INDEX "timetables_period_template_id_idx" ON timetables (period_template_id);

CREATE TABLE timetable_slots (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  timetable_id uuid NOT NULL REFERENCES timetables (id) ON DELETE CASCADE ON UPDATE CASCADE,
  weekday integer NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  period_id uuid NOT NULL REFERENCES periods (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  subject_id uuid NOT NULL REFERENCES subjects (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  room_id uuid REFERENCES rooms (id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "timetable_slots_timetable_id_weekday_period_id_key" ON timetable_slots (timetable_id, weekday, period_id);
CREATE INDEX "timetable_slots_employee_id_idx" ON timetable_slots (employee_id);
CREATE INDEX "timetable_slots_period_id_idx" ON timetable_slots (period_id);
CREATE INDEX "timetable_slots_subject_id_idx" ON timetable_slots (subject_id);
CREATE INDEX "timetable_slots_room_id_idx" ON timetable_slots (room_id);

CREATE TABLE substitutions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  date date NOT NULL,
  timetable_slot_id uuid NOT NULL REFERENCES timetable_slots (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  absent_employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  substitute_employee_id uuid REFERENCES employees (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status "SubstitutionStatus" NOT NULL DEFAULT 'OPEN',
  reason text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "substitutions_date_idx" ON substitutions (date);
CREATE INDEX "substitutions_timetable_slot_id_idx" ON substitutions (timetable_slot_id);
CREATE INDEX "substitutions_absent_employee_id_idx" ON substitutions (absent_employee_id);
CREATE INDEX "substitutions_substitute_employee_id_idx" ON substitutions (substitute_employee_id);
CREATE UNIQUE INDEX substitutions_one_live ON substitutions (date, timetable_slot_id) WHERE status <> 'CANCELLED';

CREATE TABLE grading_schemes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL UNIQUE,
  bands jsonb NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
ALTER TABLE session_configs ADD COLUMN grading_scheme_id uuid REFERENCES grading_schemes (id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE exams (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  term_id uuid NOT NULL REFERENCES terms (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  kind "ExamKind" NOT NULL,
  weight_pct integer NOT NULL CHECK (weight_pct BETWEEN 1 AND 100),
  status "ExamStatus" NOT NULL DEFAULT 'DRAFT',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "exams_academic_year_id_idx" ON exams (academic_year_id);
CREATE INDEX "exams_term_id_idx" ON exams (term_id);

CREATE TABLE exam_papers (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  exam_id uuid NOT NULL REFERENCES exams (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  class_subject_id uuid NOT NULL REFERENCES class_subjects (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  date date NOT NULL,
  starts_at text NOT NULL CHECK (starts_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  duration_min integer NOT NULL CHECK (duration_min > 0),
  max_marks integer NOT NULL CHECK (max_marks > 0),
  pass_marks integer NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT exam_papers_pass CHECK (pass_marks >= 0 AND pass_marks <= max_marks)
);
CREATE UNIQUE INDEX "exam_papers_exam_id_class_subject_id_key" ON exam_papers (exam_id, class_subject_id);
CREATE INDEX "exam_papers_class_subject_id_idx" ON exam_papers (class_subject_id);

CREATE TABLE marks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  exam_paper_id uuid NOT NULL REFERENCES exam_papers (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  enrollment_id uuid NOT NULL REFERENCES enrollments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  marks numeric(6,2) CHECK (marks >= 0),
  status "MarkStatus" NOT NULL,
  moderation_note text,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT marks_present_has_marks CHECK ((status = 'PRESENT') = (marks IS NOT NULL))
);
CREATE UNIQUE INDEX "marks_exam_paper_id_enrollment_id_key" ON marks (exam_paper_id, enrollment_id);
CREATE INDEX "marks_enrollment_id_idx" ON marks (enrollment_id);

CREATE TABLE report_cards (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  enrollment_id uuid NOT NULL REFERENCES enrollments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  term_id uuid REFERENCES terms (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind "ReportCardKind" NOT NULL,
  version integer NOT NULL DEFAULT 1,
  snapshot jsonb NOT NULL,
  remarks text,
  status "ReportCardStatus" NOT NULL DEFAULT 'DRAFT',
  published_at timestamptz(3),
  verify_hash text UNIQUE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "report_cards_enrollment_id_idx" ON report_cards (enrollment_id);
CREATE INDEX "report_cards_term_id_idx" ON report_cards (term_id);
CREATE INDEX "report_cards_status_idx" ON report_cards (status);
CREATE UNIQUE INDEX report_cards_one_live ON report_cards (enrollment_id, kind, coalesce(term_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE status <> 'REVOKED';

CREATE TABLE homework (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  section_id uuid NOT NULL REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  subject_id uuid NOT NULL REFERENCES subjects (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  title text NOT NULL,
  instructions text NOT NULL,
  due_at timestamptz(3) NOT NULL,
  max_marks integer CHECK (max_marks > 0),
  allow_late boolean NOT NULL DEFAULT false,
  online boolean NOT NULL DEFAULT false,
  status "HomeworkStatus" NOT NULL DEFAULT 'DRAFT',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "homework_section_id_status_idx" ON homework (section_id, status);
CREATE INDEX "homework_subject_id_idx" ON homework (subject_id);

CREATE TABLE homework_submissions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  homework_id uuid NOT NULL REFERENCES homework (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  enrollment_id uuid NOT NULL REFERENCES enrollments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  attempt integer NOT NULL,
  text text,
  submitted_at timestamptz(3) NOT NULL,
  submitted_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  is_late boolean NOT NULL DEFAULT false,
  status "SubmissionStatus" NOT NULL DEFAULT 'SUBMITTED',
  marks integer CHECK (marks >= 0),
  feedback text,
  evaluated_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  evaluated_at timestamptz(3)
);
CREATE UNIQUE INDEX "homework_submissions_homework_id_enrollment_id_attempt_key" ON homework_submissions (homework_id, enrollment_id, attempt);
CREATE INDEX "homework_submissions_enrollment_id_idx" ON homework_submissions (enrollment_id);

CREATE TABLE study_materials (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  class_id uuid NOT NULL REFERENCES classes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  section_id uuid REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  subject_id uuid NOT NULL REFERENCES subjects (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind "MaterialKind" NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  published boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "study_materials_class_id_published_idx" ON study_materials (class_id, published);
CREATE INDEX "study_materials_section_id_idx" ON study_materials (section_id);
CREATE INDEX "study_materials_subject_id_idx" ON study_materials (subject_id);

CREATE TABLE promotion_runs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  from_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  to_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status "PromotionStatus" NOT NULL DEFAULT 'DRAFT',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT promotion_runs_years CHECK (from_year_id <> to_year_id)
);
CREATE INDEX "promotion_runs_from_year_id_idx" ON promotion_runs (from_year_id);
CREATE INDEX "promotion_runs_to_year_id_idx" ON promotion_runs (to_year_id);

CREATE TABLE promotion_items (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  promotion_run_id uuid NOT NULL REFERENCES promotion_runs (id) ON DELETE CASCADE ON UPDATE CASCADE,
  enrollment_id uuid NOT NULL REFERENCES enrollments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  outcome "PromotionOutcome" NOT NULL,
  target_section_id uuid REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  note text,
  error text,
  done boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX "promotion_items_promotion_run_id_enrollment_id_key" ON promotion_items (promotion_run_id, enrollment_id);
CREATE INDEX "promotion_items_enrollment_id_idx" ON promotion_items (enrollment_id);
CREATE INDEX "promotion_items_target_section_id_idx" ON promotion_items (target_section_id);

CREATE TABLE certificates (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  certificate_no text NOT NULL UNIQUE,
  kind "CertificateKind" NOT NULL,
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  purpose text NOT NULL,
  data_snapshot jsonb NOT NULL,
  status "CertificateStatus" NOT NULL DEFAULT 'REQUESTED',
  verify_hash text UNIQUE,
  issued_on date,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "certificates_student_id_idx" ON certificates (student_id);
CREATE INDEX "certificates_status_idx" ON certificates (status);

ALTER TABLE school_document_versions
  ALTER COLUMN file_id DROP NOT NULL,
  ADD COLUMN body text NOT NULL DEFAULT '',
  ADD COLUMN approved_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN approved_at timestamptz(3);

CREATE TABLE calendar_feed_tokens (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  token_hash text NOT NULL UNIQUE,
  revoked_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "calendar_feed_tokens_user_id_idx" ON calendar_feed_tokens (user_id);

SELECT add_actor_foreign_keys();
