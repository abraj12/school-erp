# Module specifications J: System (M088–M100)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`.

## M088 School Administration

**Purpose.** Provide the governance layer: approval chains, committees and administrative tasks shared by other modules.

**Complete features**
- Configurable approval chains per process (expense, purchase, concession, refund, leave, certificate, gate pass) with roles and amount limits.
- One approval inbox per user across all processes.
- Delegation of approval authority for a date range.
- Committees (e.g. grievance, safety, POCSO) with membership used for confidential routing.
- Administrative task list.

**Workflow.** Owning module submits an `approval_request` → approvers for the current step are notified → each decision is recorded → final approval or rejection calls back into the owning module in the same transaction.

**User roles.** Admin: configure. Principal: configure limits, approve. Any approver: inbox. All staff: own tasks.

**Pages and screens.** Approval inbox; approval chains; delegations; committees; tasks.

**Database entities.** `approval_chains`, `approval_requests`, `approval_decisions`, `committees`, `admin_tasks`.

**API requirements**
- `GET /me/approvals`, `POST /approval-requests/{id}/decisions`, `CRUD /approval-chains`, `CRUD /committees`, `CRUD /admin-tasks`

**Business rules**
- The requester is never an eligible approver of their own request.
- Changing a chain does not alter requests already in flight.
- Delegation cannot grant more authority than the delegator has.

**Related module dependencies.** M010, M022, M024, M025, M026, M028, M036, M050, M053, M076.

**Notifications.** Approver: pending item, reminder after SLA. Requester: final decision.

**Testing scenarios**
1. Two approvers click approve on the same step simultaneously; one decision is recorded.
2. An expired delegation grants nothing.

**Acceptance criteria**
- [ ] Every process requiring approval uses this service; there is no second approval implementation.

## M089 School Building & Facility Management

**Purpose.** Maintain buildings and rooms as shared master data and allow facility booking.

**Complete features**
- Buildings and rooms with kind, floor and capacity.
- Room usage view (timetable, exams, labs, bookings).
- Booking of halls, grounds and meeting rooms with approval.
- Facility condition from open work orders.

**Workflow.** Admin defines buildings and rooms → other modules reference rooms → staff request a booking → approver confirms → conflicting requests are blocked.

**User roles.** Admin, VP: manage. Staff: request bookings. Principal: read.

**Pages and screens.** Buildings; rooms; room calendar; booking requests.

**Database entities.** `buildings`, `rooms`, `facility_bookings`.

**API requirements**
- `CRUD /buildings`, `CRUD /rooms`, `GET /rooms/{id}/usage`, `GET|POST /facility-bookings`, `POST /facility-bookings/{id}/decision`

**Business rules**
- No two approved bookings of a room overlap (C-24).
- A room referenced by history is archived, not deleted.

**Related module dependencies.** M005, M011, M013, M037, M040, M059, M071.

**Notifications.** Requester: booking decision. Approver: pending booking.

**Testing scenarios**
1. Approving a booking that overlaps an approved one fails at the database.
2. Archiving a building with active hostel residents is rejected.

**Acceptance criteria**
- [ ] Every module that names a room uses a `rooms.id`, never free text.

## M090 Fee Configuration & Management

**Purpose.** Define what the school charges: fee heads, structures, due schedules, late fees and applicability.

**Complete features**
- Fee heads mapped to ledger income accounts.
- Structures per academic year by class, stream and residency, with draft and approval.
- Frequencies and due rules, including pro-ration.
- Late-fee rules with grace period and cap.
- Per-student overrides and optional heads.
- Simulation: projected annual demand for a structure before approval.

**Workflow.** Accountant drafts structure → simulates → Principal approves → students are assigned → M021 invoice runs use only approved structures.

**User roles.** Accountant: manage. Principal: approve. Admin, VP, Admission Officer: read.

**Pages and screens.** Fee heads; structures; structure editor with simulation; late-fee rules; student overrides.

**Database entities.** `fee_heads`, `fee_structures`, `fee_structure_items`, `late_fee_rules`, `fee_assignments`.

