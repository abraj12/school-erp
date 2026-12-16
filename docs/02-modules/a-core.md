# Module specifications A: Core (M001–M010)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`. Table names refer to [09](../09-database-schema.md).

## M001 Student Management

**Purpose.** Maintain the single authoritative record of every student from registration to exit, with full history.

**Complete features**
- Student profile: identity, photo, contacts, house, category, documents, guardians.
- Per-year enrolment history: class, section, roll number, outcome.
- Status lifecycle: active, suspended, transferred, withdrawn, graduated, deceased, each with effective date and reason.
- Section change mid-year, with the old enrolment closed and a new one opened.
- Roll-number assignment: manual, alphabetical auto-numbering, or admission order.
- Sibling detection through shared guardians.
- 360° view tabs: attendance, results, fees, transport, hostel, library, health summary, achievements, communication. Each tab reads from the owning module and is permission-gated.
- Bulk import from CSV/XLSX with dry-run validation and an error file; bulk export.
- Merge tool for a person accidentally created twice (admin only, audited).

**Workflow.** Registered by M002 (or imported) → enrolled in a section → yearly promotion (M012 data, M004 run) → exit with clearance check (fees, library, hostel, assets) → transfer certificate (M076) → alumni (M075).

**User roles.** Admin, Admission Officer: manage. Principal, VP: read all. Teacher: assigned/class scope, limited fields. Student: own. Parent: linked. Others: field-limited per [04](../04-user-roles-and-permission-matrix.md).

**Pages and screens.** Students list; student 360° profile; edit profile; status change dialog; section change; roll-number tool; import wizard; duplicate merge.

**Database entities.** `students`, `persons`, `enrollments`, `student_status_events`, `student_guardians`, `houses`, `person_documents`, `import_jobs`.

**API requirements**
- `GET /students` (search, filters: year, class, section, status, residency), `GET /students/{id}`, `PATCH /students/{id}`
- `GET /students/{id}/enrollments`, `POST /students/{id}/section-change`, `POST /students/{id}/status-changes`
- `GET /students/{id}/exit-clearance`, `POST /students/imports`, `POST /students/exports`

**Business rules**
- `admission_no` is unique, system-generated from `number_sequences`, and never reused.
- A student has at most one active enrolment per academic year.
- Status `TRANSFERRED` or `WITHDRAWN` requires a completed exit clearance or a Principal override with reason.
- National ID numbers are encrypted and masked in all views; unmasking needs `students.sensitive.read` and is audited.

**Related module dependencies.** M002, M003, M004, M005, M007, M012, M021, M031, M032, M033, M076, M098.

**Notifications.** Guardian: section change, status change. Class teacher: new student in section.

**Testing scenarios**
1. Section change mid-year keeps earlier attendance attached to the old enrolment.
2. Teacher of VII-A requests a VIII-B student by id and receives 404.
3. Import of 500 rows with 7 invalid rows commits nothing until the user confirms the 493 valid rows.
4. Withdrawal with an unreturned library book is blocked and names the book.

**Acceptance criteria**
- [ ] Any student's class in any past year can be answered from the profile.
- [ ] Search by partial name, admission number or guardian phone returns in < 500 ms at 5,000 students.
- [ ] No endpoint returns sensitive fields to a role without the sensitive permission.

## M002 Admission Management

**Purpose.** Run admission intake from application to a registered student, with seat control.

**Complete features**
- Admission cycles per academic year with open/close dates, seats per class and stream, and application fee.
- Online (website) and front-desk application forms; save as draft; tracking link.
- Document checklist with per-document verification.
- Entrance test and interview scheduling with scores and remarks.
- Review queue, ranking view, waitlist with ordered promotion.
- Offer letters with expiry date; acceptance by guardian; admission-fee payment.
- Registration: one action that creates person(s), guardian links, student, admission number, fee assignment and first enrolment in a transaction.
- Funnel reporting by source, class and officer.

