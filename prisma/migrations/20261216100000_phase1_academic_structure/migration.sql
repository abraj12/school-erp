CREATE TYPE "AcademicYearStatus" AS ENUM ('PLANNED', 'ACTIVE', 'CLOSING', 'CLOSED');
CREATE TYPE "ClassStage" AS ENUM ('PRE_PRIMARY', 'PRIMARY', 'MIDDLE', 'SECONDARY', 'SENIOR');

CREATE TABLE academic_years (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL UNIQUE,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status "AcademicYearStatus" NOT NULL DEFAULT 'PLANNED',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT academic_years_dates CHECK (ends_on > starts_on)
);
CREATE UNIQUE INDEX academic_years_one_active ON academic_years (status) WHERE status = 'ACTIVE';

CREATE TABLE classes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL UNIQUE,
  level integer NOT NULL,
  stage "ClassStage" NOT NULL,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE sections (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  class_id uuid NOT NULL REFERENCES classes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "sections_academic_year_id_class_id_name_key" ON sections (academic_year_id, class_id, name);
CREATE INDEX "sections_class_id_idx" ON sections (class_id);

SELECT add_actor_foreign_keys();
