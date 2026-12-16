# Module specifications F: HR and staff (M051–M058)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`.

## M051 Employee Management

**Purpose.** Own the authoritative record of every employee from joining to exit.

**Complete features**
- Employee profile: code, department, designation, category, employment type, reporting line, bank details.
- Lifecycle events: joined, confirmed, promoted, transferred, suspended, reinstated, exited.
- Onboarding checklist: documents, login, roles, assets, ID card, salary structure.
- Exit checklist: handover, assets, library, advances, access revocation, experience letter.
- Org chart and headcount reports; bulk import.

**Workflow.** Created from a hired application (M054) or directly → `ACTIVE` → optional `ON_NOTICE` / `SUSPENDED` → `EXITED` after clearance, which disables the login in the same transaction.

**User roles.** HR: manage. Principal: read, approve exits. Accountant: payroll fields. Employee: own profile. Others: directory only.

**Pages and screens.** Employees list; employee profile; onboarding; exit clearance; org chart; import.

**Database entities.** `employees`, `persons`, `employee_events`, `employee_bank_accounts`, `users`, `admin_tasks`.

**API requirements**
- `GET|POST /employees`, `GET|PATCH /employees/{id}`, `POST /employees/{id}/events`, `GET /employees/{id}/exit-clearance`, `POST /employees/{id}/exit`

**Business rules**
- `employee_code` is unique and never reused.
- Status `EXITED` revokes all sessions, role assignments and device tokens of the person's staff access. A parent role the same person holds is unaffected.
- Bank details are encrypted; a change requires verification by the Accountant before the next payroll run.

**Related module dependencies.** M008, M009, M010, M025, M030, M052–M058, M095.

**Notifications.** Employee: onboarding tasks. HR: probation ending, document expiring. IT/Admin: exit access revoked.

**Testing scenarios**
1. Exiting a teacher who is also a parent removes staff access and keeps portal access.
2. Exit with an assigned laptop is blocked until returned or overridden with reason.

**Acceptance criteria**
- [ ] The full employment history of any current or former employee is visible on one page to HR.

## M052 Staff Attendance

**Purpose.** Record staff presence, in and out times, for operations and payroll.

**Complete features**
- Sources: biometric/RFID punches, mobile check-in within campus geofence, manual entry by HR.
- Daily roster view with late and missing marks.
- Regularisation requests with approval.
- Monthly summary feeding payroll; lock per month.

**Workflow.** Punch arrives → matched to employee → day status derived → exceptions listed → employee requests regularisation → approver decides → month is locked when payroll is prepared.

**User roles.** HR: manage. Principal, VP: approve, read. Employee: own.

**Pages and screens.** Today's staff board; my attendance; regularisation queue; monthly summary.

**Database entities.** `staff_attendance`, `device_punches`, `credentials`, `approval_requests`.

**API requirements**
- `GET /staff-attendance`, `POST /me/staff-attendance/check-in`, `POST /me/staff-attendance/check-out`, `POST /staff-attendance/regularisations`, `POST /staff-attendance/months/{month}/lock`

**Business rules**
- One row per employee per date.
- Approved leave takes precedence over an absent status.
- A locked month changes only through a payroll adjustment in a later month.
- Location is read only at the moment of mobile check-in or check-out, never tracked.

**Related module dependencies.** M013, M025, M053, M058, M072, M082, M083.

**Notifications.** Employee: missing punch. HR: staff not marked by cut-off. VP: absent teachers (feeds substitution).

**Testing scenarios**
1. Duplicate punch events from a device create one in-time.
2. Check-in 2 km from campus is rejected with an explanation and a regularisation option.

**Acceptance criteria**
- [ ] Payroll loss-of-pay days reconcile exactly with the locked monthly summary.

## M053 Staff Leave Management

**Purpose.** Manage leave types, balances, requests and approvals for employees.

**Complete features**
- Configurable leave types with quota, paid flag, carry-forward and document requirement.
- Balance ledger with accruals, usage and adjustments.
- Full- and half-day requests; approval chain; cancellation.
- Team calendar; automatic substitution needs for teachers.

**Workflow.** `PENDING → APPROVED` or `REJECTED`; `APPROVED → CANCELLED`. Approval deducts balance, marks staff attendance and opens substitutions in one transaction.

**User roles.** Employee: request. HOD/VP/Principal: approve per chain. HR: configure, adjust.

**Pages and screens.** Apply for leave; my balances; approval inbox; team calendar; leave types.

