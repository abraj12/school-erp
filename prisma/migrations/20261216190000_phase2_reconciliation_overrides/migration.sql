ALTER TYPE "LateFeeKind" ADD VALUE 'PER_DAY';
CREATE TYPE "FeeOverrideStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'ENDED');
CREATE TYPE "BankLineStatus" AS ENUM ('MATCHED', 'UNMATCHED', 'MISMATCH', 'RESOLVED');

CREATE TABLE fee_overrides (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  fee_head_id uuid NOT NULL REFERENCES fee_heads (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount bigint NOT NULL CHECK (amount >= 0),
  reason text NOT NULL,
  status "FeeOverrideStatus" NOT NULL DEFAULT 'PENDING',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "fee_overrides_academic_year_id_status_idx" ON fee_overrides (academic_year_id, status);
CREATE INDEX "fee_overrides_student_id_idx" ON fee_overrides (student_id);
CREATE INDEX "fee_overrides_fee_head_id_idx" ON fee_overrides (fee_head_id);
CREATE UNIQUE INDEX fee_overrides_one_open ON fee_overrides (student_id, academic_year_id, fee_head_id)
  WHERE status IN ('PENDING', 'APPROVED');

CREATE TABLE bank_statement_lines (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  date date NOT NULL,
  reference text NOT NULL,
  description text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  status "BankLineStatus" NOT NULL DEFAULT 'UNMATCHED',
  settlement_id uuid REFERENCES settlements (id) ON DELETE RESTRICT ON UPDATE CASCADE UNIQUE,
  payment_id uuid REFERENCES payments (id) ON DELETE RESTRICT ON UPDATE CASCADE UNIQUE,
  note text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "bank_statement_lines_date_reference_amount_key" ON bank_statement_lines (date, reference, amount);
CREATE INDEX "bank_statement_lines_status_idx" ON bank_statement_lines (status);

SELECT add_actor_foreign_keys();
