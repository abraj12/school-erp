# 11. Database Relationships and Constraints

Companion to [09](09-database-schema.md). Rules that must hold even if application code has a bug are enforced here, in PostgreSQL. Prisma does not express partial indexes, exclusion constraints or deferred triggers, so those are added in hand-written SQL inside the Prisma migration files and covered by integration tests.

Required extensions: `citext`, `btree_gist`, `pg_trgm`, `pgcrypto`.

## 1. Referential actions

| Relationship kind | On delete | Reason |
|---|---|---|
| Parent aggregate → owned child lines (invoice → invoice_lines while `DRAFT`, menu → items) | `CASCADE` | Children have no meaning alone |
| Anything → `persons`, `students`, `employees`, `users` | `RESTRICT` | History must survive; people are deactivated or anonymised, not deleted |
| Anything → `academic_years`, `classes`, `sections`, `subjects`, `rooms`, `fee_heads` | `RESTRICT` | Master data is archived, not deleted |
| Optional pointer to `files` | `SET NULL` only via the retention job | Business row survives file expiry |
| Anything → `journal_entries`, `payments`, `audit_events` | `RESTRICT` | Immutable records |

## 2. Uniqueness and "only one" rules

| ID | Invariant | Mechanism |
|---|---|---|
| C-01 | One school profile | `CHECK (id = '00000000-0000-7000-8000-000000000001')` on `school_profile` |
| C-02 | At most one active academic year | `UNIQUE (status) WHERE status = 'ACTIVE'` on `academic_years` |
| C-03 | One active enrolment per student per year | `UNIQUE (student_id, academic_year_id) WHERE status = 'ACTIVE'` on `enrollments` |
| C-04 | Roll numbers unique in a section | `UNIQUE (section_id, roll_no) WHERE status = 'ACTIVE' AND roll_no IS NOT NULL` |
| C-05 | One primary guardian per student | `UNIQUE (student_id) WHERE is_primary` on `student_guardians` |
| C-06 | One register per section, date, session, period | `UNIQUE NULLS NOT DISTINCT (section_id, date, session, period_id)` |
| C-07 | One attendance row per student per register | `UNIQUE (register_id, enrollment_id)` |
| C-08 | One published timetable per section at a time | Exclusion: `EXCLUDE USING gist (section_id WITH =, daterange(effective_from, effective_to, '[]') WITH &&) WHERE (status = 'PUBLISHED')` |
| C-09 | A teacher cannot be in two sections in the same slot | Validated at publish time inside a transaction holding an advisory lock on the academic year (spans multiple timetables, so not a single-table constraint); integration-tested |
| C-10 | One class per slot per timetable | `UNIQUE (timetable_id, weekday, period_id)` except elective splits, keyed additionally by `subject_id` |
| C-11 | One open loan per book copy | `UNIQUE (copy_id) WHERE returned_at IS NULL` |
| C-12 | One open assignment per asset | `UNIQUE (asset_id) WHERE returned_on IS NULL` |
| C-13 | One non-cancelled payroll run per month | `UNIQUE (month) WHERE status <> 'CANCELLED'` |
| C-14 | One trip per template per date | `UNIQUE (trip_template_id, date)` |
| C-15 | A provider payment is recorded once | `UNIQUE (provider_payment_id)` on `payments` |
| C-16 | A webhook is processed once | `UNIQUE (provider, external_id)` on `webhook_events` |
| C-17 | An offline operation is applied once | `UNIQUE (client_uuid)` on every table that accepts offline writes |
| C-18 | A reminder fires once per occurrence | `UNIQUE (rule_id, target_type, target_id, occurrence_key)` |

## 3. No-overlap rules (exclusion constraints)

| ID | Invariant | Mechanism |
|---|---|---|
| C-20 | A bed has one occupant at a time | `EXCLUDE USING gist (bed_id WITH =, during WITH &&)` on `bed_allocations` |
| C-21 | A resident has one bed at a time | `EXCLUDE USING gist (hostel_admission_id WITH =, during WITH &&)` |
| C-22 | A student has one transport allocation at a time | `EXCLUDE USING gist (student_id WITH =, during WITH &&)` |
| C-23 | A lab is booked once per time range | `EXCLUDE USING gist (lab_id WITH =, during WITH &&) WHERE (status = 'BOOKED')` |
| C-24 | A room has one approved booking per time range | `EXCLUDE USING gist (room_id WITH =, during WITH &&) WHERE (status = 'APPROVED')` |
| C-25 | An employee has one duty at a time | `EXCLUDE USING gist (employee_id WITH =, during WITH &&)` |
| C-26 | A teacher's PTM slots do not overlap | `EXCLUDE USING gist (employee_id WITH =, during WITH &&)` |
| C-27 | Terms do not overlap inside a year | `EXCLUDE USING gist (academic_year_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&)` |
| C-28 | Salary structures do not overlap per employee | `EXCLUDE USING gist (employee_id WITH =, daterange(effective_from, effective_to, '[]') WITH &&)` |

## 4. Financial integrity