**Database entities.** `leave_types`, `leave_requests`, `leave_balance_movements`, `approval_requests`, `substitutions`.

**API requirements**
- `CRUD /leave-types`, `GET|POST /leave-requests`, `POST /leave-requests/{id}/decision`, `POST /leave-requests/{id}/cancel`, `GET /employees/{id}/leave-balances`

**Business rules**
- Paid leave cannot exceed available balance; the excess must be requested as unpaid.
- Weekly offs and holidays inside the range count only if the leave type says so.
- A user cannot approve their own leave.

**Related module dependencies.** M013, M025, M052, M058, M072, M087, M088.

**Notifications.** Approver: new request. Employee: decision. VP: approved teacher leave needing cover.

**Testing scenarios**
1. Two overlapping requests from one employee: the second is rejected.
2. Cancelling an approved leave restores balance and cancels unassigned substitutions.

**Acceptance criteria**
- [ ] Displayed balance always equals the sum of balance movements.

## M054 Staff Recruitment

**Purpose.** Run hiring from vacancy to a new employee record.

**Complete features**
- Job openings with website publication.
- Online applications with resume upload.
- Pipeline: shortlist, interview, demo class, offer, acceptance.
- Interview panels and scorecards.
- Conversion of a hired candidate into person + employee with onboarding checklist.

