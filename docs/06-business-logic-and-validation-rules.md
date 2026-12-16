# 06. Business Logic and Validation Rules

Cross-cutting rules and exact formulas. Module-local rules are in [02](02-complete-module-functional-specification.md); database-enforced invariants are in [11](11-database-relationships-and-constraints.md). Where a value is marked **setting**, the school can change it and the default is shown.

## 1. Where rules live

| Kind | Enforced in | Example |
|---|---|---|
| Shape and format | Zod schema in `packages/contracts`, run on client and server | Phone is E.164 |
| Authorisation | API guard + scope resolver | Teacher marks only assigned sections |
| State transition | `domain/` state machine | Exam cannot go `DRAFT → PUBLISHED` |
| Calculation | `domain/` pure function with golden tests | Late fee, grade, pro-ration |
| Invariant under concurrency | PostgreSQL constraint or row lock | One occupant per bed |

The client may repeat a rule for fast feedback. The server result is the only one that counts.

## 2. Common field validation

| Field | Rule |
|---|---|
| Person names | 1–100 characters, Unicode letters, marks, spaces, `.` `'` `-`. Last name optional (single-name persons are valid) |
| Mobile number | E.164; default country `+91`; 10 national digits starting 6–9 for Indian numbers |
| Email | RFC 5322 basic form, stored case-insensitive |
| Date of birth | Not in the future; student age at admission within the class's configured range or override with reason |
| Money input | Non-negative, at most 2 decimals in the UI, converted to integer paise at the API boundary |
| IFSC | `^[A-Z]{4}0[A-Z0-9]{6}$` |
| GSTIN | 15-character format with checksum |
| Vehicle registration | Uppercased, spaces removed, unique |
| ISBN | ISBN-10 or ISBN-13 with checksum, optional |
| Free text | Trimmed; length-limited per field; rich text sanitised server-side |
| Files | Extension allow-list **and** content sniffing; size limit per category (setting, default 10 MB; video is link-only) |

## 3. Numbering

| Number | Default pattern | Reset | Gapless |
|---|---|---|---|
| Admission number | `ADM-{YYYY}-{00000}` | Academic year | No |
| Employee code | `EMP-{0000}` | Never | No |
| Application number | `APP-{YYYY}-{00000}` | Academic year | No |
| Invoice number | `INV/{FY}/{000000}` | Financial year | Yes |
| Receipt number | `RCP/{FY}/{000000}` | Financial year | Yes |
| Journal entry | `JV/{FY}/{000000}` | Financial year | Yes |
| Purchase order | `PO/{FY}/{00000}` | Financial year | No |
| Certificate | `{KIND}/{YYYY}/{00000}` | Academic year | Yes |
| Ticket | `TKT-{000000}` | Never | No |

`FY` is the financial year, e.g. `2027-28`. Patterns are settings (M092). Gapless numbers are allocated inside the transaction that creates the document.

## 4. Dates, time and working days

- All "today" logic uses the school timezone (default `Asia/Kolkata`).
- A date `d` is a **working day** for a class if: `d` is inside the academic year, its weekday is not in `weekly_off` (unless a compensatory working-day event exists), and no published `HOLIDAY` event covering that class's audience includes `d`.
- This function exists once (M072) and is used by attendance, payroll, trip generation, leave counting and library fines.

## 5. Attendance calculation

```text
working     = working days in [max(term_start, joined_on), min(today, term_end, left_on)]
credited    = PRESENT + LATE + 0.5 * HALF_DAY  (+ ON_LEAVE + EXCUSED, if setting "leave counts as present" is on)
denominator = working  (- ON_LEAVE - EXCUSED, if setting "exclude leave from denominator" is on)
percentage  = round(100 * credited / denominator, 1);  null if denominator = 0
```

The two settings are mutually exclusive; both default off.

| Rule | Default (setting) |
|---|---|
| Absence alert hold window | 15 minutes |
| Register reminder time | 10:00 |
| Register lock time | 16:00 |
| Accept late offline sync up to | 24 hours after lock, flagged |
| Minimum attendance for eligibility warning | 75% |

