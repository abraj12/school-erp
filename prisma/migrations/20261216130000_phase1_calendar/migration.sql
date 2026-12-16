CREATE TYPE "CalendarEventKind" AS ENUM ('EVENT', 'HOLIDAY', 'WORKING_DAY', 'EXAM', 'MEETING', 'OTHER');
CREATE TYPE "CalendarEventStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CANCELLED');
CREATE TYPE "LeaveTreatment" AS ENUM ('ABSENT', 'PRESENT', 'EXCLUDED');

ALTER TABLE session_configs ADD COLUMN leave_treatment "LeaveTreatment" NOT NULL DEFAULT 'EXCLUDED';
ALTER TABLE attendance_registers ADD COLUMN voided_at timestamptz(3);

CREATE TABLE calendar_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  title text NOT NULL,
  kind "CalendarEventKind" NOT NULL,
  starts_at timestamptz(3) NOT NULL,
  ends_at timestamptz(3) NOT NULL,
  all_day boolean NOT NULL DEFAULT true,
  audience jsonb NOT NULL DEFAULT '{}',
  affects_attendance boolean NOT NULL DEFAULT false,
  publish_on_website boolean NOT NULL DEFAULT false,
  status "CalendarEventStatus" NOT NULL DEFAULT 'DRAFT',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT calendar_events_range CHECK (ends_at >= starts_at)
);
CREATE INDEX "calendar_events_academic_year_id_kind_status_idx" ON calendar_events (academic_year_id, kind, status);

CREATE TABLE terms (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT terms_range CHECK (ends_on >= starts_on)
);
CREATE INDEX "terms_academic_year_id_idx" ON terms (academic_year_id);

SELECT add_actor_foreign_keys();