**Workflow.** `DRAFT → SUBMITTED → UNDER_REVIEW → TEST_SCHEDULED → OFFERED → ACCEPTED → REGISTERED`, with exits to `WAITLISTED`, `REJECTED`, `WITHDRAWN`, `EXPIRED`. Full steps: [WF-01](../32-mandatory-workflows.md#wf-01-admission-enquiry-to-student-registration).

**User roles.** Admission Officer: manage. Principal/VP: approve offers and rejections. Receptionist: create walk-in drafts. Accountant: read, collect fees. Applicant guardian: own application.

**Pages and screens.** Cycle set-up; applications board; application detail; document verification; test/interview calendar; waitlist; offer composer; registration confirmation; public application form and tracker.

**Database entities.** `admission_cycles`, `admission_seats`, `applications`, `application_documents`, `application_assessments`, `payments`.

**API requirements**
- `CRUD /admission-cycles`, `PUT /admission-cycles/{id}/seats`
- `POST /public/applications`, `GET /public/applications/{token}`
- `GET /applications`, `POST /applications/{id}/transitions`, `POST /applications/{id}/assessments`, `POST /applications/{id}/register`

**Business rules**
- Offers plus acceptances for a class cannot exceed its seats without a Principal override recorded on the application.
- Applications can be submitted only between cycle `opens_on` and `closes_on`.
- Registration requires status `ACCEPTED`, all required documents `VERIFIED`, and verifiable guardian consent for processing the child's data.
- An unaccepted offer becomes `EXPIRED` automatically after `offer_expires_on` and releases its seat.

**Related module dependencies.** M001, M003, M004, M005, M021, M022, M070, M087, M098.

**Notifications.** Guardian: submission receipt, document rejected, test schedule, offer, waitlist movement, registration complete. Officer: new submission, offer nearing expiry.

**Testing scenarios**
1. Two officers offer the last seat simultaneously; exactly one succeeds.
2. Registration fails at fee assignment; no person or student row remains.
3. Offer expiry releases the seat and notifies the first waitlisted guardian's officer.
4. An infected document upload cannot be marked verified.

**Acceptance criteria**
- [ ] A submitted application can reach `REGISTERED` without re-typing any applicant data.
- [ ] Seat usage per class is correct at all times on the board.
- [ ] Every status change shows actor, time and reason.

## M003 Parent Management

**Purpose.** Manage guardians as people, their relationship to each student, and what they are allowed to see and do.

**Complete features**
- Guardian profile shared across all their children.
- Per-child relationship flags: primary, portal access, pickup allowed, fee payer.
- Restricted custody notes visible only to Principal and Admission Officer.
- Portal invitation, activation, suspension.
- Consent records per purpose with notice version and withdrawal.
- Communication preferences per category and channel.
- Change requests from the portal (phone, address) with staff verification.

**Workflow.** Created at registration or added later → invited by SMS → verifies mobile by OTP → sees linked children with `portal_access`. Removing the link removes access on the next request.

**User roles.** Admin, Admission Officer: manage. Class teacher: read contact details of their class. Parent: own profile and preferences.

**Pages and screens.** Guardians list; guardian profile; link-to-student dialog; consent history; change-request queue.

**Database entities.** `guardians`, `persons`, `student_guardians`, `consents`, `users`, `notification_preferences`.

**API requirements**
- `GET|POST /guardians`, `GET|PATCH /guardians/{id}`
- `POST|PATCH|DELETE /students/{id}/guardians/{guardianId}`
- `POST /guardians/{id}/invite`, `GET|POST /me/consents`, `GET|PUT /me/notification-preferences`

**Business rules**
- Every active student has exactly one primary guardian.
- A phone number already belonging to an existing person prompts linking to that person instead of creating a new one.
- `pickup_allowed = false` blocks that guardian from appearing as an escort on a gate pass.
- A portal change of mobile number takes effect only after OTP on the new number and a notice to the old one.

**Related module dependencies.** M001, M002, M010, M036, M041, M044, M049, M095.

**Notifications.** Guardian: invitation, profile change confirmation, new child linked, access removed.

**Testing scenarios**
1. A parent of two children sees both after one login.
2. Revoking `portal_access` blocks an already open session on its next API call.
3. A parent guesses another student's id in the URL and receives 404.
4. Custody note is absent from the API response for a teacher.

**Acceptance criteria**
- [ ] One human guardian is one `persons` row regardless of the number of children.
- [ ] Parent-scoped endpoints are covered by automated cross-family access tests.

## M004 Academic Year Management

**Purpose.** Own the lifecycle of academic years and the controlled rollover from one year to the next.

**Complete features**
- Create a planned year; clone structure (sections, class-subjects, fee structures as drafts, period templates) from a previous year.
- Activate a year; close a year.
- Pre-close checklist: unpublished results, unlocked attendance, open exams, unresolved promotion items.
- Promotion runs: propose outcomes per student from results, review and adjust, approve, execute.
- Year switcher for read access to past years across the application.

**Workflow.** `PLANNED → ACTIVE → CLOSING → CLOSED`. Promotion: `DRAFT → REVIEW → APPROVED → EXECUTED`. Full steps: [WF-03](../32-mandatory-workflows.md#wf-03-academic-year-creation-and-student-promotion).

**User roles.** Admin: create and configure. VP: prepare promotion. Principal: approve activation, promotion and closure. All others: read.

**Pages and screens.** Years list; create/clone wizard; pre-close checklist; promotion workbench; execution report.

**Database entities.** `academic_years`, `terms`, `sections`, `enrollments`, `promotion_runs`, `promotion_items`.

**API requirements**
- `GET|POST /academic-years`, `POST /academic-years/{id}/clone`, `POST /academic-years/{id}/transitions`
- `GET /academic-years/{id}/close-checklist`
- `POST /promotion-runs`, `PATCH /promotion-runs/{id}/items`, `POST /promotion-runs/{id}/approve`, `POST /promotion-runs/{id}/execute`

**Business rules**
- At most one year is `ACTIVE`.
- A `CLOSED` year is read-only; corrections require `academic_years.override` and a reason.
- Promotion execution is idempotent: re-running after a partial failure does not create duplicate enrolments.
- Outstanding dues do not block promotion by default; they carry on the student account.

**Related module dependencies.** M001, M005, M012, M013, M021, M090, M093.

**Notifications.** Guardian and student: promotion outcome (only after execution). Staff: year activated.

**Testing scenarios**
1. Activating a second year while one is active is rejected.
2. Promotion run killed halfway resumes and produces exactly one new enrolment per student.
3. Class XII students with outcome `GRADUATE` get no new enrolment and appear in alumni candidates.

**Acceptance criteria**
- [ ] A full rollover of 2,500 students completes in < 10 minutes as a background job with visible progress.
- [ ] Historical reports for a closed year return the same figures after rollover as before.

## M005 Class & Section Management

**Purpose.** Define grade levels and their per-year sections, capacities, class teachers and rooms.

**Complete features**
- Classes with level ordering and stage; streams for senior classes.
- Sections per academic year with capacity, class teacher and home room.
- Capacity dashboard: enrolled versus capacity versus admission offers.
- Balanced section allocation assistant (by count, gender mix, or previous performance) that proposes and never auto-commits.
- Printable class lists.

**Workflow.** Admin defines classes once → sections created per year (or cloned) → students allocated → class teacher assigned. Full steps: [WF-02](../32-mandatory-workflows.md#wf-02-student-registration-to-class-allocation).

**User roles.** Admin, VP: manage. Principal: read. Teachers: read. Students/parents: own section.

**Pages and screens.** Classes; sections grid for a year; section detail; allocation workbench; capacity view.

**Database entities.** `classes`, `streams`, `sections`, `enrollments`, `rooms`.

**API requirements**
- `CRUD /classes`, `CRUD /streams`, `CRUD /sections`
- `POST /sections/allocation-proposals`, `POST /sections/allocations`
- `GET /sections/{id}/students`

**Business rules**
- Section name is unique within year, class and stream.
- Enrolment beyond capacity requires an override with reason.
- An employee can be class teacher of at most one section per year unless the school enables multiple.
- A section with enrolments cannot be deleted.

**Related module dependencies.** M001, M004, M006, M008, M013, M089.

**Notifications.** Teacher: assigned as class teacher. Guardian: section allocated.

**Testing scenarios**
1. Allocating the 41st student to a 40-seat section is blocked without override.
2. Changing class teacher moves `class`-scoped access to the new teacher immediately.

**Acceptance criteria**
- [ ] Every active student is in exactly one section, or appears in the "unallocated" list.
- [ ] Capacity figures match enrolment counts exactly.

## M006 Subject Management

**Purpose.** Maintain the subject catalogue and which subjects each class studies in each year.

**Complete features**
- Subject catalogue with code, kind (theory, practical, co-scholastic) and department.
- Class-subject mapping per year, with compulsory and elective subjects and periods per week.
- Elective groups with choose-N rules and per-student selections.
- Syllabus outline (chapters) used by question bank and LMS tagging.

**Workflow.** Define subject → map to class for the year → open elective selection → students/guardians choose or staff assign → rosters for attendance, marks and timetable derive from selections.

**User roles.** Admin, VP: manage. HOD (teacher, department scope): propose changes. Students/parents: view, submit elective choices when open.

**Pages and screens.** Subject catalogue; class-subject matrix; elective groups; elective selection form; unassigned-electives report.

**Database entities.** `subjects`, `class_subjects`, `student_subjects`, `departments`.

**API requirements**
- `CRUD /subjects`, `GET|PUT /classes/{id}/subjects?year=`
- `PUT /enrollments/{id}/electives`, `GET /class-subjects/{id}/students`

**Business rules**
- A subject with marks or timetable history can be archived but not deleted.
- Elective selections must satisfy the group's choose-N rule before the window closes.
- Exam papers and marks rosters for an elective include only students who selected it.

**Related module dependencies.** M005, M009, M011, M013, M018.

**Notifications.** Guardian: elective window opened, selection pending reminder.

**Testing scenarios**
1. A student without Computer Science does not appear on the CS marks sheet.
2. Selecting three subjects in a choose-two group is rejected.

**Acceptance criteria**
- [ ] Marks, timetable and attendance rosters all derive from the same mapping, with no separate subject lists.

## M007 Attendance Management

**Purpose.** Record daily (and optionally session- or period-wise) student attendance and inform guardians of absence.

**Complete features**
- Modes: daily, morning/afternoon, or per period, chosen per academic year.
- Mobile marking with "all present, tap exceptions"; works offline.
- Statuses: present, absent, late, half day, on leave, excused.
- Guardian leave applications that pre-fill `ON_LEAVE` once approved.
- Register submission and end-of-day lock; post-lock corrections with reason.
- Device-assisted suggestions from biometric/RFID/QR punches, confirmed by the teacher.
- Unsubmitted-register board for the office; monthly registers; low-attendance list.

**Workflow.** Register opens → teacher marks → submits → absence alerts queued after a configurable hold → register locks at cut-off. Full steps: [WF-04](../32-mandatory-workflows.md#wf-04-daily-attendance-and-parent-notifications).

**User roles.** Teacher: mark assigned/class sections. VP: mark any, correct after lock. Admin, Principal: read. Student: own. Parent: linked, apply for leave.

**Pages and screens.** Mark attendance (mobile, web); today's register board; student attendance calendar; leave requests; monthly register; low-attendance report.

**Database entities.** `attendance_registers`, `attendance_records`, `student_leave_requests`, `device_punches`.

**API requirements**
- `GET /attendance/registers?date=&section=`, `PUT /attendance/registers/{id}/records` (bulk, idempotent)
- `POST /attendance/registers/{id}/submit`, `POST /attendance/records/{id}/corrections`
- `GET|POST /students/{id}/leave-requests`, `GET /students/{id}/attendance`

**Business rules**
- No attendance on holidays or weekly offs unless a working-day exception exists.
- Attendance cannot be marked for a future date.
- Percentage = (present + late + 0.5 × half day) ÷ working days in the student's enrolment window; `ON_LEAVE` and `EXCUSED` treatment is a session setting.
- Absence alerts are sent once per student per day and withdrawn-with-correction if the mark changes after sending.

**Related module dependencies.** M001, M005, M013, M072, M080, M082, M083, M084, M093.

**Notifications.** Guardian: absent, late, correction. Class teacher: leave request, register not submitted by deadline. Office: unsubmitted registers.

**Testing scenarios**
1. Teacher marks offline at 08:10, device syncs at 10:30; records appear once with `source = OFFLINE`.
2. Absent corrected to present before the alert hold expires sends nothing.
3. Same bulk request replayed twice yields one set of records.
4. Marking on a published holiday is rejected.

**Acceptance criteria**
- [ ] A 40-student register can be marked and submitted in under 30 seconds on a phone.
- [ ] Every post-lock change is visible in the audit log with a reason.

## M008 Teacher & Staff Management

**Purpose.** Assign teaching responsibility and provide the school's staff directory. The employee record itself belongs to M051.

**Complete features**
- Teaching assignments: employee × section × subject with validity dates.
- Workload view: periods per week per teacher against a configurable ceiling.
- Subject-competency tags used by substitution suggestions.
- Staff directory with role-appropriate contact visibility.
- Handover report when a teacher exits or changes assignments: open homework, unmarked submissions, pending marks, class-teacher duty.

**Workflow.** HR creates employee (M051) → VP assigns sections and subjects → timetable consumes assignments → on change, old assignment is end-dated and handover items are listed.

**User roles.** VP: manage assignments. HR: manage directory flags. Admin, Principal: read. Teacher: own assignments. Parents/students: names of their own teachers only.

**Pages and screens.** Assignment matrix; teacher workload; staff directory; handover report.

**Database entities.** `teaching_assignments`, `employees`, `sections`, `subjects`.

**API requirements**
- `GET|POST /teaching-assignments`, `POST /teaching-assignments/{id}/end`
- `GET /staff/directory`, `GET /staff/{id}/workload`, `GET /staff/{id}/handover`

**Business rules**
- Only employees with category `TEACHING` and status `ACTIVE` can hold assignments.
- `assigned` permission scope is computed from assignments valid on the request date.
- Personal phone numbers of staff are never shown to parents or students.

**Related module dependencies.** M005, M006, M009, M010, M013, M051.

**Notifications.** Teacher: assignment added or ended.

**Testing scenarios**
1. An ended assignment removes the teacher's access to that section's marks entry the next day.
2. An exited employee cannot be assigned.

**Acceptance criteria**
- [ ] Every timetable slot's teacher holds a matching valid assignment or an accepted substitution.

## M009 Department Management

**Purpose.** Organise staff and subjects into academic, administrative and support departments.

**Complete features**
- Department records with kind and head.
- Staff and subject membership views.
- Department-scoped permissions for heads (HOD).
- Department budgets and spend view (from M024).
- Department report: headcount, workload, subject results.

**Workflow.** Admin or HR creates department → assigns head → head gains `department`-scoped access → employees and subjects are attached through their own records.

**User roles.** Admin, HR: manage. Principal: read, appoint heads. HOD: read own department.

**Pages and screens.** Departments list; department detail; head appointment.

**Database entities.** `departments`, `employees`, `subjects`, `budgets`.

**API requirements**
- `CRUD /departments`, `PUT /departments/{id}/head`, `GET /departments/{id}/summary`

**Business rules**
- A head must be an active employee of that department.
- A department with active employees or subjects cannot be archived.

**Related module dependencies.** M006, M008, M010, M024, M051.

**Notifications.** Employee: appointed or removed as head.

**Testing scenarios**
1. Replacing a head removes the previous head's department scope on the next request.
2. Archiving a department with one active employee is rejected with that employee named.

**Acceptance criteria**
- [ ] HOD access is derived only from `departments.head_employee_id`, with no separate flag to drift.

## M010 Role & Permission Management

**Purpose.** Let the school control who can do what, over which records, without a developer.

**Complete features**
- Seeded system roles plus custom roles built from the permission catalogue.
- Permission grants with scope; sensitive permissions highlighted.
- Time-boxed role assignments.
- "View as" explainer: for a user and an action, show whether it is allowed and which role grants it (read-only; it does not impersonate).
- Access review report: who holds sensitive permissions, last used when.
- Invariant enforcement listed in [04 §6](../04-user-roles-and-permission-matrix.md#6-locked-invariants).

**Workflow.** Admin creates or edits role → assigns to users → permission cache version is bumped → next request is evaluated with the new rules → change is audited.

**User roles.** School Admin: manage. Principal: read, second approver for `SCHOOL_ADMIN` grants.

**Pages and screens.** Roles list; role editor with permission tree; user role assignments; access explainer; access review.

**Database entities.** `roles`, `permissions`, `role_permissions`, `user_roles`, `audit_events`.

**API requirements**
- `CRUD /roles`, `PUT /roles/{id}/permissions`
- `POST /users/{id}/roles`, `DELETE /users/{id}/roles/{roleId}`
- `GET /permissions`, `GET /access/explain`, `GET /access/review`

**Business rules**
- Deny by default. An endpoint without a declared permission fails CI.
- A user cannot grant a permission they do not hold, or assign a role to themselves.
- The last active School Admin cannot be disabled or demoted.
- System roles cannot be deleted.

**Related module dependencies.** M094, M095, M088; consumed by every module.

**Notifications.** User: role granted or removed. All School Admins: any grant of a sensitive permission.

**Testing scenarios**
1. Generated test suite calls every endpoint as every system role and compares the result with the matrix.
2. Admin attempts to demote the only admin; rejected.
3. A role assignment with `valid_until` yesterday grants nothing.

**Acceptance criteria**
- [ ] Permission changes take effect within one request, without logout.
- [ ] Every role change appears in the audit log with before and after values.