**Workflow.** `RECEIVED → SHORTLISTED → INTERVIEW → DEMO → OFFERED → ACCEPTED → HIRED`, with `REJECTED` / `WITHDRAWN`. See [WF-09](../32-mandatory-workflows.md#wf-09-teacher-recruitment-to-payroll-processing).

**User roles.** HR: manage. Principal: approve offers. Panel members: score assigned candidates.

**Pages and screens.** Openings; public careers page; applicant pipeline; candidate detail; interview schedule; hire dialog.

**Database entities.** `job_openings`, `job_applications`, `interviews`, `employees`, `persons`, `files`.

**API requirements**
- `CRUD /job-openings`, `POST /public/job-applications`, `GET /job-applications`, `POST /job-applications/{id}/transitions`, `POST /job-applications/{id}/hire`

**Business rules**
- Hiring requires Principal approval of the offer.
- Police verification and qualification documents must be `VERIFIED` before a child-facing employee is activated, unless the Principal overrides with reason.
- Rejected applicants' data is deleted after the retention period.

**Related module dependencies.** M051, M056, M069, M088, M098.

**Notifications.** Candidate: received, interview scheduled, outcome. Panel: interview assigned. Principal: offer approval.

**Testing scenarios**
1. The public form is rate-limited and rejects a disguised executable as a resume.
2. Hiring a candidate whose phone matches an existing parent links the existing person.

**Acceptance criteria**
- [ ] A hired candidate becomes an employee without re-entering their details.

## M055 Staff Performance Management

**Purpose.** Run periodic staff appraisals with self-assessment and reviewer assessment against a published rubric.

**Complete features**
- Appraisal cycles with rubric and timeline.
- Self-assessment; reviewer assessment; final rating; employee acknowledgement.
- Supporting evidence: classroom observations, result trends for taught sections, training completed.
- Development goals carried into the next cycle.

**Workflow.** Cycle `DRAFT → SELF → REVIEW → FINAL → CLOSED`. Employees see reviewer input only at `FINAL`.

**User roles.** HR: configure. Principal: final authority. VP/HOD: review assigned staff. Employee: self-assess, acknowledge.

**Pages and screens.** Cycles; my appraisal; review queue; appraisal detail; cycle summary.

**Database entities.** `appraisal_cycles`, `appraisals`, `employees`, `metric_snapshots`.

**API requirements**
- `CRUD /appraisal-cycles`, `GET|PUT /appraisals/{id}/self`, `PUT /appraisals/{id}/review`, `POST /appraisals/{id}/acknowledge`

**Business rules**
- An employee cannot be their own reviewer.
- Student result trends are shown as context and never compute a rating automatically.
- Appraisals are visible only to the employee, the reviewer, HR and the Principal.

**Related module dependencies.** M008, M020, M051, M087.

**Notifications.** Employee: cycle opened, review published. Reviewer: pending reviews.

**Testing scenarios**
1. Employee API response during `REVIEW` contains no reviewer text.
2. Assigning self as reviewer is rejected.

**Acceptance criteria**
- [ ] HR can export completion status for a cycle without exporting appraisal content.

## M056 Staff Document Management

**Purpose.** Hold employees' required documents with verification and expiry tracking.

**Complete features**
- Document types applying to employees: ID proof, qualifications, police verification, contracts, licences.
- Upload by HR or employee; verify or reject with reason.
- Expiry tracking with reminders.
- Missing-documents report.

**Workflow.** File uploaded → malware scan → `PENDING` → HR sets `VERIFIED` or `REJECTED` → reminders fire before `expires_on`.

**User roles.** HR: manage. Employee: upload and view own. Principal: read.

**Pages and screens.** Employee documents tab; verification queue; expiring documents; missing documents.

**Database entities.** `document_types`, `person_documents`, `files`, `file_access_logs`.

**API requirements**
- `GET|POST /persons/{id}/documents`, `POST /person-documents/{id}/verification`, `GET /reports/documents-expiring`

**Business rules**
- Files are `CONFIDENTIAL` or `RESTRICTED` according to document type; downloads use short-lived URLs and are logged.
- A replaced document keeps the previous row for history.

**Related module dependencies.** M051, M054, M087, M098. Shares tables with student documents (M001) and storage with M098.

**Notifications.** Employee and HR: document expiring in 30/7 days, document rejected.

**Testing scenarios**
1. A driver's licence expiring in 7 days produces one reminder for that threshold.
2. A teacher cannot list a colleague's documents.

**Acceptance criteria**
- [ ] HR can answer "which active staff lack a verified police verification" in one screen.

## M057 Staff ID Card Management

**Purpose.** Design, issue, print and revoke identity cards for staff (and, using the same machinery, students).

**Complete features**
- Card templates with photo, name, designation or class, QR code.
- Single and batch PDF generation in print-ready layout.
- Validity dates; lost-card reporting and reissue; revocation.
- QR verification at the gate.

**Workflow.** Select people → validate photo and required fields → generate PDF job → print → `ACTIVE`. Lost or exit → `LOST` / `REVOKED` and the QR stops verifying.

**User roles.** HR: staff cards. Admin: student cards. Security: verify.

**Pages and screens.** Card designer; issue batch; card register; verification result.

**Database entities.** `id_cards`, `qr_tokens`, `persons`, `files`, `credentials`.

**API requirements**
- `POST /id-cards/batches`, `GET /id-cards`, `POST /id-cards/{id}/revoke`, `POST /qr/verify`

**Business rules**
- One `ACTIVE` card per person and kind; reissue revokes the previous card first.
- The QR contains an opaque token, never personal data.

**Related module dependencies.** M001, M051, M038, M083, M084, M098.

**Notifications.** HR: cards expiring this month.

**Testing scenarios**
1. Scanning a revoked card at the gate shows "not valid".
2. Batch generation with one missing photo produces the rest and lists the exception.

**Acceptance criteria**
- [ ] A batch of 250 staff cards generates in under 5 minutes.

## M058 Staff Duty Roster

**Purpose.** Plan and publish non-timetable duties such as gate, bus, exam invigilation, hostel night and event duty.

**Complete features**
- Weekly and date-specific rosters by duty type and location.
- Conflict detection against other duties, approved leave and timetabled periods.
- Swap requests with approval.
- Personal roster in the app.

**Workflow.** VP or HR drafts roster → conflicts resolved → published → staff notified → swaps handled by request and approval.

**User roles.** VP, HR: manage. Principal: approve. Employees: view own, request swaps. Transport Manager and Warden: roster their own staff.

**Pages and screens.** Roster planner; my duties; swap requests.

**Database entities.** `duty_rosters`, `employees`, `leave_requests`, `timetable_slots`, `approval_requests`.

**API requirements**
- `GET|POST /duty-rosters`, `DELETE /duty-rosters/{id}`, `POST /duty-rosters/{id}/swap-requests`, `GET /me/duties`

**Business rules**
- An employee cannot hold two overlapping duties (C-25).
- Approving leave that overlaps a duty flags the duty as needing reassignment.

**Related module dependencies.** M011, M013, M031, M038, M052, M053, M068.

**Notifications.** Employee: duty assigned, changed, reminder the evening before. VP: uncovered duty.

**Testing scenarios**
1. Assigning invigilation during the teacher's approved leave is blocked.
2. Two planners assign the same guard to overlapping shifts simultaneously; one fails.

**Acceptance criteria**
- [ ] Every published duty has exactly one responsible employee.