## 6. Fees

### 6.1 Invoice line amount

```text
base      = override_amount ?? structure_item.amount
prorated  = base                                  if due_rule.proration = NONE
          = round(base * active_days / period_days) if due_rule.proration = DAILY
percent_concessions = sum(round(prorated * award.value / 100) for PERCENT awards on this head)
flat_concessions    = sum(award.value for FLAT awards on this head)
net       = max(0, prorated - percent_concessions - flat_concessions)
```

Rounding is half-up to the paisa. Concessions appear as separate negative-effect lines (`kind = CONCESSION`), never folded into the charge.

### 6.2 Late fee

```text
days_late = max(0, as_of - due_date - grace_days)
FLAT      -> value                       if days_late > 0
PER_DAY   -> value * days_late
PERCENT   -> round(outstanding * value / 100)  if days_late > 0
late_fee  = min(result, cap ?? result)
```

Late fees are added by a scheduled job as lines on a new invoice referencing the overdue one; an issued invoice is never edited. One late-fee line per overdue invoice per rule period.

### 6.3 Payment allocation

1. If the payer selected invoices: allocate to those, oldest due date first.
2. Otherwise: all open invoices of the student, oldest due date first.
3. Within an invoice the allocation is to the invoice total; head-wise reports apportion by line share.
4. Any remainder becomes advance balance.
5. New invoices consume advance balance automatically at issue (setting, default on).

### 6.4 Ledger postings

| Event | Debit | Credit |
|---|---|---|
| Invoice issued | Fees Receivable | Income (per fee head) |
| Concession line | Concessions Allowed | Fees Receivable |
| Cash payment captured | Cash | Fees Receivable |
| Online payment captured | Gateway Clearing | Fees Receivable |
| Gateway settlement | Bank; Gateway Charges | Gateway Clearing |
| Overpayment | Cash/Bank/Clearing | Student Advances |
| Advance applied | Student Advances | Fees Receivable |
| Refund of advance | Student Advances | Bank/Clearing |
| Caution deposit received | Cash/Bank/Clearing | Deposits Held |
| Canteen wallet top-up | Cash/Bank/Clearing | Wallet Liability |
| Canteen sale from wallet | Wallet Liability | Canteen Income |
| Expense approved | Expense category account | Accounts Payable |
| Expense paid | Accounts Payable | Cash/Bank |
| Payroll posted | Salary Expense; Employer Contributions Expense | Salary Payable; Statutory Payables |
| Payroll paid | Salary Payable | Bank |
| Invoice cancelled / payment reversed / bounce | Exact mirror of the original entry | Exact mirror of the original entry |

## 7. Results

```text
paper_pct(s, p)   = 100 * marks / max_marks
subject_pct(s, j) = sum(paper_pct * exam.weight_pct) / sum(exam.weight_pct over non-EXEMPT exams)
grade             = band b where b.min_pct <= round(subject_pct, 0) <= b.max_pct
subject_pass      = every contributing final paper has marks >= pass_marks
overall_pct       = mean of subject_pct over scholastic subjects counted for the class
```

- `ABSENT` counts as 0 in aggregation and prints as `AB`. `EXEMPT` is excluded and weights re-normalise. `MALPRACTICE` withholds the subject until a Principal decision is recorded.
- Rank (if enabled) uses competition ranking on `overall_pct` to one decimal: 1, 2, 2, 4.
- Board-specific rules (best-of-five, grace marks, internal/external split) are **not** assumed; they are added as named computation strategies once OD-01 is answered.

## 8. Leave and payroll

```text
leave_days   = working days in [from, to] unless leave_type.counts_non_working = true; half day = 0.5
lop_days     = ABSENT days without approved leave + approved unpaid leave days + 0.5 * unexplained HALF_DAY
day_basis    = calendar days in month (setting: CALENDAR | FIXED_30 | WORKING)
earning_i    = round(component_i * (payable_days / day_basis))  for components marked proratable
net          = sum(earnings) - sum(deductions)
```