| ID | Invariant | Mechanism |
|---|---|---|
| C-30 | Every journal entry balances | Deferred constraint trigger on `journal_lines`: at commit, `sum(debit) = sum(credit)` per entry and at least two lines |
| C-31 | A journal line is a debit or a credit | `CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))` |
| C-32 | Ledger rows are immutable | Application role has no `UPDATE`/`DELETE` grant on `journal_entries`, `journal_lines` |
| C-33 | An entry is reversed at most once | `UNIQUE (reverses_id)` |
| C-34 | No posting into a locked period | Trigger compares `journal_entries.date` with `max(period_locks.through_date)` |
| C-35 | A student is not billed twice for the same thing | `invoice_lines.source_key` = `student_id:fee_head_id:period_key:kind` (concession lines append `:award_id`, so two awards on one head can coexist), with a unique index over lines of non-cancelled invoices (a `voided` flag is set on lines when their invoice is cancelled) |
| C-36 | Allocations never exceed the payment | Deferred trigger: `sum(payment_allocations.amount) <= payments.amount` |
| C-37 | Allocations never exceed the invoice | Invoice row is locked `FOR UPDATE` while allocating; deferred trigger checks `sum <= invoices.total` |
| C-38 | Refunds never exceed the captured amount | Payment row locked `FOR UPDATE`; check `sum(refunds not REJECTED/FAILED) <= payments.amount` |
| C-39 | Receipt numbers are gapless per series | Number is taken from `number_sequences` with `SELECT ... FOR UPDATE` in the same transaction that marks the payment `CAPTURED`, or for a cheque or DD in the transaction that records it as `PENDING` (its receipt prints "subject to realisation"; a bounce keeps the number) |
| C-40 | Canteen wallet never goes negative | Student row advisory lock + check of `sum(amount) >= 0` before insert |

## 5. Value checks

| ID | Rule |
|---|---|
| C-50 | `ends_on > starts_on` on years, terms, cycles; `valid_until >= valid_from` wherever both exist |
| C-51 | All `₹` columns are `>= 0` except columns explicitly marked signed |
| C-52 | `marks >= 0`; upper bound against `exam_papers.max_marks` checked by trigger |
| C-53 | `pass_marks <= max_marks` |
| C-54 | `capacity > 0` on sections, rooms, vehicles |
| C-55 | `lat BETWEEN -90 AND 90`, `lng BETWEEN -180 AND 180` |
| C-56 | `checked_out_at >= checked_in_at` on visits; `in_at >= out_at` on gate passes |

## 6. Indexing

Every foreign key is indexed. In addition:

| Query | Index |
|---|---|
| Student search by name | `GIN (lower(first_name \|\| ' ' \|\| coalesce(last_name,'')) gin_trgm_ops)` on `persons` |
| Guardian lookup by phone | `btree (primary_phone)` on `persons` |
| Class list | `btree (section_id, status)` on `enrollments` |
| Attendance for a student over a range | `btree (enrollment_id, register_id)` |
| Open dues | `btree (student_id, due_date) WHERE status IN ('ISSUED','PARTIALLY_PAID')` on `invoices` |
| Defaulter report | `btree (due_date) WHERE status IN ('ISSUED','PARTIALLY_PAID')` |
| Unread notifications | `btree (recipient_person_id, created_at DESC) WHERE read_at IS NULL` |
| Outbox relay | `btree (created_at) WHERE published_at IS NULL` |
| Audit by entity | `btree (entity_type, entity_id, occurred_at DESC)` |
| Latest bus position | `btree (vehicle_id, recorded_at DESC)` |

## 7. Partitioning

| Table | Partition key | Retention action |
|---|---|---|
| `audit_events` | month of `occurred_at` | Detach and archive to S3 Glacier after the retention period |
| `login_events` | month | Drop after 12 months |
| `vehicle_positions` | day of `recorded_at` | Drop after 90 days |
| `attendance_records` | Not partitioned at launch (~600k rows/year at design load). Partition by academic year only if measurements call for it | n/a |

A scheduled worker job creates partitions ahead of time and alerts if the next partition is missing.

## 8. Database roles

| DB role | Used by | Privileges |
|---|---|---|
| `erp_migrator` | CI/CD migration step only | DDL |
| `erp_app` | `api`, `worker` | DML, without `UPDATE`/`DELETE` on ledger tables and `audit_events` |
| `erp_readonly` | Report debugging, approved analysts | `SELECT` on reporting views that exclude RESTRICTED columns |
| `erp_backup` | Logical dump job | `pg_read_all_data` |

No human uses `erp_app` credentials.

## 9. Concurrency rules

- Default isolation: `READ COMMITTED` with explicit row locks where this document says so.
- Lock order when several are needed: `students` → `invoices` (by id ascending) → `payments` → `number_sequences`. This order prevents deadlocks between counter collection and webhook processing.
- Updates from forms use optimistic concurrency: the client sends `updated_at`; a mismatch returns `409 CONFLICT`.

## 10. Migration discipline

- Forward-only migrations, reviewed as SQL.
- Expand → migrate data → contract, across separate releases, for any change to a populated column.
- Indexes on large tables are created `CONCURRENTLY`.
- Each migration is tested in CI against an empty database and against the previous release's schema with seed data.