**API requirements**
- `CRUD /fee-heads`, `CRUD /fee-structures`, `POST /fee-structures/{id}/simulate`, `POST /fee-structures/{id}/approve`, `CRUD /late-fee-rules`, `GET|POST /students/{id}/fee-assignments`

**Business rules**
- An approved structure with issued invoices cannot be edited; a mid-year change is a new structure effective from a later period.
- Every fee head maps to exactly one income or liability account.

**Related module dependencies.** M004, M021, M023, M026, M031, M061, M063, M064.

**Notifications.** Principal: structure awaiting approval.

**Testing scenarios**
1. Simulation total for a fixture class equals the sum of invoices generated for it over a year.
2. Editing an approved, used structure is rejected.

**Acceptance criteria**
- [ ] For any invoice line, staff can see which structure item and rule produced it.

## M091 School Admin Dashboard

**Purpose.** Give leadership one screen that answers "how is the school doing today and what needs me". A presentation module over M099.

**Complete features**
- Today: student and staff attendance, unsubmitted registers, uncovered periods, residents unaccounted for, buses not started.
- Money: collected today and this month, outstanding, expenses awaiting approval.
- Queue: pending approvals, escalated complaints, open critical incidents.
- Each figure links to the list behind it. Specification: [14](../14-dashboard-specifications.md).

**Workflow.** User opens dashboard → widgets for which they hold permission load in parallel → user drills into an item and acts in the owning module.

**User roles.** Admin, Principal, VP, each seeing widgets their permissions allow.

**Pages and screens.** Admin dashboard (web); leadership summary (mobile).

**Database entities.** `dashboard_preferences`, `metric_snapshots`; reads via reporting views.

**API requirements**
- `GET /dashboards/admin`, `GET|PUT /me/dashboard-preferences`

**Business rules**
- A widget the user cannot drill into is not shown.
- Every aggregate shows its "as of" time.

**Related module dependencies.** M007, M013, M021, M022, M050, M062, M085, M088, M099.

**Notifications.** None of its own.

**Testing scenarios**
1. VP without ledger permission sees no financial widgets.
2. Dashboard loads in < 1.5 s at design load with a warm cache.

**Acceptance criteria**
- [ ] Every number on the dashboard equals the count or sum on its drill-down list.

## M092 School Configuration

**Purpose.** Hold the facts about this school that appear across the product: identity, branding, numbering and contact details.

**Complete features**
- School profile: name, legal name, board, affiliation and UDISE codes, address, contacts.
- Branding: logo, document header and signature images, accent colour for PDFs and portals.
- Number formats for admission numbers, receipts, invoices and certificates.
- Module visibility switches (e.g. hide hostel if unused).
- First-run set-up wizard.

