CREATE TYPE "EnquirySource" AS ENUM ('WEBSITE', 'WALK_IN', 'PHONE', 'REFERRAL', 'EVENT');
CREATE TYPE "EnquiryStatus" AS ENUM ('NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'APPLIED', 'CLOSED_LOST');
CREATE TYPE "ApplicationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'TEST_SCHEDULED', 'WAITLISTED', 'OFFERED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'REGISTERED', 'EXPIRED');
CREATE TYPE "AssessmentKind" AS ENUM ('TEST', 'INTERVIEW');
CREATE TYPE "ConsentMethod" AS ENUM ('PAPER_FORM', 'ONLINE_OTP');

CREATE TABLE enquiries (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  source "EnquirySource" NOT NULL,
  child_name text NOT NULL,
  class_id uuid NOT NULL REFERENCES classes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  contact_name text NOT NULL,
  contact_phone text NOT NULL,
  contact_email citext,
  status "EnquiryStatus" NOT NULL DEFAULT 'NEW',
  assigned_to uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  lost_reason text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "enquiries_status_idx" ON enquiries (status);
CREATE INDEX "enquiries_class_id_idx" ON enquiries (class_id);
CREATE INDEX "enquiries_academic_year_id_idx" ON enquiries (academic_year_id);
-- One open enquiry per family, child and year.
CREATE UNIQUE INDEX enquiries_one_open ON enquiries (contact_phone, lower(btrim(child_name)), academic_year_id)
  WHERE status IN ('NEW', 'CONTACTED', 'VISIT_SCHEDULED');

CREATE TABLE enquiry_followups (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  enquiry_id uuid NOT NULL REFERENCES enquiries (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  due_on date NOT NULL,
  done_at timestamptz(3),
  note text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "enquiry_followups_enquiry_id_idx" ON enquiry_followups (enquiry_id);

CREATE TABLE admission_cycles (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  opens_on date NOT NULL,
  closes_on date NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT admission_cycles_range CHECK (closes_on >= opens_on)
);
CREATE INDEX "admission_cycles_academic_year_id_idx" ON admission_cycles (academic_year_id);

CREATE TABLE admission_seats (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  admission_cycle_id uuid NOT NULL REFERENCES admission_cycles (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  class_id uuid NOT NULL REFERENCES classes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  seats integer NOT NULL CHECK (seats >= 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "admission_seats_admission_cycle_id_class_id_key" ON admission_seats (admission_cycle_id, class_id);
CREATE INDEX "admission_seats_class_id_idx" ON admission_seats (class_id);

CREATE TABLE applications (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  application_no text NOT NULL UNIQUE,
  admission_cycle_id uuid NOT NULL REFERENCES admission_cycles (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  enquiry_id uuid REFERENCES enquiries (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  class_id uuid NOT NULL REFERENCES classes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  applicant jsonb NOT NULL,
  guardians jsonb NOT NULL,
  status "ApplicationStatus" NOT NULL DEFAULT 'DRAFT',
  offer_expires_on date,
  student_id uuid REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  decision_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  decision_reason text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "applications_admission_cycle_id_class_id_status_idx" ON applications (admission_cycle_id, class_id, status);
CREATE INDEX "applications_enquiry_id_idx" ON applications (enquiry_id);
CREATE INDEX "applications_student_id_idx" ON applications (student_id);
CREATE INDEX "applications_class_id_idx" ON applications (class_id);

CREATE TABLE application_documents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  application_id uuid NOT NULL REFERENCES applications (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  document_type_id uuid NOT NULL REFERENCES document_types (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  file_id uuid REFERENCES files (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  verification "VerificationStatus" NOT NULL DEFAULT 'PENDING',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "application_documents_application_id_document_type_id_key" ON application_documents (application_id, document_type_id);
CREATE INDEX "application_documents_document_type_id_idx" ON application_documents (document_type_id);
CREATE INDEX "application_documents_file_id_idx" ON application_documents (file_id);

CREATE TABLE application_assessments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  application_id uuid NOT NULL REFERENCES applications (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind "AssessmentKind" NOT NULL,
  scheduled_at timestamptz(3) NOT NULL,
  score numeric(6,2),
  remarks text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "application_assessments_application_id_idx" ON application_assessments (application_id);

CREATE TABLE consents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id uuid NOT NULL REFERENCES persons (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  given_by_guardian_id uuid REFERENCES guardians (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  purpose text NOT NULL,
  notice_version text NOT NULL,
  method "ConsentMethod" NOT NULL,
  granted_at timestamptz(3) NOT NULL,
  withdrawn_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "consents_person_id_idx" ON consents (person_id);
CREATE INDEX "consents_given_by_guardian_id_idx" ON consents (given_by_guardian_id);

SELECT add_actor_foreign_keys();
