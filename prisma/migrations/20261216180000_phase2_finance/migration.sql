CREATE TYPE "AccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');
CREATE TYPE "FeeHeadKind" AS ENUM ('TUITION', 'ADMISSION', 'EXAM', 'TRANSPORT', 'HOSTEL', 'MESS', 'LIBRARY_FINE', 'OTHER');
CREATE TYPE "FeeStructureStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'RETIRED');
CREATE TYPE "SchemeKind" AS ENUM ('SCHOLARSHIP', 'CONCESSION', 'SIBLING', 'STAFF_WARD', 'RTE');
CREATE TYPE "SchemeCalc" AS ENUM ('FLAT', 'PERCENT');
CREATE TYPE "AwardStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED', 'REVOKED');
CREATE TYPE "InvoiceRunStatus" AS ENUM ('PREVIEW', 'APPROVED', 'RUNNING', 'DONE', 'FAILED');
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED');
CREATE TYPE "InvoiceLineKind" AS ENUM ('CHARGE', 'CONCESSION', 'LATE_FEE', 'ADJUSTMENT');
CREATE TYPE "LateFeeKind" AS ENUM ('FLAT', 'PERCENT');
CREATE TYPE "PaymentMethod" AS ENUM ('ONLINE', 'CASH', 'CHEQUE', 'DD', 'BANK_TRANSFER', 'UPI_COUNTER', 'POS');
CREATE TYPE "PaymentStatus" AS ENUM ('INITIATED', 'PENDING', 'CAPTURED', 'FAILED', 'EXPIRED', 'BOUNCED', 'REVERSED');
CREATE TYPE "AdvanceReason" AS ENUM ('OVERPAYMENT', 'APPLIED', 'REFUNDED', 'UNWOUND');
CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE "CashClosingStatus" AS ENUM ('OPEN', 'SUBMITTED', 'VERIFIED');
CREATE TYPE "ExpenseStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PAID', 'CANCELLED');
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE "ApprovalVerdict" AS ENUM ('APPROVE', 'REJECT');

CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  type "AccountType" NOT NULL,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  entry_no text NOT NULL UNIQUE,
  date date NOT NULL,
  financial_year text NOT NULL,
  memo text NOT NULL,
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  reverses_id uuid REFERENCES journal_entries (id) ON DELETE RESTRICT ON UPDATE CASCADE UNIQUE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "journal_entries_source_type_source_id_idx" ON journal_entries (source_type, source_id);
CREATE INDEX "journal_entries_date_idx" ON journal_entries (date);