Statutory deduction formulas are component configuration and must be validated by the school's accountant before the first live run.

## 9. State machines (summary)

| Entity | States | Terminal |
|---|---|---|
| Academic year | PLANNED → ACTIVE → CLOSING → CLOSED | CLOSED |
| Application | DRAFT → SUBMITTED → UNDER_REVIEW → (TEST_SCHEDULED) → OFFERED / WAITLISTED → ACCEPTED → REGISTERED | REGISTERED, REJECTED, WITHDRAWN, EXPIRED |
| Attendance register | OPEN → SUBMITTED → LOCKED | LOCKED |
| Exam | DRAFT → SCHEDULED → IN_PROGRESS → MARKS_ENTRY → MODERATION → APPROVED → PUBLISHED (→ REVOKED → MODERATION) | PUBLISHED |
| Invoice | DRAFT → ISSUED → PARTIALLY_PAID → PAID; ISSUED → CANCELLED; PAID → PARTIALLY_PAID and PARTIALLY_PAID → ISSUED only when allocations are reversed | CANCELLED |
| Payment | INITIATED → PENDING → CAPTURED / FAILED / EXPIRED; INITIATED → CAPTURED for cash, UPI and POS at the counter; CAPTURED → REVERSED; PENDING/CAPTURED → BOUNCED | FAILED, EXPIRED, BOUNCED, REVERSED |
| Refund | REQUESTED → APPROVED → PROCESSING → COMPLETED / FAILED | COMPLETED, REJECTED |
| Payroll run | DRAFT → PREPARED → VERIFIED → APPROVED → POSTED → PAID | PAID, CANCELLED |
| Gate pass | REQUESTED → APPROVED → ACTIVE → USED_OUT → RETURNED; → OVERDUE | RETURNED, REJECTED, CANCELLED, EXPIRED |
| Work order | OPEN → ASSIGNED → IN_PROGRESS ⇄ WAITING → DONE → VERIFIED | VERIFIED, CANCELLED |
| Ticket | OPEN → IN_PROGRESS ⇄ WAITING_ON_REPORTER → RESOLVED → CLOSED; RESOLVED → REOPENED | CLOSED |
| Hostel admission | APPLIED → (WAITLISTED) → APPROVED → ACTIVE → CHECKED_OUT | CHECKED_OUT, REJECTED, CANCELLED |
| Trip | SCHEDULED → LIVE → COMPLETED | COMPLETED, CANCELLED |

A transition not listed is rejected with `409 INVALID_STATE_TRANSITION`.

## 10. Exit clearance

A student or employee exit is blocked by any of the following unless a Principal override with reason is recorded:

| Check | Student | Employee |
|---|---|---|
| Open library loans | Yes | Yes |
| Assigned assets | Yes | Yes |
| Outstanding invoices | Yes | n/a |
| Active hostel admission | Yes | n/a |
| Active transport allocation | Ends automatically | n/a |
| Canteen wallet balance | Refund task created | n/a |
| Active teaching assignments / class-teacher duty | n/a | Yes, until handed over |
| Active warden or trip assignments | n/a | Yes |

## 11. Notification policy

- Categories: `SAFETY`, `ATTENDANCE`, `FEES`, `ACADEMIC`, `TRANSPORT`, `HOSTEL`, `MESSAGES`, `GENERAL`, `ACCOUNT`.
- Quiet hours default 21:00–07:00. `SAFETY` and `ACCOUNT` ignore quiet hours; everything else is held.
- `SAFETY` cannot be switched off by the recipient. Other categories can be switched off per channel except in-app.
- No message body on any external channel contains health details, marks, salary amounts or full ID numbers.

## 12. Idempotency and concurrency

- `POST` endpoints that create money, stock, numbered documents or external messages require `Idempotency-Key`.
- Offline operations are keyed by `client_uuid`.
- Scheduled jobs are keyed by their business period (`invoice_run.period_key`, `reminder_dispatches.occurrence_key`, `trips(template, date)`), so running a job twice is safe.
- Form updates use optimistic concurrency on `updated_at`.