**Workflow.** First School Admin completes the wizard → values are used by PDFs, emails, website and portals → later edits are audited. See [WF-17](../32-mandatory-workflows.md#wf-17-school-configuration-and-academic-setup).

**User roles.** School Admin: manage. Principal: read.

**Pages and screens.** Set-up wizard; school profile; branding; numbering; module visibility.

**Database entities.** `school_profile`, `settings`, `number_sequences`, `feature_flags`, `files`.

**API requirements**
- `GET|PATCH /school-profile`, `GET|PUT /number-sequences/{key}`, `GET /public/school-profile`

**Business rules**
- Exactly one school profile exists (C-01). There is no "create school" action.
- A number sequence's next value can be raised but never lowered.

**Related module dependencies.** M012, M022, M046, M069, M076, M093, M100.

**Notifications.** School Admins: profile or numbering changed.

**Testing scenarios**
1. Attempting to insert a second profile row fails.
2. Changing the logo affects new receipts and leaves issued PDFs unchanged.

**Acceptance criteria**
- [ ] A fresh deployment can be configured to issue a correct receipt without a developer.

## M093 Academic Session Configuration

**Purpose.** Configure how a given academic year operates: terms, working pattern, attendance mode and grading.

**Complete features**
- Terms with dates.
- Weekly offs, attendance mode and minimum attendance percentage.
- Grading schemes with bands, bound per year.
- Treatment of leave and excused days in attendance percentage.
- Copy configuration from the previous year.

**Workflow.** After creating a year in M004, Admin/VP configures the session → Principal approves activation. See [WF-17](../32-mandatory-workflows.md#wf-17-school-configuration-and-academic-setup).

**User roles.** Admin, VP: manage. Principal: approve. Others: read.

**Pages and screens.** Session settings; terms; grading schemes.

**Database entities.** `session_configs`, `terms`, `grading_schemes`, `grade_bands`.

**API requirements**
- `GET|PUT /academic-years/{id}/session-config`, `CRUD /academic-years/{id}/terms`, `CRUD /grading-schemes`

**Business rules**
- Terms lie inside the year and do not overlap (C-27).
- Grade bands cover 0–100% without gaps or overlaps.
- Attendance mode cannot change after the first register of the year is submitted.

**Related module dependencies.** M004, M007, M011, M012, M072.

**Notifications.** Principal: configuration awaiting approval.

**Testing scenarios**
1. Grade bands with a gap between 59 and 61 are rejected.
2. Switching from daily to period attendance mid-year is blocked.

**Acceptance criteria**
- [ ] A year cannot be activated while its session configuration is incomplete.

## M094 Audit Log

**Purpose.** Keep a tamper-evident record of who did what, to which record, when and why.

**Complete features**
- Append-only events for writes, approvals, permission changes, sensitive reads and exports.
- Before/after values with sensitive fields redacted.
- Hash chaining and a daily anchor of the chain head written to object-locked storage.
- Search by actor, entity, action and date; export for auditors.
- Per-record history tab in the UI.

**Workflow.** Use case writes its audit event in the same database transaction as the change. A nightly job verifies the hash chain and alerts on any break.

**User roles.** School Admin, Principal: read. Nobody: edit or delete.

**Pages and screens.** Audit explorer; record history tab; integrity status.

**Database entities.** `audit_events`, `file_access_logs`, `login_events`.

**API requirements**
- `GET /audit-events`, `POST /audit-events/exports`, `GET /audit/integrity`

**Business rules**
- If the audit write fails, the business transaction fails.
- Health content, passwords, tokens and full ID numbers are never written into audit payloads.

**Related module dependencies.** M010, M095, M097, M098; written to by every module.

**Notifications.** School Admin and Principal: integrity check failed.

**Testing scenarios**
1. A row altered directly in the database is detected by the nightly verification.
2. `UPDATE audit_events` as the application DB role is denied.

**Acceptance criteria**
- [ ] For any fee, mark or permission value, staff can list every change to it with actor and time.

## M095 Authentication & Security

**Purpose.** Authenticate every person and device, manage sessions and enforce account security policy.

**Complete features**
- Password login with Argon2id; parent OTP login; TOTP MFA with recovery codes.
- Server-side opaque sessions; session list and remote revoke.
- Brute-force protection, lockout and rate limits.
- Invitations, password reset, forced reset.
- Device enrolment for gate and bus devices with staff PIN.
- Login history; new-device alerts.

**Workflow.** Identify → verify factor(s) → issue session → every request is authenticated and authorised server-side → logout or revocation invalidates immediately. Design: [16](../16-authentication-and-security.md).

**User roles.** All users: own credentials and sessions. School Admin: reset, lock, revoke for others.

**Pages and screens.** Sign-in; OTP; MFA set-up; forgot password; my sessions; admin user security.

**Database entities.** `users`, `sessions`, `user_mfa_factors`, `otp_challenges`, `devices`, `login_events`.

**API requirements**
- `POST /auth/login`, `POST /auth/otp/request`, `POST /auth/otp/verify`, `POST /auth/mfa/verify`, `POST /auth/logout`, `POST /auth/password/reset`, `GET|DELETE /me/sessions`, `POST /me/mfa/totp`

**Business rules**
- Error messages do not reveal whether an identifier exists.
- Roles marked MFA-required cannot use the application until a factor is enrolled.
- Password change revokes all other sessions.

**Related module dependencies.** M003, M010, M043, M044, M046, M051, M094, M100.

**Notifications.** User: new device sign-in, password changed, MFA changed. Admin: repeated lockouts.

**Testing scenarios**
1. Sixth wrong password within 15 minutes is refused regardless of correctness.
2. A revoked session token fails on its next request.
3. A reused TOTP code within its window is rejected.

**Acceptance criteria**
- [ ] No password, OTP or token appears in logs, URLs or error reports.

## M096 API & Third-Party Integration

**Purpose.** Manage external provider connections, inbound webhooks and machine clients in one place.

**Complete features**
- Integration records for Razorpay, Resend, FCM, SMS, WhatsApp, meeting provider and AI provider with health checks and enable switches.
- Secrets held in AWS Secrets Manager; the UI never displays them back.
- Signed webhook intake with deduplication and replay.
- Scoped, expiring API keys for devices and server-to-server clients.
- OpenAPI documentation of the ERP API.

**Workflow.** Admin configures integration → health check passes → feature can be enabled → webhooks are verified, stored, then processed asynchronously. Details: [21](../21-third-party-integrations.md).

**User roles.** School Admin: manage. Others: none.

**Pages and screens.** Integrations; integration detail and health; webhook events; API clients.

**Database entities.** `integrations`, `webhook_events`, `api_clients`.

**API requirements**
- `GET|PATCH /integrations/{provider}`, `POST /integrations/{provider}/test`, `GET /webhook-events`, `POST /webhook-events/{id}/replay`, `CRUD /api-clients`

**Business rules**
- A webhook with an invalid signature is rejected before any processing.
- An API key is shown once at creation and stored only as a hash.

**Related module dependencies.** M022, M044–M047, M078, M082, M083, M085, M094.

**Notifications.** Admin: integration down, webhook failures, API key expiring.

**Testing scenarios**
1. Replaying a processed payment webhook changes nothing.
2. An API client with scope `ingest:punches` cannot read students.

**Acceptance criteria**
- [ ] Disabling any integration leaves the rest of the ERP usable.

## M097 Database Backup & Recovery

**Purpose.** Make sure the school's data can be recovered, and prove it regularly. Executed by infrastructure; the module provides visibility and procedure.

**Complete features**
- Automated RDS snapshots and point-in-time recovery; cross-region copies; versioned file backups.
- Backup run status reported into the ERP.
- Alerts on a missed or failed backup.
- Scheduled restore drills with recorded results.
- Runbooks for the recovery scenarios in [25](../25-backup-and-recovery.md).

**Workflow.** Infrastructure jobs back up and report → admin sees status → monthly drill restores to an isolated environment and verifies checksums and counts. See [WF-18](../32-mandatory-workflows.md#wf-18-backup-restoration-and-data-recovery).

**User roles.** School Admin, Principal: view status. Restore is performed by authorised infrastructure operators only, outside the ERP UI.

**Pages and screens.** Backup status; drill history.

**Database entities.** `backup_runs`.

**API requirements**
- `GET /system/backups`, `POST /ingest/backup-runs` (machine client)

**Business rules**
- There is no "restore" button in the application.
- Production backups are never restored into an environment with live outbound messaging or payments enabled.

**Related module dependencies.** M094, M096, M098, M100.

**Notifications.** School Admin and operators: backup failed, no successful backup in 26 hours, drill overdue.

**Testing scenarios**
1. Point-in-time restore to 10 minutes before a simulated bad deletion recovers the rows.
2. Disabling the backup job raises an alert within 26 hours.

**Acceptance criteria**
- [ ] A successful full restore drill is recorded before go-live.

## M098 Document Storage Management

**Purpose.** Provide the only file storage service in the system: upload, scan, classify, serve and expire files.

**Complete features**
- Direct-to-S3 uploads with presigned requests constrained by size and type.
- Content sniffing and malware scan before a file becomes usable.
- Classification levels driving access rules and URL lifetime.
- Image resizing and metadata stripping.
- Retention classes and scheduled deletion; orphan cleanup; usage reporting.

**Workflow.** Client requests upload intent → uploads to quarantine prefix → worker sniffs and scans → `CLEAN` files move to the private bucket, `INFECTED` files are deleted and reported → owning module links the file.

**User roles.** All modules use it through the API. School Admin: policies and usage. Access to a file follows access to the record that owns it.

**Pages and screens.** Storage usage; retention policies; quarantine log.

**Database entities.** `files`, `file_access_logs`, `document_types`.

**API requirements**
- `POST /files/upload-intents`, `POST /files/{id}/complete`, `GET /files/{id}/download-url`, `GET /admin/storage/usage`

**Business rules**
- No bucket holding personal data is public.
- Download URLs are issued per request after an authorisation check and expire in 5 minutes or less for confidential files.
- A file not linked to any record within 24 hours is deleted.

**Related module dependencies.** M001, M002, M012, M014, M017, M056, M073, M076, M077, M094.

**Notifications.** Uploader: file rejected. School Admin: infected upload detected.

**Testing scenarios**
1. The EICAR test file is rejected and never downloadable.
2. A download URL obtained by a parent for their receipt cannot be used to fetch another object.

**Acceptance criteria**
- [ ] Every row that references a file resolves to a `CLEAN` file or to nothing.

## M099 Dashboard & Reporting

**Purpose.** Provide the shared reporting framework and the role dashboards of the product.

**Complete features**
- Registry of report definitions with parameters, required permission and output formats.
- On-screen tables with filters; asynchronous export to PDF, XLSX, CSV.
- Role dashboards specified in [14](../14-dashboard-specifications.md).
- Read-only reporting views that join across contexts.
- Export audit.

**Workflow.** User picks a report → parameters validated → small results render synchronously, large ones run in the worker → file link appears in notifications and expires.

**User roles.** Each report declares its permission and scope; users see only reports they can run, on rows they can read.

**Pages and screens.** Reports library; report viewer; my exports; role dashboards.

**Database entities.** `report_definitions`, `report_runs`, `metric_snapshots`, `dashboard_preferences`, `files`.

**API requirements**
- `GET /reports`, `POST /reports/{key}/runs`, `GET /report-runs/{id}`, `GET /dashboards/{role}`

**Business rules**
- Scope is applied in the query, not by filtering results in the client.
- CSV and XLSX cells beginning with `=`, `+`, `-` or `@` are escaped against formula injection.
- Every export containing personal data writes an audit event.

**Related module dependencies.** M010, M020, M086, M091, M094, M098; reads from all data-owning modules.

**Notifications.** Requester: export ready or failed.

**Testing scenarios**
1. A class teacher running the attendance report without filters receives only their class.
2. A student named `=HYPERLINK(...)` exports as inert text.

**Acceptance criteria**
- [ ] A 100,000-row export completes without affecting API p95 latency.

## M100 System Settings & Configuration

**Purpose.** Control technical behaviour of the deployed system within safe bounds.

**Complete features**
- Security policy: session lifetimes, password rules, lockout thresholds (within enforced minimums).
- Upload limits and allowed file types.
- Notification quiet hours and channel defaults.
- Feature flags and maintenance-mode banner.
- Data retention periods per class.
- System health page: queue depth, failed jobs, integration health, version.

**Workflow.** Admin changes a setting → value is validated against its schema and bounds → saved with audit → caches invalidate → new value applies without redeploy.

**User roles.** School Admin: manage. Principal: read.

**Pages and screens.** Security settings; notification settings; storage and retention; feature flags; system health.

**Database entities.** `settings`, `feature_flags`, `audit_events`.

**API requirements**
- `GET /settings`, `PUT /settings/{key}`, `GET|PUT /feature-flags/{key}`, `GET /system/health`

**Business rules**
- Security settings cannot be weakened below the floors defined in [16](../16-authentication-and-security.md).
- Every setting has a typed schema and default; unknown keys are rejected.
- Secrets are not settings; they live in Secrets Manager.

**Related module dependencies.** M047, M094, M095, M096, M097, M098.

**Notifications.** School Admins: any security setting changed.

**Testing scenarios**
1. Setting minimum password length to 4 is rejected.
2. Changing quiet hours affects the next non-urgent notification without a restart.

**Acceptance criteria**
- [ ] Every configurable value in the product is discoverable in M092, M093 or M100, with no hidden environment-only business settings.