CREATE TABLE journal_lines (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  journal_entry_id uuid NOT NULL REFERENCES journal_entries (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ledger_account_id uuid NOT NULL REFERENCES ledger_accounts (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  debit bigint NOT NULL DEFAULT 0,
  credit bigint NOT NULL DEFAULT 0,
  -- C-31
  CONSTRAINT journal_lines_one_side CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);
CREATE INDEX "journal_lines_journal_entry_id_idx" ON journal_lines (journal_entry_id);
CREATE INDEX "journal_lines_ledger_account_id_idx" ON journal_lines (ledger_account_id);

CREATE TABLE period_locks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  through_date date NOT NULL,
  reason text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

-- C-30: at commit, every entry that received lines balances and has at least two of them.
CREATE FUNCTION assert_journal_entry_balances() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d numeric; c numeric; n int; target uuid;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    target := NEW.id;
  ELSE
    target := NEW.journal_entry_id;
  END IF;
  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*) INTO d, c, n
    FROM journal_lines WHERE journal_entry_id = target;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'journal entry % does not balance (debits %, credits %, lines %)', target, d, c, n
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_lines_balance AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_journal_entry_balances();
CREATE CONSTRAINT TRIGGER journal_entries_balance AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_journal_entry_balances();

-- C-34
CREATE FUNCTION assert_period_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  locked date;
BEGIN
  SELECT max(through_date) INTO locked FROM period_locks;
  IF locked IS NOT NULL AND NEW.date <= locked THEN
    RAISE EXCEPTION 'the books are locked through %', locked USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entries_period_open BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION assert_period_open();

-- C-32
REVOKE UPDATE, DELETE, TRUNCATE ON journal_entries, journal_lines FROM erp_app;

CREATE TABLE fee_heads (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  kind "FeeHeadKind" NOT NULL,
  ledger_account_id uuid NOT NULL REFERENCES ledger_accounts (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "fee_heads_ledger_account_id_idx" ON fee_heads (ledger_account_id);

CREATE TABLE fee_structures (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  class_id uuid REFERENCES classes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status "FeeStructureStatus" NOT NULL DEFAULT 'DRAFT',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "fee_structures_academic_year_id_status_idx" ON fee_structures (academic_year_id, status);
CREATE INDEX "fee_structures_class_id_idx" ON fee_structures (class_id);

CREATE TABLE fee_structure_items (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  fee_structure_id uuid NOT NULL REFERENCES fee_structures (id) ON DELETE CASCADE ON UPDATE CASCADE,
  fee_head_id uuid NOT NULL REFERENCES fee_heads (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount bigint NOT NULL CHECK (amount > 0),
  months integer[] NOT NULL,
  due_day integer NOT NULL CHECK (due_day BETWEEN 1 AND 28),
  prorate boolean NOT NULL DEFAULT false,
  once boolean NOT NULL DEFAULT false
);
CREATE INDEX "fee_structure_items_fee_structure_id_idx" ON fee_structure_items (fee_structure_id);
CREATE INDEX "fee_structure_items_fee_head_id_idx" ON fee_structure_items (fee_head_id);

CREATE TABLE late_fee_rules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  fee_head_id uuid NOT NULL REFERENCES fee_heads (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  grace_days integer NOT NULL CHECK (grace_days >= 0),
  kind "LateFeeKind" NOT NULL,
  value bigint NOT NULL CHECK (value > 0),
  cap bigint CHECK (cap > 0),
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "late_fee_rules_fee_head_id_idx" ON late_fee_rules (fee_head_id);

CREATE TABLE scholarship_schemes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL UNIQUE,
  kind "SchemeKind" NOT NULL,
  calc "SchemeCalc" NOT NULL,
  value bigint NOT NULL CHECK (value > 0),
  fee_head_ids uuid[] NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE scholarship_awards (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  scheme_id uuid NOT NULL REFERENCES scholarship_schemes (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status "AwardStatus" NOT NULL DEFAULT 'PROPOSED',
  approved_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "scholarship_awards_student_id_academic_year_id_idx" ON scholarship_awards (student_id, academic_year_id);
CREATE INDEX "scholarship_awards_scheme_id_idx" ON scholarship_awards (scheme_id);
CREATE INDEX "scholarship_awards_academic_year_id_idx" ON scholarship_awards (academic_year_id);
CREATE UNIQUE INDEX scholarship_awards_one_open ON scholarship_awards (scheme_id, student_id, academic_year_id)
  WHERE status IN ('PROPOSED', 'APPROVED');

CREATE TABLE invoice_runs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  period_key text NOT NULL,
  filter jsonb NOT NULL DEFAULT '{}',
  status "InvoiceRunStatus" NOT NULL DEFAULT 'PREVIEW',
  stats jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "invoice_runs_academic_year_id_idx" ON invoice_runs (academic_year_id);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  invoice_no text NOT NULL UNIQUE,
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  academic_year_id uuid NOT NULL REFERENCES academic_years (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  period_key text NOT NULL,
  issue_date date NOT NULL,
  due_date date NOT NULL,
  total bigint NOT NULL CHECK (total >= 0),
  paid bigint NOT NULL DEFAULT 0,
  status "InvoiceStatus" NOT NULL DEFAULT 'ISSUED',
  generation_run_id uuid REFERENCES invoice_runs (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  -- C-37
  CONSTRAINT invoices_paid_within_total CHECK (paid >= 0 AND paid <= total)
);
CREATE INDEX "invoices_student_id_status_idx" ON invoices (student_id, status);
CREATE INDEX "invoices_status_due_date_idx" ON invoices (status, due_date);
CREATE INDEX "invoices_academic_year_id_idx" ON invoices (academic_year_id);
CREATE INDEX "invoices_generation_run_id_idx" ON invoices (generation_run_id);

CREATE TABLE invoice_lines (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  invoice_id uuid NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  fee_head_id uuid NOT NULL REFERENCES fee_heads (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind "InvoiceLineKind" NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  description text NOT NULL,
  source_key text NOT NULL,
  voided boolean NOT NULL DEFAULT false
);
CREATE INDEX "invoice_lines_invoice_id_idx" ON invoice_lines (invoice_id);
CREATE INDEX "invoice_lines_fee_head_id_idx" ON invoice_lines (fee_head_id);
-- C-35
CREATE UNIQUE INDEX invoice_lines_not_billed_twice ON invoice_lines (source_key) WHERE NOT voided;

CREATE TABLE settlements (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  provider "IntegrationProvider" NOT NULL,
  provider_settlement_id text NOT NULL UNIQUE,
  amount bigint NOT NULL,
  fees bigint NOT NULL,
  tax bigint NOT NULL,
  settled_on date NOT NULL,
  utr text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  receipt_no text UNIQUE,
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  payer_guardian_id uuid REFERENCES guardians (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  intended_invoice_ids uuid[] NOT NULL DEFAULT '{}',
  method "PaymentMethod" NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  status "PaymentStatus" NOT NULL,
  provider_order_id text UNIQUE,
  provider_payment_id text UNIQUE,
  instrument_ref text,
  received_on date,
  collected_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  issue text,
  settlement_id uuid REFERENCES settlements (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "payments_student_id_idx" ON payments (student_id);
CREATE INDEX "payments_status_idx" ON payments (status);
CREATE INDEX "payments_received_on_idx" ON payments (received_on);
CREATE INDEX "payments_payer_guardian_id_idx" ON payments (payer_guardian_id);
CREATE INDEX "payments_settlement_id_idx" ON payments (settlement_id);

CREATE TABLE payment_allocations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  payment_id uuid NOT NULL REFERENCES payments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  invoice_id uuid NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount bigint NOT NULL CHECK (amount > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "payment_allocations_payment_id_idx" ON payment_allocations (payment_id);
CREATE INDEX "payment_allocations_invoice_id_idx" ON payment_allocations (invoice_id);

-- C-36
CREATE FUNCTION assert_allocations_within_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allocated numeric; received bigint;
BEGIN
  SELECT coalesce(sum(amount), 0) INTO allocated FROM payment_allocations WHERE payment_id = NEW.payment_id;
  SELECT amount INTO received FROM payments WHERE id = NEW.payment_id;
  IF allocated > received THEN
    RAISE EXCEPTION 'allocations (%) exceed payment % (%)', allocated, NEW.payment_id, received USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_allocations_within_payment AFTER INSERT OR UPDATE ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_allocations_within_payment();

CREATE TABLE advance_balances_movements (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  student_id uuid NOT NULL REFERENCES students (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  payment_id uuid REFERENCES payments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  invoice_id uuid REFERENCES invoices (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount bigint NOT NULL CHECK (amount <> 0),
  reason "AdvanceReason" NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "advance_balances_movements_student_id_idx" ON advance_balances_movements (student_id);
CREATE INDEX "advance_balances_movements_payment_id_idx" ON advance_balances_movements (payment_id);
CREATE INDEX "advance_balances_movements_invoice_id_idx" ON advance_balances_movements (invoice_id);

CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  payment_id uuid NOT NULL REFERENCES payments (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount bigint NOT NULL CHECK (amount > 0),
  reason text NOT NULL,
  status "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
  reference text,
  approved_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "refunds_payment_id_idx" ON refunds (payment_id);

CREATE TABLE cash_closings (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  cashier_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  date date NOT NULL,
  expected bigint NOT NULL,
  counted bigint NOT NULL CHECK (counted >= 0),
  status "CashClosingStatus" NOT NULL DEFAULT 'SUBMITTED',
  note text,
  verified_by uuid REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "cash_closings_cashier_id_date_key" ON cash_closings (cashier_id, date);

CREATE TABLE expense_categories (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL UNIQUE,
  ledger_account_id uuid NOT NULL REFERENCES ledger_accounts (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "expense_categories_ledger_account_id_idx" ON expense_categories (ledger_account_id);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  expense_no text NOT NULL UNIQUE,
  category_id uuid NOT NULL REFERENCES expense_categories (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  payee text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  incurred_on date NOT NULL,
  description text NOT NULL,
  status "ExpenseStatus" NOT NULL DEFAULT 'DRAFT',
  payment_ref text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "expenses_category_id_status_idx" ON expenses (category_id, status);
CREATE INDEX "expenses_created_by_idx" ON expenses (created_by);

CREATE TABLE budgets (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  financial_year text NOT NULL,
  category_id uuid NOT NULL REFERENCES expense_categories (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount bigint NOT NULL CHECK (amount > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE UNIQUE INDEX "budgets_financial_year_category_id_key" ON budgets (financial_year, category_id);
CREATE INDEX "budgets_category_id_idx" ON budgets (category_id);

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  process_key text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  requested_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  summary text NOT NULL,
  amount bigint,
  payload jsonb NOT NULL DEFAULT '{}',
  approver_roles text[] NOT NULL,
  status "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);
CREATE INDEX "approval_requests_status_idx" ON approval_requests (status);
CREATE INDEX "approval_requests_entity_type_entity_id_idx" ON approval_requests (entity_type, entity_id);
-- One open request per thing per process.
CREATE UNIQUE INDEX approval_requests_one_pending ON approval_requests (process_key, entity_id) WHERE status = 'PENDING';

CREATE TABLE approval_decisions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  approval_request_id uuid NOT NULL REFERENCES approval_requests (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  decided_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  decision "ApprovalVerdict" NOT NULL,
  comment text,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "approval_decisions_approval_request_id_idx" ON approval_decisions (approval_request_id);

CREATE TABLE approval_delegations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  from_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  to_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  valid_from date NOT NULL,
  valid_until date NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  CONSTRAINT approval_delegations_range CHECK (valid_until >= valid_from AND from_user_id <> to_user_id)
);
CREATE INDEX "approval_delegations_to_user_id_idx" ON approval_delegations (to_user_id);
CREATE INDEX "approval_delegations_from_user_id_idx" ON approval_delegations (from_user_id);

CREATE TABLE reminder_rules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  key text NOT NULL UNIQUE,
  offset_days integer NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid
);

CREATE TABLE reminder_dispatches (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  rule_id uuid NOT NULL REFERENCES reminder_rules (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  occurrence_key text NOT NULL,
  dispatched_at timestamptz(3) NOT NULL DEFAULT now()
);
-- C-18
CREATE UNIQUE INDEX "reminder_dispatches_rule_id_target_id_occurrence_key_key" ON reminder_dispatches (rule_id, target_id, occurrence_key);

SELECT add_actor_foreign_keys();
