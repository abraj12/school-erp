# 32. Mandatory Workflows

Step-by-step specifications for the 18 workflows the school cannot operate without. Each has: actors, preconditions, a diagram, the normal flow, alternative flows, failure scenarios, validations and permission checks.

Permission names follow [04](04-user-roles-and-permission-matrix.md). "Audited" means an `audit_events` row in the same transaction.

## Contents

1. [WF-01 Admission enquiry to student registration](#wf-01-admission-enquiry-to-student-registration)
2. [WF-02 Student registration to class allocation](#wf-02-student-registration-to-class-allocation)
3. [WF-03 Academic year creation and student promotion](#wf-03-academic-year-creation-and-student-promotion)
4. [WF-04 Daily attendance and parent notifications](#wf-04-daily-attendance-and-parent-notifications)
5. [WF-05 Fee generation, payment, refunds and reconciliation](#wf-05-fee-generation-payment-refunds-and-reconciliation)
6. [WF-06 Examination creation to final report card](#wf-06-examination-creation-to-final-report-card)
7. [WF-07 Timetable creation and teacher substitution](#wf-07-timetable-creation-and-teacher-substitution)
8. [WF-08 Homework creation to submission and evaluation](#wf-08-homework-creation-to-submission-and-evaluation)
9. [WF-09 Teacher recruitment to payroll processing](#wf-09-teacher-recruitment-to-payroll-processing)
10. [WF-10 Hostel admission to room and bed allocation](#wf-10-hostel-admission-to-room-and-bed-allocation)
11. [WF-11 Hostel attendance, leave approval and gate passes](#wf-11-hostel-attendance-leave-approval-and-gate-passes)
12. [WF-12 Hostel mess, complaints and maintenance](#wf-12-hostel-mess-complaints-and-maintenance)
13. [WF-13 Transport routes, vehicle and student allocation](#wf-13-transport-routes-vehicle-and-student-allocation)
14. [WF-14 Library book issue and return](#wf-14-library-book-issue-and-return)
15. [WF-15 Inventory purchasing and asset allocation](#wf-15-inventory-purchasing-and-asset-allocation)
16. [WF-16 Parent and teacher communication](#wf-16-parent-and-teacher-communication)
17. [WF-17 School configuration and academic setup](#wf-17-school-configuration-and-academic-setup)
18. [WF-18 Backup, restoration and data recovery](#wf-18-backup-restoration-and-data-recovery)

---

## WF-01 Admission enquiry to student registration

**Actors.** Guardian, Receptionist, Admission Officer, Principal, Accountant.
**Preconditions.** An admission cycle is open for the target year with seats defined for the class.

```mermaid
stateDiagram-v2
  [*] --> NEW: enquiry captured
  NEW --> CONTACTED: officer calls
  CONTACTED --> VISIT_SCHEDULED
  CONTACTED --> CLOSED_LOST
  VISIT_SCHEDULED --> APPLIED
  CONTACTED --> APPLIED
  state APPLIED {
    [*] --> SUBMITTED
    SUBMITTED --> UNDER_REVIEW
    UNDER_REVIEW --> TEST_SCHEDULED
    UNDER_REVIEW --> OFFERED
    TEST_SCHEDULED --> OFFERED
    TEST_SCHEDULED --> WAITLISTED
    WAITLISTED --> OFFERED: seat frees
    UNDER_REVIEW --> REJECTED
    TEST_SCHEDULED --> REJECTED
    OFFERED --> ACCEPTED: guardian accepts
    OFFERED --> EXPIRED: deadline passes
    ACCEPTED --> REGISTERED: documents verified, consent held
    ACCEPTED --> WITHDRAWN
  }
```

**Normal flow**
1. Guardian submits the website enquiry form, or the Receptionist records a walk-in. System creates `enquiries` with status `NEW` and sends an acknowledgement.
2. Admission Officer takes or is assigned the enquiry, contacts the guardian and records a follow-up.
3. Officer converts the enquiry; an application in `DRAFT` is created with contact and class pre-filled.
4. Guardian completes the form through the tracking link, uploads documents and submits. If the cycle has an application fee, payment runs through WF-05 steps for online payment, linked by `application_id`.
5. Officer verifies each document (`VERIFIED` or `REJECTED` with reason) and moves the application to `UNDER_REVIEW`.
6. Officer schedules the test or interview and records the result.
7. Officer proposes an offer. Principal or VP approves. System locks the `admission_seats` row, confirms a seat is free and sets `OFFERED` with `offer_expires_on`.
8. Guardian accepts and pays the admission fee. Status `ACCEPTED`.
9. Officer presses **Register student**. In one transaction the system: matches or creates guardian persons by verified phone; creates the child's person and `students` row; takes the next `admission_no`; creates `student_guardians`; records consent; creates fee assignments from the approved structure; sets the application to `REGISTERED`; writes audit and outbox rows.
10. After commit: guardian receives the admission confirmation and portal invitation. The student appears in the unallocated list for WF-02.

**Alternative flows**
- **A1 Waitlist.** At step 7 no seat is free → `WAITLISTED` with position. When an offer expires or is withdrawn, the officer is prompted with the next applicant.
- **A2 Direct walk-in admission.** Steps 1–3 are skipped; officer creates the application directly. All later steps are unchanged.
- **A3 Sibling.** At step 9 the guardian phone matches an existing guardian → officer confirms the match and the new student is linked to the existing person.
- **A4 Returning student.** A former student re-applies → officer links the existing person; a new enrolment will be created and the original `admission_no` is retained.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Two officers offer the last seat at once | Row lock on `admission_seats`; the second receives `409 SEATS_EXHAUSTED` |
| Payment succeeded but browser closed | Razorpay webhook completes the payment; application advances without guardian action |
| Registration fails midway | Whole transaction rolls back, including the admission number; officer sees the failing validation |
| Uploaded document is infected | File is deleted, document row stays `PENDING` without a file, guardian is asked to re-upload |
| Guardian never responds to offer | Scheduled job sets `EXPIRED` and releases the seat |

**Validations**
- Child date of birth within the class's configured age range, or an override reason.
- All `document_types.required` documents present and `VERIFIED` before step 9.
- At least one guardian with a verified mobile number.
- Verifiable guardian consent recorded before step 9.

**Permission checks**
| Step | Permission |
|---|---|
| 1 (public) | None; rate-limited, bot-protected |
| 2–3 | `enquiries.update` / `applications.create` |
| 5–6 | `applications.review` |
| 7 | `applications.offer` + approval by `applications.approve`; seat override needs `applications.seats.override` |
| 9 | `students.register` |

---

## WF-02 Student registration to class allocation

**Actors.** Admission Officer, Vice Principal, Class Teacher.
**Preconditions.** Student exists with status `ACTIVE` and no active enrolment in the target year. Sections exist for the year.

```mermaid
flowchart TD
  A[Registered student without enrolment] --> B[VP opens allocation workbench]
  B --> C{Seats free in a suitable section?}
  C -- No --> D{Open a new section?}
  D -- Yes --> E[Create section with capacity and class teacher]
  E --> C
  D -- No --> F[Capacity override with reason<br/>Principal approval]
  F --> G
  C -- Yes --> G[Select section]
  G --> H[Transaction: create ACTIVE enrolment,<br/>assign roll number, apply compulsory subjects]
  H --> I{Electives required?}
  I -- Yes --> J[Open elective selection for guardian]
  I -- No --> K[Notify guardian and class teacher]
  J --> K
  K --> L[Student appears on attendance,<br/>marks and homework rosters]
```

**Normal flow**
1. VP opens the unallocated list for the year and class.
2. System shows each section's enrolled count against capacity. VP selects students and a section, or asks for a balanced proposal and edits it.
3. VP confirms. For each student, in one transaction: lock the section row, check capacity, create `enrollments` as `ACTIVE` with `joined_on`, assign the next roll number, create `student_subjects` for compulsory subjects.
4. If the class has elective groups, guardians receive a selection request with a deadline.
5. After commit: guardian is told the class and section; class teacher is told a student has joined.
6. Fee assignments that depend on class or stream are recalculated as a preview for the Accountant; nothing is billed until the next invoice run.

**Alternative flows**
- **A1 Mid-year admission.** `joined_on` is today; attendance percentage counts working days from that date only; fees pro-rate by the structure's due rule.
- **A2 Section change later.** Current enrolment → `TRANSFERRED_SECTION` with `left_on`; a new `ACTIVE` enrolment is created in the target section. History stays with the old row.
- **A3 Roll renumbering.** After allocations settle, VP runs alphabetical renumbering for a section; allowed until the first exam of the year is scheduled.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Section fills while VP is selecting | Capacity check under lock fails for the excess students; the rest are allocated and the excess are listed |
| Student already has an active enrolment (double click, two users) | Unique index C-03 rejects the second insert; API returns the existing enrolment |
| Elective deadline passes without a choice | Student appears on the unassigned-electives report; VP assigns manually |

**Validations**
- Section belongs to the target academic year and matches the student's class and stream.
- Academic year is `PLANNED` or `ACTIVE`.
- Roll number unique in the section (C-04).

**Permission checks**
- `enrollments.create` for steps 1–3; `sections.capacity.override` for over-capacity; `enrollments.section_change` for A2.

---

## WF-03 Academic year creation and student promotion

**Actors.** School Administrator, Vice Principal, Exam Coordinator, Principal.
**Preconditions.** For promotion: the source year's final results are published.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> PLANNED: create or clone
  PLANNED --> ACTIVE: config complete, Principal approves
  ACTIVE --> CLOSING: year-end begins
  CLOSING --> ACTIVE: closing cancelled
  CLOSING --> CLOSED: checklist clear, promotion executed
  CLOSED --> [*]
```

```mermaid
stateDiagram-v2
  direction LR
  state "Promotion run" as R {
    [*] --> DRAFT: outcomes proposed from results
    DRAFT --> REVIEW: VP adjusts and submits
    REVIEW --> DRAFT: Principal sends back
    REVIEW --> APPROVED: Principal approves
    APPROVED --> EXECUTED: background job
    APPROVED --> FAILED: job error
    FAILED --> APPROVED: retry
  }
```

**Normal flow**
1. Admin creates the next year as `PLANNED`, cloning sections, class-subjects, period templates and fee structures (fee structures are cloned as `DRAFT`).
2. Admin/VP completes session configuration: terms, weekly offs, grading scheme, attendance mode.
3. VP creates a promotion run from the current year to the new year. System proposes per enrolment: `PROMOTE` if the pass rule is met, `DETAIN` if not, `GRADUATE` for the final class, `HOLD` where results are missing.
4. VP reviews every `DETAIN` and `HOLD`, assigns target sections and submits.
5. Principal approves the run.
6. Worker executes in batches: closes each source enrolment with its outcome, creates the new-year enrolment as `ACTIVE` in the target section, creates alumni candidates for `GRADUATE`, records status events for `LEAVE`. Each student is one idempotent unit.
7. Admin opens the close checklist for the current year (unlocked registers, unpublished results, open exams, items on `HOLD`) and clears it.
8. Principal closes the current year and activates the new one in a single action: old `ACTIVE → CLOSED`, new `PLANNED → ACTIVE`.
9. After commit: guardians are notified of the outcome and new section.

**Alternative flows**
- **A1 Compartment / re-exam.** Student stays on `HOLD`; after the re-exam result, a second, smaller promotion run covers them.
- **A2 Student leaving.** Outcome `LEAVE` triggers the exit clearance in M001 and, on completion, a transfer certificate request.
- **A3 Activate before promotion completes.** Permitted only with Principal override; unpromoted students show in the unallocated list.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Worker crashes during step 6 | Run resumes; students already processed are skipped by the unique index on active enrolment per year |
| Target section over capacity | That item fails with a reason; the run finishes as `FAILED` listing only the failed items; VP fixes and retries |
| Two years set active concurrently | Unique partial index C-02 rejects the second |
| Wrong outcome discovered after execution | Audited correction on that student's enrolments with Principal approval; no bulk undo |

**Validations**
- Year dates do not overlap another year.
- Session configuration is complete before activation.
- Every active enrolment in the source year has an item in the run.

**Permission checks**
- `academic_years.create` (Admin), `promotion_runs.prepare` (VP), `promotion_runs.approve` and `academic_years.activate` (Principal).

---

## WF-04 Daily attendance and parent notifications

**Actors.** Class Teacher or subject teacher, Vice Principal, Guardian, System.
**Preconditions.** Working day for the section; session configuration sets the attendance mode.

```mermaid
sequenceDiagram
  participant T as Teacher app
  participant L as Local outbox
  participant A as API
  participant D as PostgreSQL
  participant W as Worker
  participant P as Guardian

  T->>L: mark exceptions, submit (client_uuid per record)
  L->>A: PUT records + submit (retries until acknowledged)
  A->>A: check scope, working day, register state
  A->>D: upsert records, register = SUBMITTED, outbox event
  A-->>L: 200
  D-->>W: outbox: register.submitted
  W->>W: wait for hold window (default 15 min)
  W->>D: re-read statuses that are still ABSENT or LATE
  W->>D: insert notifications (dedupe_key = student:date:type)
  W->>P: push, then SMS if no app device
  Note over A,D: Register locks at the configured cut-off
```

**Normal flow**
1. At the start of the day a register exists (or is created on first access) for each section, date and session, in `OPEN`.
2. Teacher opens the register on phone or web. All students default to `PRESENT`; students with an approved leave request are pre-set to `ON_LEAVE`.
3. Teacher taps the exceptions and presses **Submit attendance**.
4. Server validates scope and working day, upserts records, sets the register to `SUBMITTED` and writes the outbox event in one transaction.
5. After the hold window, the worker re-reads the register and sends one alert per student still `ABSENT` or `LATE`.
6. At the cut-off time (default 16:00) a job sets the register to `LOCKED`.
7. Registers not submitted by the reminder time (default 10:00) appear on the office board and remind the class teacher.

**Alternative flows**
- **A1 Offline.** Steps 2–3 happen against the cached roster; the outbox sends when connectivity returns. If it arrives after lock but the device timestamp is before lock and within 24 hours, it is accepted as a late sync and flagged.
- **A2 Correction before lock.** Teacher edits and resubmits. If an absence alert already went out and the status becomes `PRESENT`, a correction notice is sent.
- **A3 Correction after lock.** VP (or a user with `attendance.correct`) changes the record with a reason; audited.
- **A4 Device-assisted.** Biometric or RFID punches appear as suggestions beside names; the teacher still submits.
- **A5 Emergency closure.** A holiday declared after submission voids the registers and suppresses pending alerts.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Request times out after the server committed | Replay with the same `client_uuid`s is a no-op |
| Two teachers submit the same register | Second submission receives `409` with the first submitter's name and time, and can open it as a correction |
| Push provider down | In-app notification exists; delivery job retries; critical category falls back to SMS |
| Student transferred out yesterday but still in cached roster | Record for that enrolment is rejected individually; the rest of the register is accepted and the teacher is told |

**Validations**
- Date is not in the future and is a working day.
- Every active enrolment in the section on that date has a status at submission.
- Status is one of the enum values; `remark` ≤ 500 characters.

**Permission checks**
- `attendance.mark` with scope `assigned` or `class`; `attendance.correct` for post-lock edits; guardians receive data only for `linked` students.

---

## WF-05 Fee generation, payment, refunds and reconciliation

**Actors.** Accountant, Principal, Guardian, Razorpay, System.
**Preconditions.** Approved fee structures; students have fee assignments; ledger accounts mapped.

```mermaid
sequenceDiagram
  participant G as Guardian
  participant A as API
  participant D as PostgreSQL
  participant R as Razorpay
  participant W as Worker

  G->>A: Pay selected invoices
  A->>D: compute payable from open balances, insert payment INITIATED
  A->>R: create order (amount from server)
  A->>D: store provider_order_id, status PENDING
  A-->>G: order id for checkout
  G->>R: completes checkout
  par Browser return
    G->>A: order_id, payment_id, signature
    A->>A: verify signature with key secret
  and Webhook
    R->>A: payment.captured + X-Razorpay-Signature
    A->>A: verify HMAC on raw body, dedupe event
  end
  A->>D: lock invoices and payment
  alt payment already CAPTURED
    A-->>G: existing receipt
  else first valid confirmation
    A->>D: CAPTURED, receipt_no, allocations, journal entry, outbox
  end
  D-->>W: outbox: payment.captured
  W->>W: render receipt PDF
  W->>G: receipt notification
```

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: parent or accountant
  REQUESTED --> APPROVED: Principal, not the requester
  REQUESTED --> REJECTED
  APPROVED --> PROCESSING: sent to Razorpay or paid offline
  PROCESSING --> COMPLETED: refund.processed webhook or bank proof
  PROCESSING --> FAILED: provider failure
  FAILED --> PROCESSING: retry
```

**Normal flow: generation**
1. Accountant creates an invoice run for a period and filter. System computes a `PREVIEW`: invoice count, totals by fee head, concessions applied, students skipped and why.
2. Accountant reviews and approves. Worker creates invoices in batches; each invoice and its journal entry (Dr Fees Receivable / Cr Income) commit together. `source_key` prevents duplicates.
3. Guardians are notified; reminder rules (M087) take over for due and overdue reminders.

**Normal flow: online payment**

4. Guardian selects invoices for one or more children and pays. Server computes the amount.
5. Checkout completes. Either the browser confirmation or the webhook, whichever arrives first with a valid signature, performs the capture transaction; the other becomes a no-op.
6. Capture transaction: lock in the order given in [11 §9](11-database-relationships-and-constraints.md#9-concurrency-rules), set `CAPTURED`, take `receipt_no`, allocate oldest-due-first within the selected invoices, post Dr Gateway Clearing / Cr Fees Receivable, write audit and outbox.
7. Worker renders and delivers the receipt.

**Normal flow: counter payment**

8. Accountant searches the student, enters method and amount and presses **Record payment** with an idempotency key. The same capture transaction runs with Dr Cash or Bank.
9. At day end the cashier submits a closing: counted cash against expected. A second user verifies it.

**Normal flow: reconciliation**

10. Accountant imports or fetches the Razorpay settlement report and the bank statement.
11. System matches settlement lines to captured payments by provider ids, and settlements to bank credits by UTR and amount. Matched settlements post Dr Bank + Dr Gateway Charges / Cr Gateway Clearing.
12. Unmatched and mismatched items form a work queue; each is resolved with a note.

**Normal flow: refund**

13. Refund is requested with a reason. Principal approves; the approver cannot be the requester.
14. System calls Razorpay (online) or the Accountant records bank proof (offline). On completion it posts the reversing entry, reopens or credits the affected invoice as chosen, and notifies the guardian.

**Alternative flows**
- **A1 Partial payment.** Allowed if enabled, above the configured minimum. Invoice becomes `PARTIALLY_PAID`.
- **A2 Overpayment or race.** Any amount beyond open balances is recorded as advance balance and applied to future invoices.
- **A3 Cheque.** Recorded as `PENDING`; receipt is marked "subject to realisation". On clearance → `CAPTURED`; on bounce → `BOUNCED` with reversal and, if configured, a bounce charge invoice.
- **A4 Wrong counter entry.** Payment is `REVERSED` with Principal approval; a new correct payment is recorded.
- **A5 Invoice cancelled after payment.** Allocations move to advance balance first, then the invoice is cancelled.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Invalid webhook signature | `400`, event stored with `signature_valid = false`, alert after threshold; no state change |
| Webhook never arrives | A job polls Razorpay for payments `PENDING` longer than 15 minutes and completes or expires them |
| Capture for an amount different from the order | Payment held in `PENDING`, reconciliation item `MISMATCH`, Accountant alerted; no receipt |
| Receipt PDF render fails | Payment stands; render job retries; receipt data is viewable on screen |
| Refund call times out | Status stays `PROCESSING`; job queries the provider by idempotency reference before any retry, so money is not refunded twice |
| Invoice run crashes halfway | Re-running the same run creates only the missing invoices |

**Validations**
- Amounts are integer paise and positive.
- Refund total ≤ captured amount (C-38).
- Posting date is after the latest period lock.
- Counter method-specific fields present (cheque number, bank, date).

**Permission checks**
| Action | Permission |
|---|---|
| Preview and approve run | `invoices.generate` |
| Pay online | `payments.online.create`, scope `linked` or `own` |
| Counter collection | `payments.counter.create` |
| Approve refund / reversal | `refunds.approve`, `payments.reverse.approve`; maker ≠ checker |
| Reconcile | `reconciliation.manage` |
| Verify cash closing | `cash_closings.verify`; verifier ≠ cashier |

---

## WF-06 Examination creation to final report card

**Actors.** Exam Coordinator, Teachers, Class Teacher, Principal, Guardian.
**Preconditions.** Terms, grading scheme and class-subject mappings exist.

```mermaid
stateDiagram-v2
  [*] --> DRAFT: coordinator defines exam
  DRAFT --> SCHEDULED: papers dated, no clashes
  SCHEDULED --> IN_PROGRESS: first paper date
  IN_PROGRESS --> MARKS_ENTRY: last paper held
  MARKS_ENTRY --> MODERATION: all papers complete
  MODERATION --> MARKS_ENTRY: paper sent back
  MODERATION --> APPROVED: Principal approves
  APPROVED --> PUBLISHED: report cards published
  PUBLISHED --> REVOKED: error found
  REVOKED --> MODERATION: correct and re-approve
```

**Normal flow**
1. Coordinator creates the exam for a term with kind and weight.
2. Coordinator adds papers per class-subject with date, time, maximum and pass marks. System checks clashes. Moving to `SCHEDULED` publishes the date sheet.
3. Coordinator generates seating and admit cards and assigns invigilators (creates duty-roster rows).
4. After the last paper the exam enters `MARKS_ENTRY`; each teacher sees a grid for their assigned sections.
5. Teachers enter marks or set `ABSENT` / `EXEMPT` and submit each paper. The completion tracker shows progress; reminders fire before the deadline.
6. When every candidate in every paper has a row, the coordinator moves the exam to `MODERATION`, reviews outliers and either sends papers back or adjusts with a note.
7. Coordinator runs result computation. System builds draft `report_cards` with weighted totals, grades and attendance summary.
8. Class teachers add remarks and co-scholastic grades.
9. Principal reviews and approves. Each card's `snapshot` freezes.
10. Principal presses **Publish results**. Worker renders PDFs with QR codes; as each section completes, its cards become visible and guardians are notified.
11. For the annual card, the same flow runs with `kind = ANNUAL` over all weighted exams of the year and feeds WF-03.

**Alternative flows**
- **A1 Digital assessment as internal marks.** Teacher maps a closed assessment to an internal paper; scores are copied into the grid as editable drafts.
- **A2 Malpractice.** Candidate is marked `MALPRACTICE`; computation withholds that subject's result until the Principal records a decision.
- **A3 Post-publication correction.** Principal revokes the card with a reason → correction → new `version` → republish. Guardians are told the result was revised.
- **A4 Offline marks entry.** Teacher drafts marks offline; submission of a paper requires connectivity.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Two users edit the same marks row | Optimistic concurrency; the second receives `409` and sees the current value |
| PDF rendering fails for some students | Those jobs retry; the publish console lists them; other students are unaffected |
| Grade bands changed after approval | No effect on approved snapshots |
| Student transferred in mid-term without earlier marks | Missing exams are set `EXEMPT` and weights re-normalise per the configured rule, shown on the card |

**Validations**
- `0 ≤ marks ≤ max_marks`; `pass_marks ≤ max_marks`.
- Weights of contributing exams total 100%.
- No missing candidate rows before `MODERATION`.

**Permission checks**
- `exams.manage` (Coordinator), `marks.enter` scope `assigned`, `marks.moderate`, `report_cards.remarks` scope `class`, `report_cards.approve` and `report_cards.publish` (Principal). Guardians read only `PUBLISHED` cards of `linked` students.

---

## WF-07 Timetable creation and teacher substitution

**Actors.** Vice Principal, Principal, Teachers.
**Preconditions.** Sections, class-subjects with periods per week, teaching assignments and a period template exist.

```mermaid
flowchart TD
  A[VP creates draft timetable for section] --> B[Place slots manually or use auto-fill proposal]
  B --> C{Validate}
  C -- Teacher, room or section clash --> B
  C -- Periods per week unmet --> B
  C -- Clean --> D[Principal approves]
  D --> E[Publish with effective date<br/>previous version SUPERSEDED]
  E --> F[Daily operation]
  F --> G{Teacher absent?<br/>approved leave or absent mark}
  G -- No --> F
  G -- Yes --> H[Create OPEN substitutions for affected periods]
  H --> I[Rank candidates: free, same subject, lowest load]
  I --> J[VP assigns]
  J --> K{Substitute responds}
  K -- Accept --> L[ACCEPTED: section scope granted for that date]
  K -- Decline --> I
  L --> M[COMPLETED after the period]
```

**Normal flow: creation**
1. VP picks the year, section and period template and starts a `DRAFT`.
2. VP places subject-teacher-room into slots, optionally starting from an auto-fill proposal.
3. **Validate** checks teacher and room clashes against all published and in-batch timetables, and periods-per-week coverage.
4. Principal approves. VP publishes with an effective date; publication takes an advisory lock on the year, re-runs validation and supersedes the previous version from that date.
5. Teachers, students and guardians see the new timetable from the effective date.

**Normal flow: substitution**

6. A leave approval or an absent staff-attendance mark for a teacher raises `substitutions` in `OPEN` for that teacher's slots on the affected dates.
7. VP opens the board, sees ranked suggestions per period and assigns.
8. Substitute is notified and accepts or declines.
9. On acceptance, the substitute can mark attendance for that section on that date. After the period the row becomes `COMPLETED`.

**Alternative flows**
- **A1 Merge classes.** VP assigns one substitute to supervise two sections in the same room; recorded as two substitutions with an explicit merge note.
- **A2 Self-study.** VP closes a substitution without a substitute, naming the supervising staff member in the reason.
- **A3 Leave cancelled.** `OPEN` rows are cancelled; assigned substitutes are notified of cancellation.
- **A4 Mid-term rebuild.** A new draft is cloned from the published version and published with a future effective date.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Two VPs publish conflicting timetables simultaneously | Advisory lock serialises them; the second fails validation with the clashing slots |
| Substitute assigned to two periods at once | Assignment validation rejects it |
| No response from substitute by 10 minutes before the period | VP is alerted; period shows as uncovered on the dashboard |
| Teacher exits mid-year | Publishing is unaffected, but the handover report flags all their slots as needing reassignment |

**Validations**
- Slot teacher holds a valid teaching assignment for that section and subject.
- Effective date is not in the past.
- Substitute is not on leave, not already teaching in that period, and is an active employee.

**Permission checks**
- `timetables.manage` (VP), `timetables.approve` (Principal), `substitutions.assign` (VP), `substitutions.respond` scope `own`.

---

## WF-08 Homework creation to submission and evaluation

**Actors.** Teacher, Student, Guardian, System.
**Preconditions.** Teacher holds a valid assignment for the section and subject.

```mermaid
sequenceDiagram
  participant T as Teacher
  participant A as API
  participant S as Student
  participant W as Worker
  participant F as File scanner

  T->>A: create homework (DRAFT) + attachments
  F-->>A: attachments CLEAN
  T->>A: publish
  A->>W: outbox: homework.published
  W->>S: notify student and guardian
  S->>A: request upload intent, upload files
  F-->>A: submission files CLEAN
  S->>A: submit
  A->>A: stamp server time, set is_late
  A-->>S: submitted
  T->>A: evaluate (marks, feedback) or return
  alt Returned
    W->>S: notify with reason
    S->>A: submit attempt 2
    T->>A: evaluate
  end
  W->>S: notify evaluated
```

**Normal flow**
1. Teacher creates homework with instructions, due date and attachments and saves a draft.
2. Teacher presses **Publish**. Students and guardians of the section are notified.
3. Student opens the task, writes text and/or attaches files and presses **Submit homework**. The server records the time and the late flag.
4. Teacher opens the submission inbox, evaluates each with marks and feedback.
5. Student and guardian see the result immediately.
6. At the due date plus any late window, the teacher closes the homework; the completion matrix shows non-submitters.

**Alternative flows**
- **A1 Return for rework.** Teacher returns with a comment; the student submits a new attempt; earlier attempts remain visible.
- **A2 Notebook homework.** No online submission; teacher ticks completion per student, which creates evaluated rows.
- **A3 Cancelled.** Teacher cancels published homework with a reason; students are notified; existing submissions are kept.
- **A4 Guardian-assisted.** For junior classes without student logins, the guardian submits on the child's behalf; the submitting user is recorded.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Upload interrupted | Submission is not created; the draft text is kept locally; student retries |
| File infected | File deleted; student is asked to attach another; submit is blocked until then |
| Deadline passes while uploading | Server time at the submit call decides; if late submission is off, the API returns `422 DEADLINE_PASSED` |
| Teacher reassigned mid-task | New assigned teacher sees open submissions through `assigned` scope |

**Validations**
- `due_at` is in the future at publish.
- File count, size and type within system settings.
- Marks ≤ `max_marks` when marks are used.

**Permission checks**
- `homework.manage` scope `assigned`; `homework.submit` scope `own` (or `linked` when A4 is enabled); `homework.evaluate` scope `assigned`. A student can never read another student's submission.

---

## WF-09 Teacher recruitment to payroll processing

**Actors.** HR Manager, Principal, Interview panel, Accountant, Candidate / Employee.
**Preconditions.** Department exists; salary components and leave types are configured.

```mermaid
flowchart TD
  subgraph Hire
    A[HR opens vacancy] --> B[Applications received]
    B --> C[Shortlist]
    C --> D[Interview and demo class]
    D --> E{Principal approves offer?}
    E -- No --> X[Rejected]
    E -- Yes --> F[Offer sent and accepted]
    F --> G[Police verification and qualifications VERIFIED]
    G --> H[Hire: person + employee + onboarding checklist]
  end
  subgraph Set_up[Set up]
    H --> I[Login, roles, MFA if required]
    I --> J[Teaching assignments]
    H --> K[Bank details verified by Accountant]
    H --> L[Salary structure effective from joining date]
  end
  subgraph Monthly
    L --> M[Lock staff attendance for the month]
    K --> M
    M --> N[HR prepares payroll run]
    N --> O[Accountant verifies]
    O --> P[Principal approves]
    P --> Q[Accountant posts journal and exports bank file]
    Q --> R[Accountant marks PAID after bank confirmation]
    R --> S[Payslips published to employees]
  end
```

**Normal flow**
1. HR creates a job opening and optionally publishes it on the website.
2. Candidates apply; HR shortlists and schedules interviews and a demo class; panel members record scores.
3. HR proposes an offer; Principal approves; candidate accepts.
4. Required documents, including police verification, are uploaded and verified.
5. HR presses **Hire**. In one transaction: person matched or created, `employees` row with code, `JOINED` event, onboarding tasks.
6. Admin grants the login and roles; VP creates teaching assignments.
7. HR enters the salary structure; Accountant verifies bank details.
8. After month end HR reviews staff attendance exceptions and locks the month.
9. HR creates the payroll run. System computes each payslip from the effective structure, loss-of-pay days and approved adjustments, and shows variance against last month. HR sets `PREPARED`.
10. Accountant checks and sets `VERIFIED`.
11. Principal sets `APPROVED`. Payslip snapshots freeze.
12. Accountant posts the run: Dr Salary Expense / Cr Salary Payable and statutory payables. Status `POSTED`. Bank file is exported.
13. After the bank confirms, Accountant records payment (Dr Salary Payable / Cr Bank). Status `PAID`. Payslips become visible; employees are notified without amounts in the message.

**Alternative flows**
- **A1 Mid-month joiner or leaver.** Pay is pro-rated by the configured day basis.
- **A2 Run sent back.** Verifier or approver returns it with comments; status returns to `DRAFT` and recomputes.
- **A3 Error found after `PAID`.** Correction is an adjustment line in the next month's run.
- **A4 Exit.** Exit clearance completes; final settlement is a one-employee adjustment in the next run; access is revoked on the exit date.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Employee without verified bank details | Excluded from the bank file and listed on the run; payslip still generated |
| Same user tries two approval steps | Rejected by the separation-of-duties check |
| Attendance changed after month lock | Blocked; recorded as a next-month adjustment |
| Bank rejects one credit | Run stays `PAID` for others; the failed amount is reversed to Salary Payable and re-paid individually |

**Validations**
- One non-cancelled run per month (C-13).
- Every active employee on any day of the month is in the run or explicitly excluded with a reason.
- Sum of payslip net = bank file total + excluded amounts.

**Permission checks**
- `recruitment.manage`, `recruitment.offer.approve`, `employees.create`, `payroll.prepare`, `payroll.verify`, `payroll.approve`, `payroll.post`. Preparer, verifier and approver are three distinct users. Employees read only `own` payslips.

---

## WF-10 Hostel admission to room and bed allocation

**Actors.** Guardian, Hostel Warden, Principal, Accountant.
**Preconditions.** Student is `ACTIVE` with an enrolment; a hostel with in-service beds exists.

```mermaid
stateDiagram-v2
  [*] --> APPLIED: guardian or staff applies
  APPLIED --> WAITLISTED: no suitable bed
  WAITLISTED --> APPROVED: bed frees
  APPLIED --> APPROVED: Principal approves
  APPLIED --> REJECTED
  APPROVED --> CANCELLED: guardian withdraws
  APPROVED --> ACTIVE: consent + bed + check-in
  ACTIVE --> CHECKED_OUT: clearance complete
```

**Normal flow**
1. Guardian applies from the portal, or staff apply on their behalf, for an academic year.
2. Warden reviews: gender policy, class, medical emergency information present, bed availability.
3. Principal approves.
4. Guardian gives residential consent in the portal (recorded in `consents`) and maintains the visitor allow-list.
5. Warden opens the bed map and allocates a bed from a start date. The exclusion constraints guarantee the bed is free and the student has no other bed.
6. On arrival the Warden presses **Check in**, completes the belongings checklist. In one transaction: admission → `ACTIVE`, bed → occupied, hostel fee assignments and meal subscription created.
7. After commit: guardian is notified; Accountant sees the residency change for the next invoice run and the caution-deposit invoice; the student appears on roll calls from that day.

**Alternative flows**
- **A1 Room or bed transfer.** Warden transfers with an effective date: old allocation is end-dated and the new one created atomically.
- **A2 Temporary move** (repair of a room). Same as A1, with a planned return date.
- **A3 Check-out.** Clearance: room inspection, keys, library books, open gate passes. Damage deductions are proposed with evidence and approved by the Principal. Allocation, meal plan and fee assignments end together; deposit balance is refunded through WF-05.
- **A4 Year-end renewal.** A renewal application is created for the new year; bed allocation for the new year is made separately.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Two wardens allocate the same bed simultaneously | Constraint C-20 rejects the second with `409 BED_TAKEN`; the bed map refreshes |
| Check-in without consent | `422 CONSENT_REQUIRED` |
| Fee assignment creation fails during check-in | Whole check-in rolls back |
| Student withdrawn from school while resident | Exit clearance in M001 blocks until hostel check-out is complete or overridden |

**Validations**
- Allocation dates fall within the academic year.
- Bed is in service; hostel gender policy matches.
- One non-terminal hostel admission per student per year.

**Permission checks**
- `hostel_admissions.apply` scope `linked`; `hostel_admissions.approve` (Principal); `bed_allocations.manage` scope `hostel`; `hostel_admissions.check_in` scope `hostel`.

---

## WF-11 Hostel attendance, leave approval and gate passes

**Actors.** Resident, Guardian, Warden, Chief Warden, Security Staff, Principal.
**Preconditions.** Resident has an `ACTIVE` hostel admission.

```mermaid
sequenceDiagram
  participant G as Guardian
  participant W as Warden
  participant A as API
  participant S as Gate device
  participant N as Notifications

  G->>A: request home leave (dates, escort)
  A->>W: approval task
  W->>A: approve
  A->>N: pass with QR to guardian and resident
  S->>A: scan out (verify pass + escort photo)
  A->>A: pass USED_OUT, out_at
  A->>N: "left campus" to guardian and warden
  Note over W,A: Roll calls during the leave pre-fill ON_LEAVE
  S->>A: scan in on return
  A->>A: pass RETURNED, in_at
  A->>N: "returned" to guardian and warden
```

```mermaid
flowchart TD
  A[Roll call opens<br/>pre-filled from passes and sick bay] --> B[Warden confirms each resident]
  B --> C{Anyone MISSING?}
  C -- No --> D[Submit]
  C -- Yes --> E[Immediate alert to chief warden]
  E --> F{Located within escalation minutes?}
  F -- Yes --> G[Update status with note]
  F -- No --> H[Alert Principal and guardian<br/>create security incident]
  G --> D
  H --> D
```

**Normal flow: leave and gate pass**
1. Guardian requests home leave (or a resident requests a local outing, which notifies the guardian), naming dates and the escort.
2. Warden verifies the escort is a guardian with `pickup_allowed` or a person the guardian has explicitly named, and approves. Leave longer than the configured days needs the chief warden.
3. System issues a `gate_passes` row in `APPROVED` with a QR token.
4. At departure, Security scans the QR; the device shows the resident's photo, the escort and validity. Guard confirms; pass → `USED_OUT`.
5. Guardian and warden are notified.
6. On return, Security scans again; pass → `RETURNED`.

**Normal flow: roll call**

7. At each slot the system opens a roll call containing every active resident, pre-filled from passes in `USED_OUT` and sick-bay status.
8. Warden confirms presence on the phone (works offline) and submits.
9. Any `MISSING` follows the escalation flow in the diagram.

**Alternative flows**
- **A1 Pass rejected.** Requester is told why.
- **A2 Late return.** At `valid_until` without a return scan the pass becomes `OVERDUE`; warden and guardian are alerted; escalation repeats at configured intervals.
- **A3 Extension.** Guardian requests an extension before expiry; approval updates `valid_until`.
- **A4 Emergency departure** (medical). Warden issues and approves a pass with the emergency flag; guardian and Principal are notified immediately; post-fact review is mandatory.
- **A5 Gate device offline.** Device verifies against its signed manifest of approved passes and queues the scan; the guard phones the warden for any pass not on the manifest.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Pass QR scanned twice for exit | Second scan refused: "Already used at 17:42" |
| Escort at the gate is not the approved person | Guard presses **Refuse**; a security incident is opened and the warden is called |
| Roll call not submitted by deadline | Chief warden alerted; then Principal |
| Offline roll call containing a missing resident | App shows a blocking prompt to phone the chief warden now; server escalation also runs on sync |

**Validations**
- `valid_from < valid_until`; no overlapping active pass for the same resident.
- Roll call contains each resident exactly once; no record without a status at submit.

**Permission checks**
- `gate_passes.request` scope `linked`/`own`; `gate_passes.approve` scope `hostel`; `gate_passes.scan` (Security, device-bound); `roll_calls.submit` scope `hostel`. A warden cannot act on another hostel's residents.

---

## WF-12 Hostel mess, complaints and maintenance

**Actors.** Resident, Guardian, Mess Manager, Warden, Maintenance Staff, Principal, Committee members.
**Preconditions.** Hostel is operating; meal plans and ticket categories are configured.

```mermaid
flowchart TD
  subgraph Mess
    A[Publish weekly menu] --> B[Compute headcount from<br/>subscriptions minus approved leave]
    B --> C[Serve and record meals by QR, RFID or tick]
    C --> D[Month end: rebate run for qualifying leave]
    D --> E[Credit lines on next invoice]
  end
  subgraph Complaints
    F[Resident or guardian raises complaint] --> G{Category confidential?}
    G -- Yes --> H[Route to Principal / committee only]
    G -- No --> I[Route to duty warden]
    I --> J{Needs physical work?}
    J -- No --> K[Resolve and reply]
    J -- Yes --> L[Create linked work order]
  end
  subgraph Maintenance
    L --> M[Assign to maintenance staff]
    N[Inspection item fails] --> M
    M --> O[In progress, photos and notes]
    O --> P[Done]
    P --> Q{Warden verifies?}
    Q -- No --> M
    Q -- Yes --> R[Verified; complaint resolved]
    R --> S{Resident-caused damage?}
    S -- Yes --> T[Propose deposit deduction for Principal approval]
  end
```

**Normal flow**
1. Mess Manager publishes the menu for the week; residents and guardians see it.
2. Each evening the system computes the next day's headcount per meal.
3. Residents are marked served per meal; duplicate scans are ignored.
4. A resident raises a complaint, e.g. "fan not working in B-204". It is routed to the duty warden with the category SLA.
5. Warden converts it to a work order; the ticket links to it.
6. Admin or warden assigns maintenance staff; staff update status from the app and attach a completion photo.
7. Warden verifies on site. Work order → `VERIFIED`; the ticket is resolved and the resident notified.
8. At month end the Mess Manager runs rebates for approved absences above the threshold; the Accountant approves; credit lines appear on the next invoice.

**Alternative flows**
- **A1 Food complaint.** Routed to the Mess Manager with the warden copied; no work order.
- **A2 Safety or staff-conduct complaint.** Confidential: bypasses the warden entirely and notifies the Principal and the designated committee.
- **A3 Emergency maintenance** (water, electrical hazard). Priority `EMERGENCY`: immediate notification; residents can be temporarily moved through WF-10 A2.
- **A4 Reopen.** Resident reopens within the window if the fix did not hold; a new work order links to the same ticket.

**Failure scenarios**
| Failure | Handling |
|---|---|
| SLA breached | Ticket escalates one level and notifies the next role; repeats per level only |
| Work marked done but not fixed | Warden rejects verification with a note; order returns to `IN_PROGRESS` |
| Rebate run executed twice | Second run is a no-op for already credited student-months |
| Complaint names the duty warden | Router excludes the named person and assigns the chief warden or Principal |

**Validations**
- Complaint has a category and description; photos pass the file scan.
- Deposit deduction has linked evidence and does not exceed the held deposit.

**Permission checks**
- `tickets.create` scope `own`/`linked`; `tickets.resolve` scope `hostel`; `tickets.confidential.read` (committee); `work_orders.verify` scope `hostel`; `mess_rebates.approve` (Accountant).

---

## WF-13 Transport routes, vehicle and student allocation

**Actors.** Transport Manager, Driver, Bus Attendant, Guardian, Accountant.
**Preconditions.** Transport fee heads exist; drivers and attendants are active employees.

```mermaid
sequenceDiagram
  participant M as Transport Manager
  participant A as API
  participant S as Scheduler
  participant D as Driver app
  participant T as Attendant app
  participant G as Guardian

  M->>A: create vehicle, route, stops, trip templates
  M->>A: allocate student (stops, trips, start date)
  A->>A: check capacity and overlap, create fee assignment
  S->>A: nightly: create tomorrow's trips (skip holidays)
  D->>A: start trip (LIVE)
  A->>G: "Bus has started"
  loop while LIVE
    D->>A: position updates
    A->>G: live position to authorised guardians
  end
  T->>A: BOARDED / NO_SHOW (offline-capable)
  A->>G: "Boarded at 07:42"
  D->>A: end trip
  A->>A: COMPLETED, guardian tracking access ends
```

**Normal flow**
1. Manager registers each vehicle with its statutory documents and expiry dates.
2. Manager defines routes and ordered stops on the map, with stop fares.
3. Manager creates trip templates: route, direction, vehicle, driver, attendant, weekdays, start time.
4. Manager allocates a student to pickup and drop stops and trips from a date. In one transaction: capacity check under lock, `transport_allocations` insert, transport fee assignment.
5. Nightly, the scheduler creates the next day's `trips` for working days.
6. Driver opens the assigned trip and presses **Start trip**. Status `LIVE`; location collection begins.
7. At each stop the attendant marks students `BOARDED` or `NO_SHOW` (pickup) or `ALIGHTED` (drop). Guardians are notified.
8. Before ending a drop trip the app requires a "bus checked, no child on board" confirmation. Driver presses **End trip**.

**Alternative flows**
- **A1 Vehicle breakdown.** Manager swaps the vehicle on today's trip; guardians on that trip receive the new registration number.
- **A2 Driver on leave.** Manager assigns a relief driver for the date; `trip` scope follows the trip row.
- **A3 Student not using the bus today.** Guardian marks "not travelling"; manifest shows it; no no-show alert.
- **A4 Allocation ends.** End date set; fee assignment end-dates in the same transaction.
- **A5 School closed at short notice.** Emergency closure cancels `SCHEDULED` trips and notifies.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Trip not started 10 minutes after schedule | Manager alerted |
| No GPS signal for 5 minutes on a live trip | Manager alerted; guardian screen shows last position as stale |
| Attendant device offline | Boarding events queue locally and sync with original timestamps; guardian messages for events older than 30 minutes are suppressed and shown in history only |
| Student neither boarded nor marked no-show at trip end | Trip cannot complete until the attendant resolves the student or records a reason |
| Fitness or insurance expired | Vehicle cannot be assigned; existing templates using it are flagged |

**Validations**
- Allocated students per trip ≤ vehicle capacity.
- One allocation per student per date range (C-22).
- Stop sequence is contiguous and coordinates are valid.

**Permission checks**
- `transport.manage` (Manager); `trips.operate` scope `trip`; `boarding.record` scope `trip`; guardians: `vehicle_positions.read` scope `linked`, only while the child's trip is `LIVE`.

---

## WF-14 Library book issue and return

**Actors.** Librarian, Student or Employee, Guardian, Accountant.
**Preconditions.** Title and copy exist; borrower is an active student or employee; a policy exists for the member type.

```mermaid
flowchart TD
  A[Scan borrower card] --> B[Scan copy label]
  B --> C{Copy available?}
  C -- On loan --> C1[Show borrower and due date; stop]
  C -- Reserved for someone else --> C2[Show reservation; stop]
  C -- Available --> D{Borrower within limit<br/>and no blocking overdue?}
  D -- No --> D1[Show reason; Librarian may override with reason]
  D -- Yes --> E[Create loan, copy = ON_LOAN, due = today + loan_days]
  D1 -- override --> E
  E --> F[Return: scan copy]
  F --> G{Late?}
  G -- Yes --> H[Compute fine up to cap<br/>raise invoice]
  G -- No --> I{Condition OK?}
  H --> I
  I -- Damaged or lost --> J[Mark copy; propose replacement charge]
  I -- OK --> K{Waiting reservation?}
  K -- Yes --> L[Copy = RESERVED; notify next member]
  K -- No --> M[Copy = AVAILABLE]
```

**Normal flow: issue**
1. Librarian scans the borrower's ID card, then the book label.
2. System checks copy status, borrower status, loan count against policy and outstanding overdues.
3. Librarian confirms. In one transaction: `loans` insert and copy → `ON_LOAN`.
4. Borrower (and guardian for a student) sees the loan and due date.

**Normal flow: return**

5. Librarian scans the copy. System finds the open loan.
6. System computes days late using the working-day service where the policy excludes holidays, and the fine up to the cap.
7. Librarian records condition and confirms. In one transaction: `returned_at` set, fine invoice raised through M021 if any, copy → `AVAILABLE` or `RESERVED`.
8. Notifications go out for the fine or for a waiting reservation.

**Alternative flows**
- **A1 Renewal.** Allowed up to `max_renewals` if nobody is waiting and the loan is not already overdue.
- **A2 Lost book.** Librarian declares the copy lost; fine accrual stops; a replacement invoice is proposed.
- **A3 Fine waiver.** Librarian proposes; Accountant approves; invoice gets an adjustment.
- **A4 Exit clearance.** Open loans appear as blockers on student or employee exit.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Two desks issue the same copy | Unique index C-11 rejects the second |
| Return scanned for a copy with no open loan | System shows "not on loan" and offers a shelf-status correction, audited |
| Fine invoice creation fails | Whole return rolls back and can be retried |
| Label unreadable | Manual accession-number entry |

**Validations**
- Copy status permits the transition; borrower is active; due date is after issue date.

**Permission checks**
- `library.loans.manage` (Librarian); `library.loans.override` for limit overrides; `library.fines.waive.approve` (Accountant); borrowers read `own`, guardians read `linked`.

---

## WF-15 Inventory purchasing and asset allocation

**Actors.** Requesting employee, Accountant, Principal, Store Keeper, Vendor.
**Preconditions.** Vendor is active; approval chains for requisitions and POs are configured.

```mermaid
flowchart TD
  A[Employee raises requisition] --> B{Approved per chain?}
  B -- No --> Z[Rejected with reason]
  B -- Yes --> C[Accountant creates PO]
  C --> D{Principal approves PO?}
  D -- No --> C
  D -- Yes --> E[PO sent to vendor]
  E --> F[Store Keeper records goods receipt<br/>accepted and rejected quantities]
  F --> G{Line kind}
  G -- Consumable --> H[stock_movements RECEIPT]
  G -- Asset --> I[Create asset rows with tags and QR, IN_STORE]
  H --> J[Staff item request -> ISSUE movement]
  I --> K[Assign to employee or room -> ASSIGNED]
  F --> L[Match vendor bill to PO and receipt]
  L --> M{Matches?}
  M -- Yes --> N[Approve and pay; ledger posting]
  M -- No --> O[Hold for Principal decision]
  K --> P[Return, repair, or disposal with approval]
```

**Normal flow**
1. Employee submits a requisition with items and justification.
2. Approvers in the configured chain decide.
3. Accountant creates a PO against an active vendor; Principal approves; PO is sent.
4. On delivery, a Store Keeper who did not approve the PO records accepted and rejected quantities. In one transaction: receipt rows, stock movements for consumables, asset rows for capital items, PO status update.
5. Consumables are issued against staff item requests.
6. Assets are labelled and assigned to an employee or room.
7. Accountant matches the vendor bill to PO and receipt, records it and pays through M024; postings go to the ledger.

**Alternative flows**
- **A1 Partial delivery.** PO stays `PARTIALLY_RECEIVED`; later receipts complete it; Accountant may close short with a reason.
- **A2 Over-delivery.** Excess is rejected, or the PO is amended and re-approved first.
- **A3 Asset repair.** A work order sets the asset `IN_REPAIR`; verification returns it to its previous state.
- **A4 Disposal.** Store Keeper proposes; Principal approves; asset → `DISPOSED` with a ledger posting for any book value.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Goods receipt request retried | Idempotency key prevents double stock |
| Two issues race for the last units | Item row lock; the second fails with the available quantity |
| Vendor bank details changed just before payment | Payment blocked until a second user confirms the change |
| Employee exits holding assets | Exit clearance lists the assets and blocks |

**Validations**
- Received ≤ ordered per line; on-hand never negative; asset tags unique; one open assignment per asset (C-12).

**Permission checks**
- `purchase_requisitions.create`, `purchase_orders.approve`, `goods_receipts.create` (≠ PO approver), `inventory.issue`, `assets.assign`, `assets.dispose.approve`.

---

## WF-16 Parent and teacher communication

**Actors.** Guardian, Teacher, Class Teacher, Vice Principal, Principal, System.
**Preconditions.** Guardian has `portal_access` for the student; teacher has a current relationship to the student.

```mermaid
sequenceDiagram
  participant G as Guardian
  participant A as API
  participant N as Notification engine
  participant T as Teacher
  participant V as VP

  G->>A: open conversation about Student X with Science teacher
  A->>A: check guardian link + teacher assignment
  G->>A: send message
  A->>N: new-message event (no message text)
  N->>T: in-app + push
  T->>A: reply
  A->>N: new-message event
  N->>G: in-app + push
  G->>A: report a message
  A->>V: moderation task
  V->>A: open with reason (audited), hide message
```

**Normal flow: direct conversation**
1. Guardian opens a child's profile and chooses a teacher from the list of that child's current teachers, or a teacher starts a conversation with a student's guardians.
2. System verifies the relationship on both sides and creates the conversation.
3. Messages are stored, then a notification event without message text is emitted.
4. Recipient reads and replies in the app or web.
5. Either side can close the conversation when the matter is settled.

**Normal flow: class announcement**

6. Teacher writes an announcement, picks one of their assigned sections, sees the recipient count and publishes. Guardians receive it once each.

**Normal flow: parent-teacher meeting**

7. VP creates a PTM event; teachers publish slots. Guardians book one slot per teacher per child. Reminders go out the day before. After the meeting the teacher records notes visible to staff.

**Alternative flows**
- **A1 Outside availability hours.** Message is delivered; guardian sees the teacher's stated reply hours; push to the teacher is held until quiet hours end.
- **A2 Reported message.** VP or Principal opens the thread with a recorded reason and can hide the message; both actions are audited.
- **A3 Teacher reassigned.** Existing threads become read-only for the former teacher; the guardian is prompted to message the new teacher.
- **A4 Slot cancelled by teacher.** Booked guardians are notified and can rebook.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Two guardians book the same slot | Row lock on the slot; the second sees the remaining slots |
| Push and email fail | Message remains in the in-app inbox; delivery retries |
| Infected attachment | Attachment is removed; text is delivered with a note |
| Guardian's access revoked mid-thread | Next request fails; the thread stays for staff records |

**Validations**
- Message length and attachment limits; non-empty body or attachment.
- PTM slots do not overlap for a teacher (C-26).

**Permission checks**
- `messages.send` scope `linked` or `assigned`; `announcements.publish` scope `assigned` for teachers; `conversations.review` (Principal, VP) with mandatory reason; students have no access to guardian-teacher threads.

---

## WF-17 School configuration and academic setup

**Actors.** School Administrator, Vice Principal, Accountant, HR Manager, Principal.
**Preconditions.** Infrastructure is deployed; the first School Administrator account has been created by the deployment bootstrap command.

```mermaid
flowchart TD
  A[First admin signs in, enrols MFA] --> B[School profile and branding]
  B --> C[Numbering formats]
  C --> D[Buildings and rooms]
  D --> E[Departments]
  E --> F[Classes, streams, subjects]
  F --> G[Academic year PLANNED]
  G --> H[Session config: terms, weekly offs,<br/>attendance mode, grading scheme]
  H --> I[Holidays]
  I --> J[Sections and period templates]
  J --> K[Import employees<br/>assign roles and class teachers]
  J --> L[Ledger accounts, fee heads,<br/>fee structures approved]
  K --> M[Import students and guardians<br/>allocate sections]
  L --> M
  M --> N[Teaching assignments and timetables]
  N --> O[Configure integrations<br/>send test messages and a test payment]
  O --> P{Readiness check all green?}
  P -- No --> Q[Fix listed items] --> P
  P -- Yes --> R[Principal activates the academic year]
  R --> S[Invite guardians and staff to portals and app]
```

**Normal flow**
1. Administrator signs in with the bootstrap account, changes the password and enrols TOTP.
2. Administrator completes the set-up wizard: profile, logo, address, numbering.
3. Administrator enters buildings, rooms, departments, classes and subjects.
4. Administrator creates the first academic year as `PLANNED`; VP completes session configuration and the holiday list; sections and bell schedules are created.
5. HR imports employees. Administrator assigns roles. VP assigns class teachers.
6. Accountant sets up the chart of accounts and fee heads and drafts fee structures; Principal approves them.
7. Admission Officer imports students and guardians from the school's existing records using the dry-run importer; VP allocates sections.
8. VP builds and publishes timetables.
9. Administrator configures integrations and runs each integration's test action.
10. The readiness screen shows every unmet prerequisite (sections without class teacher, students without section, unmapped fee heads, MFA not enrolled for required roles).
11. Principal activates the year. Administrator sends portal and app invitations in batches.

**Alternative flows**
- **A1 Go-live mid-year.** Opening balances for fees are imported as one opening invoice per student plus a single opening journal entry; past attendance is imported as summary totals.
- **A2 Module not used** (e.g. no hostel). Module is hidden in module visibility; its steps are skipped.
- **A3 Integration not ready.** School proceeds with that integration disabled; e.g. counter collection works without Razorpay.

**Failure scenarios**
| Failure | Handling |
|---|---|
| Import file has errors | Nothing is committed; an annotated error file is produced |
| Same student file imported twice | Matching on admission number marks rows as existing; no duplicates |
| Invitations sent with wrong template | Invitations are sent in batches of 100 with a pause control; tokens of a batch can be revoked |
| Activation attempted with incomplete config | Blocked with the readiness list |

**Validations**
- Year dates, term ranges and grade bands pass M093 rules; every fee head has a ledger account; phone numbers are valid E.164.

**Permission checks**
- `school_profile.update`, `settings.update`, `integrations.manage` (Admin); `fee_structures.approve`, `academic_years.activate` (Principal); imports need the `.import` permission of each resource.

---

## WF-18 Backup, restoration and data recovery

**Actors.** Infrastructure operator, School Administrator, Principal.
**Preconditions.** Automated backups configured per [25](25-backup-and-recovery.md); runbook access granted to named operators.

```mermaid
flowchart TD
  A[Incident detected] --> B[Declare incident, name an incident lead]
  B --> C{What is lost?}
  C -- A few records deleted or corrupted --> D[PITR into an isolated instance<br/>at a time before the event]
  D --> E[Extract affected rows]
  E --> F[Review diff with School Administrator]
  F --> G[Apply corrective script through<br/>a reviewed, audited change]
  C -- Database destroyed or widely corrupted --> H[Enable maintenance mode<br/>pause workers and outbound messaging]
  H --> I[PITR to new instance]
  I --> J[Run verification: counts, trial balance,<br/>audit chain, latest receipts]
  J --> K{Passes?}
  K -- No --> I
  K -- Yes --> L[Switch application to new instance]
  C -- Region unavailable --> M[Restore from cross-region copy<br/>in ap-south-2 using IaC]
  M --> J
  C -- Files deleted --> N[Restore object versions in S3]
  N --> O[Verify checksums against files table]
  G --> P[Reconcile external systems]
  L --> P
  O --> P
  P --> Q[Re-enable service, notify users]
  Q --> R[Post-incident review and drill update]
```

**Normal flow: scheduled backup and drill**
1. RDS takes automated snapshots daily and retains transaction logs for point-in-time recovery; AWS Backup copies to ap-south-2.
2. A nightly job takes an encrypted logical dump to an object-locked bucket and reports a `backup_runs` row.
3. An alarm fires if no successful run is recorded within 26 hours.
4. Monthly, an operator restores the latest backup into an isolated account or VPC with outbound messaging and payments disabled, runs the verification checklist and records a `RESTORE_DRILL` row with the measured duration.

**Normal flow: full recovery**

5. Incident lead declares the incident and records the target recovery time.
6. Operator enables maintenance mode and stops workers so no messages or payments go out from inconsistent state.
7. Operator restores to a new database instance at the chosen timestamp.
8. Operator runs verification: row counts against the last known report, trial balance equals zero difference, audit hash chain verifies to the last anchor.
9. Operator points the application at the new instance with workers still paused.
10. Reconciliation: query Razorpay for payments captured after the recovery point and replay them through the webhook handler; compare receipt sequence and raise the sequence floor past any number already issued; review outbox rows before resuming sends.
11. Administrator confirms spot checks; operator resumes workers and lifts maintenance mode. Users are told which time window may need re-entry.

**Alternative flows**
- **A1 Surgical recovery.** Only specific rows are recovered (left branch of the diagram); the service stays up.
- **A2 Lost mobile device with unsynced data.** Nothing to restore server-side; the device is revoked and staff re-enter the affected register.
- **A3 Ransomware or credential compromise.** Rotate all credentials and revoke all sessions first; restore only from object-locked copies; follow the breach notification steps in [27](27-privacy-and-compliance.md).

**Failure scenarios**
| Failure | Handling |
|---|---|
| Latest backup fails verification | Fall back to the previous restore point; record the gap |
| Restored data re-sends old notifications | Prevented by keeping workers paused until outbox review (step 10) |
| Receipt numbers would repeat | Sequence floor is raised in step 10 before counter collection resumes |
| Operator unavailable | At least two named operators hold runbook access |

**Validations**
- Recovery point is within retention; checksums match; trial balance and audit chain verify before traffic is admitted.

**Permission checks**
- Backup status: `system.backups.read`. Restores are **not** an application permission: they require AWS IAM roles held by named operators with MFA, and every use is logged in CloudTrail. Corrective scripts require review by a second person.
