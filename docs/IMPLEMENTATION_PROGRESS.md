# Implementation Progress

Living record of what is actually built and verified. Update after every milestone. A module is **Done** only when its backend, frontend, permissions and tests are in place and passing.

## Resume here

- **Current phase:** All phases (0 to 8) have been built through once. Each has a working, tested first version and **none is complete against its full spec**. **The mobile app (M043) has not been written.** Next is gap-filling: see Known gaps by phase, and [LAUNCH_STATUS.md](LAUNCH_STATUS.md) for what stands between this and real use.
- **Last full run (17 Dec 2026, on the final code of all phases):** lint clean, typecheck clean, build clean, unit 1/1, integration 1,098/1,098 (37 suites), e2e 66/66, `pnpm audit --prod --audit-level high` clean. The integration suite takes about 45 minutes on the development laptop; run single files while working.
- **Next tasks, in order:**
  1. Gap-filling. Before real student data: data import and student/guardian edit screens. Before real money: Razorpay test keys and the accountant's review.
  2. Before real student data is loaded: move student search off the query string (see Security issues), build data import (M001), and add student and guardian edit screens.
  3. Before real money is taken: the school accountant's review (doc 17, section 10) and a run against Razorpay test keys.
- **How work is done here:** integration tests first in `apps/api/test/integration`, watch them fail, then schema + migration `phaseN_*`, contracts, module, screens, e2e in `apps/web/e2e`. Rebuild `@erp/contracts` after changing it. New tables with `created_by` end their migration with `SELECT add_actor_foreign_keys();`.
- **Rules for new endpoints:** `@RequirePermission(key)` admits only grants at scope `ALL`. Listing `ASSIGNED` in `scopes` makes the handler responsible for restricting to that scope, with tests (see `attendance.service.ts`). `/me/*` endpoints for parents re-check the guardian link on every request (see `portal.module.ts`). A new unauthenticated route must be added to the allow-list in `rbac.test.ts`.
- **Rules for anything that touches money:** amounts are integer paise. Take the student row lock first (`lockStudent`). Post to the ledger through `finance/ledger.ts` in the same transaction as the business change. Approvals go through `finance/approvals.ts`; do not build another approval flow. `finance-billing.test.ts` has a randomised test that the books equal the invoices after every step; keep it passing.

## How to run

Docker Desktop must be running. From the project folder:

```powershell
pnpm install
```

```powershell
Copy-Item .env.example .env
```

```powershell
pnpm infra:up
```

```powershell
pnpm setup:local
```

Create the first administrator. This prints a link; open it once the web app is running to set the password:

```powershell
pnpm --filter @erp/api bootstrap-admin you@example.com YourName
```

Then, in two terminals:

```powershell
pnpm --filter @erp/api dev
```

```powershell
pnpm --filter @erp/web dev
```

Open http://localhost:3000. Outside production no email is sent: invitation and reset links are printed in the API terminal.

Tests:

```powershell
pnpm --filter @erp/api test:integration
```

```powershell
pnpm --filter @erp/web test:e2e
```

Notes:

- pnpm downloads and uses Node 24 (`useNodeVersion` in `pnpm-workspace.yaml`).
- Integration tests and e2e start their own throwaway containers. e2e needs `pnpm build` first and uses the installed Microsoft Edge locally.
- In development the background worker runs inside the API process. In staging and production it is a separate service (`node dist/worker.js`).
- The public admission enquiry form is at http://localhost:3000/enquire and the parent portal at http://localhost:3000/portal.
- Online payment stays switched off until `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` are all set. Use test keys only in development.
- To send real email from a development machine, set `RESEND_API_KEY`, `EMAIL_FROM` and `EMAIL_ALLOWLIST` in `.env`; only allow-listed addresses receive anything.
- Locally the S3 buckets are not created automatically and no virus scanner runs, so file uploads work only in the integration tests for now.

## Toolchain decisions

| Decision | Reason |
|---|---|
| Node 24 LTS, not 26 | Prisma 7.10 declares support for 20, 22 and 24 only. This is the fallback doc 01 allows. |
| Jest 30 in native ESM mode with `@swc/jest` | NestJS 12 is ESM-only. Verified working. |
| SQL migration = Prisma-generated DDL + hand-written section | Partitions, triggers, checks and grants cannot be expressed in Prisma. After `prisma migrate diff`, review the output and drop any statement that removes `*_actor_fk` constraints. New tables with `created_by`/`updated_by` must call `SELECT add_actor_foreign_keys();`. |
| SeaweedFS as the local S3 | S3-compatible, maintained image. Local only. |

## Phases

| Phase | Status |
|---|---|
| 0 Foundation | Built and tested locally; staging sign-in and restore drill await AWS |
| 1 Core records | First slice of every module built and tested; gaps listed under Modules |
| 2 Money and approvals | First slice of every module built and tested; gaps listed under Modules |
| 3 Academics and mobile | First slice built and tested, including the server side for mobile; the app itself is not written. Gaps listed under Modules |
| 4 Campus and staff operations | First slice built and tested; gaps under Known gaps by phase |
| 5 Transport and residential | First slice built and tested (47 integration tests, 3 end-to-end); gaps under Known gaps by phase |
| 6 Learning and engagement | First slice built and tested (49 integration tests, 3 end-to-end); gaps under Known gaps by phase |
| 7 Devices and AI | First slice built and tested against simulated devices (22 integration tests, 1 end-to-end). No real hardware, no AI provider |
| 8 Hardening | Done locally: backup-and-restore drill, secret scan, student search moved out of URLs. The rest of the checklist needs the school, hosting or an outside firm: see [LAUNCH_STATUS.md](LAUNCH_STATUS.md) |

## Modules

"Done" needs the whole launch scope of the module in doc 03: backend, screens and tests. No module is Done yet. "Partial" rows say what works and what is missing.

| Module | Works (backend + screens, tested) | Still missing |
|---|---|---|
| M001 Student Management | Register, search, allocate, section change, status lifecycle, profile with class history and attendance | House, category, roll numbers, export, merge, edit screen, exit-clearance checks |
| M002 Admission Management | Cycles, seats with concurrency-safe offers, applications, review and approval split by role, required-document checklist, registration with consent | Public application form and tracking link, document uploads, admission-fee payment (Phase 2), offer letters, assessment screen (API exists), funnel report |
| M003 Parent Management | Guardians on the student profile, siblings, portal invitation by email | Guardian list and edit |
| M004 Academic Year Management | Create, lifecycle, single active year, closed years read-only, promotion lists with Principal approval and retryable execution, year changeover | Clone, close checklist |
| M005 Class & Section Management | Classes, sections, capacity with override | Streams, class teacher, home room, allocation assistant, class lists, edit/delete screens |
| M006 Subject Management | Create and list subjects, subjects examined per class | Electives, edit/archive |
| M007 Attendance Management | Daily registers, teacher scope, lock window, corrections, office board, per-student percentage, leave requests, absence alerts, idempotent sync endpoint for registers taken offline | A client that uses the sync endpoint (needs the mobile app), session and period modes, monthly register, low-attendance report |
| M008 Teacher & Staff Management | Teaching assignments with validity dates | End-assignment screen, workload, directory, handover |
| M009 Department Management | Create and list | Heads and HOD scope, archive, summary |
| M010 Role & Permission | System roles, scoped grants, grant/approve/revoke | Custom-role editor screen |
| M041 Parent & Student Portal | Parent sign-in by email invitation, child switcher, attendance, fees, homework with hand-in, published report cards, timetable, study material, certificates, calendar, notifications | Student login, parent OTP screen, leave requests by parents, data-rights pages |
| M042 Teacher Portal | Today's classes, own timetable, cover requests, homework, marks entry, report-card remarks, notifications | To-do, self-service (later phases) |
| M044 SMS Management | Delivery records, suppression list, masked delivery log | **No SMS provider.** Provider adapter, DLT templates, delivery receipts, budget (needs OD-04) |
| M046 Email (Resend) | Resend adapter with idempotency keys, production guard, allow-list outside production, bounce/complaint suppression | **Never run against the live Resend service** (no key). React Email templates, editable templates, preferences |
| M047 Notifications | Notification engine over outbox + queue, inbox, read state; device registration and push sending behind the messenger adapter, with no message content in the push text | **Push has only run against the test adapter.** FCM adapter, preferences, quiet hours, live updates |
| M048 Announcements | Draft, audience preview, publish, withdraw, fan-out to staff and guardians | Scheduling, acknowledgements, per-class/section picker on screen (API supports it), teacher announcements, circular attachments |
| M051 Employee records | Create, list, link to sign-in account, exit with access revocation | Profile edit, lifecycle events, bank details, onboarding, exit checklist, org chart |
| M070 Online Enquiry | Public form (rate limited, honeypot), walk-ins, de-duplication, follow-up API, conversion | Officer assignment, follow-up screen, reports, retention job, acknowledgement message |
| M072 Holiday Management | Holidays by stage, extra school days, single working-day calculation, voiding of attendance | Emergency-closure broadcast |
| M089 Buildings & Facilities | Buildings, rooms, bookings with database-enforced no-overlap | Room calendar, edit/archive, condition from work orders |
| M021 Fees | Invoice runs with preview, one-off invoices, concessions, late fees (flat, percent, per day), advances, cancellation with approval, defaulters with CSV export | Invoice runs execute in the request (not yet a background job), family statement, ageing report, screen for late-fee rules (API exists) |
| M022 Payments | Counter payments, cheques with bounce, receipts with PDF, reversal, refunds with approval, cash closing, Razorpay checkout + webhook + 10-minute sweep for missed webhooks, settlements, bank-credit matching | **Never run against Razorpay itself.** Paying for siblings in one checkout, application fees, refunds through the Razorpay API, bounce charges, QR verification on receipts |
| M023 Accounts | Double-entry ledger enforced by the database, journal vouchers with approval, trial balance, income and expenditure, balance sheet, month-end checks that gate period locks | Unlocking a period, receipts-and-payments statement, ledger drill-down, Tally export |
| M024 Expenses | Claims, approval by amount and budget, payment recording, category budgets | Bill attachments, department budgets, reversal of a paid expense |
| M026 Scholarships & Concessions | Schemes, awards with approval and revocation, applied automatically when billing | Scheme budgets, renewal review, utilisation report |
| M087 Reminders | Fee due-soon and overdue reminders, once per occurrence, skipped if paid before sending | Reminder rules for other modules, dispatch history screen. SMS needs a provider |
| M088 Administration | One approval inbox for all money processes, maker is never checker, date-limited delegation | Editable approval chains (limits are in code), multi-step chains, committees, admin tasks |
| M090 Fee Configuration | Heads, structures with simulation and approval, per-student fees with approval | Streams, residency, editing a draft structure on screen |
| M091 Admin Dashboard | Attendance, collections, outstanding fees, admissions, pending approvals, each shown only with its permission | Staff attendance and other widgets whose modules come later, saved layout |
| M099 Dashboards & Reporting | Defaulters (with CSV), trial balance, statements, budget utilisation | Report library, XLSX and PDF exports, background exports |
| M092 School Configuration | Profile, numbering | Numbering screen, logo upload, set-up wizard |
| M093 Academic Session Configuration | School week, leave treatment, terms, grading schemes, bell times | Editing a grading scheme or bell schedule in use |
| M011 Examination | Exams with weights, date sheet with clash check, marks entry scoped to the teacher's subject and section, completion tracker, moderation API | Moderation screen (API exists), seating, admit cards, invigilation |
| M012 Results & Report Cards | Weighted calculation, grades, remarks, Principal approval, publish, revoke with new version, PDF with QR verification | School's own report-card format (OD-01), co-scholastic areas, rank lists |
| M013 Timetable | Bell times, class timetables with teacher and room clash detection, Principal approval, teacher and parent views, absence cover with suggestions and accept/decline | Editing a saved draft on screen, room picker on screen, assisted auto-fill |
| M014 Homework | Create, publish, parent hand-in as text, late rule, mark, send back, notebook tick-off, class list | **File attachments**, student login for self-submission |
| M017 Study Material | Links and videos per class or section, publish and hide | **File uploads**, offline download |
| M020 Performance Analytics | Students-who-need-attention list (attendance below minimum, two or more failed subjects), scoped to the teacher's sections | Trends, section distributions, class comparison |
| M043 Mobile App | Server side only: offline attendance sync, device registration, minimum-version check | **The app itself** |
| M071 Events & Calendar | Events with audience, publish and cancel, personal calendar including holidays and exams, revocable iCal link (API) | Per-class audience picker and iCal button on screen, registration, editing an event |
| M076 Certificates | Five kinds, Principal approval, frozen text at issue, serial numbers, PDF with QR, revoke, transfer certificate blocked while fees are owed | Editable templates, Principal override of the fee block (OD-12), bulk issue |
| M077 Documents & Circulars | Numbered text documents, versions, Principal approval, staff reading | Attachments, publishing to parents, archive screen, search |
| M084 QR Codes | Public verification of report cards and certificates, showing initials only | Other purposes come with their modules |
| M094 Audit Log | Hash-chained log, explorer, integrity check | Nightly verification job, S3 anchor |
| M095 Authentication & Security | Passwords, MFA, sessions, invitations, reset, OTP API | OTP sign-in screen, HIBP adapter |
| M096 API & Integrations | Integration records, signed Resend webhooks | Integrations screen |
| M097 Backup & Recovery | Reporting API | Real backups and the restore drill (need AWS) |
| M098 Document Storage | Uploads, scanning pipeline, access rules (integration tested) | Real clamd run, orphan clean-up, first screens that upload |
| M100 System Settings | Typed settings with screen | Further settings as modules need them |

## Known gaps by phase

Phases 0-3 are listed per module in the table above. From Phase 4 on, gaps are listed here.

**Phase 4 (M025, M027-M030, M033, M035-M039, M050, M052-M054, M056-M058)**

- Payroll computes from components the school enters. **No PF, ESI, professional tax or TDS rules**; the school's rates (OD-02) were never provided. No payslip PDF. Never run in parallel with a real payroll.
- Recruitment: no interview scoring screen, no public vacancy page, no resume uploads.
- Staff leave: no carry-forward or accrual runs, no cancelling approved leave, no link from approved leave to teacher substitution.
- Staff documents: by reference or with an uploaded file; expiry is a list on screen, not a reminder, and the upload form does not yet ask for an expiry date.
- Purchasing: one line per order on screen (API takes many), no asset disposal, no stock count.
- Library: no reservations, no lost-book replacement charge, no fine waiver, late days count holidays.
- Gate passes: no QR scanning or photo at the gate; the guard picks the pass from a list. No material passes.
- Complaints: overdue tickets are flagged on screen; no automatic escalation job.
- Medical: teachers' emergency summary has an API and no screen.
- ID cards: fixed layout; student cards carry the photo, staff cards have none.

**Phase 5 (M031, M032, M034, M059-M068, M085)**

- Bus location comes from the driver's browser while the trip page is open. No native app, no GPS device feed, no fleet map (parents get a map link), no late-start or lost-signal alerts, trips are scheduled by hand each day.
- Hostel: no room transfers, leave/outing gate passes for residents, roll-call deadline alerts, offline roll call, or deposits. Hostels are not split by gender.
- Mess: no rebates, no QR serving, no prepaid wallet. Meal plans are not linked to fees.
- Hostel complaints are not routed to wardens or converted to work orders. No hostel inspections.
- Bus and hostel fees: see "Automatic bus and hostel fees" below.

**Phase 6 (M015, M016, M018, M019, M040, M045, M049, M055, M069, M073-M075, M086)**

- Messaging: no attachments, no parent-teacher meeting slots, no reply hours or quiet hours, and no screen for the Principal's review (API exists).
- Online tests are multiple choice and are taken in the parent portal, because students have no logins yet. No manual grading.
- Lessons are text only. Achievements are recorded through the API; there is no form for it yet.
- WhatsApp: a person can opt in through the API. **No provider, no templates, nothing is sent.**
- Website: plain-text pages at /site/<address>. No menu, images, or news and admissions feeds.
- Gallery: photos (JPEG, PNG or WebP; HEIC is not supported) are shrunk in the browser to under 650 KB, stored in the database, and shared with all parents (no per-class albums).
- Labs: bookings only (no lab incident log). Alumni: a list only.
- Scheduled reports: two reports, delivered as in-app notifications.

**Phase 7 (M078-M083)**

- Card and fingerprint readers: a signed ingestion API, tested with simulated messages only. **Never tested with a real device**; a vendor's reader will need a small bridge that signs its events (OD-08).
- Readers mark staff present and log gate taps. No check-out times, late detection, or student attendance from taps.
- AI: the gateway, review queue and monthly cap exist. **No provider is connected and the feature is off** (OD-07). No screen for drafts yet.
- Attendance patterns are fixed rules (5 days in a row, 3+ absences on one weekday). Fee forecast is the median of past months.

## Data import

Students (with up to two guardians each) and staff can be imported from .xlsx at `/app/admin/import` (`data.import`, School Administrator only). The file is checked first and goes in as one transaction or not at all; admission numbers and staff codes are the keys, so a re-upload skips existing people. No messages are sent and no logins, portal access or pickup permission are created. Not covered: fee balances, attendance history, marks, roll numbers, .xls or .csv files. Tested by `data-import.test.ts` and two end-to-end tests; **not yet tried with a file from the school's real records**.

## Database migrations

| Migration | Contents |
|---|---|
| `20261216000000_phase0_foundation` | Platform, identity, audit, files (30 tables), partitions, app role grants, audit hash chain |
| `20261216100000_phase1_academic_structure` | `academic_years`, `classes`, `sections` |
| `20261216110000_phase1_students` | `students`, `enrollments`, `student_status_events`, `guardians`, `student_guardians` |
| `20261216120000_phase1_staff_attendance` | `departments`, `employees`, `subjects`, `teaching_assignments`, `session_configs`, `attendance_registers`, `attendance_records` (not yet partitioned by year as doc 09 plans) |
| `20261216130000_phase1_calendar` | `calendar_events` (adds kind `WORKING_DAY`), `terms`, `session_configs.leave_treatment`, `attendance_registers.voided_at` |
| `20261216140000_phase1_student_leave` | `student_leave_requests` |
| `20261216150000_phase1_notifications` | `notifications`, `notification_deliveries`, `contact_suppressions` |
| `20261216160000_phase1_admissions` | `enquiries`, `enquiry_followups`, `admission_cycles`, `admission_seats`, `applications`, `application_documents` (`file_id` nullable for paper originals), `application_assessments`, `consents` |
| `20261216170000_phase1_facilities_announcements` | `buildings`, `rooms`, `facility_bookings` (exclusion constraint C-24), `announcements` |
| `20261216180000_phase2_finance` | Ledger (with balance, immutability and period-lock enforcement), fees, invoices, payments, advances, refunds, settlements, cash closings, expenses, budgets, approvals, reminders |
| `20261216190000_phase2_reconciliation_overrides` | `fee_overrides`, `bank_statement_lines`, per-day late fees |
| `20261216200000_phase3_academics` | Class subjects, bell times, timetables, substitutions, grading schemes, exams, papers, marks, report cards, homework and submissions, study materials, promotion runs, certificates, calendar feed tokens; text bodies and approval fields on `school_document_versions` |
| `20261216210000_phase4_operations` | Staff attendance, leave, duties, recruitment, payroll, vendors, purchasing, stock, assets, work orders, library, visitors, gate passes, incidents, emergency alerts, medical records (encrypted), complaints, ID cards |
| `20261216220000_phase5_residential` | Vehicles, routes, trip runs, seats, trips, boarding events, hostels, beds (exclusion constraints), hostel admissions, roll calls, visitor allow-lists, mess venues, menus, meal plans, canteen sales |
| `20261216230000_phase6_engagement` | Conversations, messages, courses and lessons, online classes, question bank, online tests, labs, staff reviews, website pages, gallery, achievements, alumni, WhatsApp opt-ins, report schedules |
| `20261216240000_phase7_devices_insights` | Attendance devices (encrypted secrets), device events, AI drafts |

## APIs implemented

All under `/api/v1` except health.

- `GET /health/live`, `GET /health/ready`
- `POST /auth/login`, `/auth/logout`, `/auth/mfa/setup`, `/auth/mfa/confirm`, `/auth/mfa/verify`, `/auth/password/change`, `/auth/password/forgot`, `/auth/password/reset`, `/auth/invite/accept`, `/auth/otp/request`, `/auth/otp/verify`; `GET /me`; `GET|DELETE /auth/sessions`
- `GET|POST /users`, `POST /users/:id/transitions`, `POST /users/:id/roles`, `POST /user-roles/:id/approve`, `DELETE /user-roles/:id`
- `GET|POST /roles`, `PUT /roles/:id`, `GET /permissions`
- `GET /audit-events`, `GET /audit/integrity`
- `POST /files/upload-intents`, `POST /files/:id/complete`, `GET /files/:id/download-url`
- `GET|PUT /school-profile`, `GET /settings`, `PUT /settings/:key`, `GET /number-sequences`, `PUT /number-sequences/:key`
- `GET /integrations`, `PUT /integrations/:provider`, `POST /webhooks/resend`
- `GET /system/backups`, `POST /ingest/backup-runs`
- `GET|POST /academic-years`, `POST /academic-years/:id/transitions`
- `GET|POST /classes`, `PATCH /classes/:id`, `GET|POST /sections`, `PATCH|DELETE /sections/:id`
- `GET|POST /departments`, `GET|POST /employees`, `GET|POST /subjects`, `GET|POST /teaching-assignments`, `POST /teaching-assignments/:id/end`
- `GET /attendance/sections`, `POST /attendance/registers`, `GET /attendance/registers/:id`, `PUT /attendance/registers/:id/records`, `POST /attendance/registers/:id/submit`, `POST /attendance/records/:id/corrections`
- `GET|PUT /academic-years/:id/session-config`, `GET|POST /academic-years/:id/terms`, `DELETE /terms/:id`, `GET|POST /holidays`, `DELETE /holidays/:id`, `GET /working-days`
- `GET /attendance/board`, `GET /students/:id/attendance`, `GET|POST /students/:id/leave-requests`, `POST /leave-requests/:id/decision`, `GET /me/teaching/today`
- `GET /public/enquiry-options`, `POST /public/enquiries`, `GET|POST /enquiries`, `GET /enquiries/:id`, `POST /enquiries/:id/{transitions,followups,convert}`
- `GET|POST /admission-cycles`, `PUT /admission-cycles/:id/seats`, `GET|POST /document-types`, `GET|POST /applications`, `GET /applications/:id`, `POST /applications/:id/{transitions,assessments,register}`, `PUT /applications/:id/documents/:typeId`
- `GET|POST /buildings`, `GET|POST /rooms`, `GET|POST /facility-bookings`, `POST /facility-bookings/:id/decision`
- `GET|POST /announcements`, `PUT /announcements/:id`, `POST /announcements/audience-preview`, `POST /announcements/:id/{publish,retract}`
- `GET /me/notifications`, `POST /me/notifications/:id/read`, `GET /notification-deliveries`
- `POST /students/:id/guardians/:guardianId/invite`, `GET /me/children`, `GET /me/home`, `POST /employees/:id/exit`
- `GET|POST /fee-heads`, `GET|POST /fee-structures`, `PUT /fee-structures/:id`, `POST /fee-structures/:id/{submit,simulate}`, `GET|POST /fee-overrides`, `POST /fee-overrides/:id/end`
- `GET|POST /scholarship-schemes`, `GET|POST /scholarship-awards`, `POST /scholarship-awards/:id/revoke`
- `POST /invoice-runs`, `POST /invoice-runs/:id/approve`, `GET|POST /invoices`, `GET /invoices/:id`, `POST /invoices/:id/cancel`, `POST /late-fee-rules`, `POST /late-fee-runs`
- `GET /payments`, `POST /payments/counter`, `GET /payments/:id/receipt`, `GET /payments/:id/receipt.pdf`, `POST /payments/:id/{clear,bounce,reverse}`, `GET /students/:id/fee-statement`, `GET|POST /cash-closings`, `POST /cash-closings/:id/verify`
- `GET /me/fees`, `POST /me/payments/online-orders`, `POST /me/payments/online-confirmations`, `GET /me/receipts/:id/pdf`, `POST /webhooks/razorpay`, `POST /settlements`
- `GET|POST /refunds`, `POST /refunds/:id/complete`, `GET|POST /expenses`, `POST /expenses/:id/{submit,pay}`, `GET|POST /expense-categories`, `PUT /budgets`
- `GET|POST /ledger-accounts`, `GET /journal-entries`, `POST /journal-vouchers`, `POST /period-locks`, `GET|POST /bank-statement-lines`, `POST /bank-statement-lines/rematch`, `POST /bank-statement-lines/:id/resolve`
- `GET /reports/{trial-balance,income-expenditure,balance-sheet,month-end-checks,budget-utilisation,defaulters,defaulters.csv}`, `GET /dashboards/admin`
- `GET /me/approvals`, `POST /approval-requests/:id/decisions`, `POST /approval-delegations`, `GET /reminder-rules`, `PUT /reminder-rules/:key`, `GET /reminder-rules/:key/dry-run`
- `GET|POST /students`, `GET|PATCH /students/:id`, `POST /sections/allocations`, `POST /students/:id/section-change`, `POST /students/:id/status-changes`, `POST /students/:id/guardians`, `DELETE /students/:id/guardians/:guardianId`
- `GET|POST /period-templates`, `GET|POST /timetables`, `GET /timetables/:id/{lessons,problems}`, `POST /timetables/:id/submit`, `GET /me/timetable`, `GET /me/children/:id/timetable`
- `GET|POST /substitutions`, `POST /substitutions/cancel`, `GET /substitutions/:id/suggestions`, `POST /substitutions/:id/{assign,respond}`, `GET /me/substitutions`
- `GET|POST /class-subjects`, `GET|POST /grading-schemes`, `PUT /academic-years/:id/grading-scheme`, `GET|POST /exams`, `POST /exams/:id/{papers,transitions}`, `GET /exams/:id/completion`, `GET /me/marks-papers`, `GET|PUT /exam-papers/:id/marks`, `POST /marks/:id/moderate`
- `GET /report-cards`, `POST /report-cards/{compute,submit,publish}`, `PUT /report-cards/:id/remarks`, `POST /report-cards/:id/revoke`, `GET /report-cards/:id/pdf`, `GET /me/report-cards`, `GET /me/report-cards/:id/pdf`, `GET /public/verify/:code`
- `GET /me/teaching`, `GET|POST /homework`, `POST /homework/:id/{publish,close,tick}`, `GET /homework/:id/matrix`, `POST /homework-submissions/:id/{evaluate,return}`, `GET /me/homework`, `POST /me/homework/:id/submissions`
- `GET|POST /study-materials`, `POST /study-materials/:id/publish`, `GET /me/study-materials`, `GET /analytics/attention-list`
- `GET|POST /promotion-runs`, `GET /promotion-runs/:id`, `PUT /promotion-runs/:id/items/:itemId`, `POST /promotion-runs/:id/{submit,execute}`, `POST /academic-years/rollover`
- `GET|POST /events`, `POST /events/:id/{publish,cancel}`, `GET /me/calendar`, `POST|DELETE /me/calendar-feed`, `GET /public/calendar-feed/:token`
- `GET|POST /certificates`, `POST /certificates/:id/{issue,revoke}`, `GET /certificates/:id/pdf`, `GET /me/certificates`, `GET /me/certificates/:id/pdf`
- `GET|POST /school-documents`, `GET /school-documents/:id`, `POST /school-documents/:id/{versions,submit}`
- `POST /sync/operations`, `POST /devices`, `DELETE /devices/:id`, `GET /mobile/min-version`

## Frontend pages implemented

`apps/web` (Next.js 16): `/login` (password + MFA challenge), `/setup-mfa`, `/accept-invite`, `/forgot-password`, `/reset-password`, `/app`, `/app/account`, `/app/admin/users`, `/app/admin/roles`, `/app/admin/audit`, `/app/admin/school`, `/app/admin/settings`, `/app/academics`, `/app/students`, `/app/students/[id]`, `/app/staff`, `/app/attendance`, `/app/calendar`, `/app/admissions`, `/app/admissions/[id]`, `/app/announcements`, `/app/facilities`, `/app/notifications`, `/portal` (parents, including fees and receipts), `/enquire` (public), `/app/approvals`, `/app/fees`, `/app/invoices`, `/app/payments`, `/app/payments/[id]` (receipt), `/app/expenses`, `/app/accounts`, `/app/accounts/bank`, `/app/timetable`, `/app/homework`, `/app/exams`, `/app/report-cards`, `/app/promotion`, `/app/events`, `/app/certificates`, `/app/circulars`, `/verify/[token]` (public). The portal also shows homework, report cards, timetable, study material, certificates and the calendar.

## Tests

| Suite | Passing | Failing | Last run |
|---|---|---|---|
| API unit | 1 | 0 | 16 Dec 2026 |
| API integration (PostgreSQL 18 + Valkey 8 + S3) | 1,098 | 0 | 17 Dec 2026 |
| End-to-end (Playwright, real API + web + PostgreSQL; axe on the main screens of all phases) | 66 | 0 | 17 Dec 2026 |

Run: `pnpm --filter @erp/api test`, `pnpm --filter @erp/api test:integration`, then `pnpm build` and `pnpm --filter @erp/web test:e2e`. Integration and e2e need Docker. Locally e2e uses the installed Microsoft Edge; CI uses Chromium.

## Phase 0 verification

| Deliverable / exit criterion | Result |
|---|---|
| Monorepo, Next.js, NestJS, PostgreSQL + Prisma, shared contracts | Built, typecheck clean |
| Redis-compatible queue (BullMQ) with worker | Built; integration test runs a real worker against Valkey |
| Auth, sessions, RBAC, audit log, document storage | Built; covered by integration tests |
| A route without a permission fails CI | Enforced by the route-enumeration test in `rbac.test.ts`, which CI runs |
| GitHub Actions CI | Written (`.github/workflows/ci.yml`). **Never executed on GitHub**: this folder is not a git repository yet |
| AWS staging architecture | Specified in `infra/aws/staging.md`; both images build locally. **Not provisioned or deployed** |
| An admin signs in with MFA on staging | **Not met** (no staging). Passes end to end locally |
| A restore drill has passed once | **Not met** (needs AWS) |
| Lint / module-boundary rules | ESLint with import-boundary rules (`eslint.config.mjs`), clean, run in CI |

## Security issues

Open:

- Student search from the screens is now sent in the request body (`POST /students/search`). `GET /students?q=` still exists for API clients; access logs on staging should still redact query strings.
- The public enquiry form is protected by a per-address rate limit and a honeypot field only. Add a CAPTCHA or equivalent before it is linked from the public website.

Fixed during development:

- A stolen password gave unlimited guesses at the two-step code, because each new challenge reset the count. Attempts are now limited per person.
- Custom roles with admin-level permissions needed neither MFA nor a second approver. Both are now derived from the role's permissions.
- Outgoing message bodies (which contain reset links) were printed to logs on staging. Printing is now development-only.
- HR could record their own attendance, which feeds their own pay; a librarian could set what a late book is invoiced at. Both closed.

- A teacher covering an absent colleague gets access to that class's register for that date only; tested for the day after in `timetable.test.ts`.
- Public document verification returns initials, document type and date only, and is rate limited.
- Push notifications appear on a locked phone, so their text says only that a message is waiting; regression test in `mobile.test.ts`.

- A person who raised a money request could delegate their approval authority to a colleague, who could then approve it for them. Authority delegated by the requester no longer counts; regression tests in `finance-safety.test.ts`.
- An online payment whose webhook never arrived would have left money at the gateway with nothing in the books and nothing visible to the office. A sweep now completes or expires stale checkouts and flags any it cannot book; tests in `finance-safety.test.ts`.
- Online payments could be reversed as if they were typing mistakes, reopening the invoice while the school kept the money. They now require a refund.
- The permission guard originally ignored grant scope, so `students.read` at scope `OWN` would have opened school-wide endpoints. It now admits only `ALL` unless a route opts in; regression test in `students.test.ts`.
- Only submitted attendance registers locked, so a teacher could backfill a never-taken register from months earlier. Untaken registers now close after the same window; regression tests in `attendance-history.test.ts`.
- A failing SMS or email provider would have made OTP requests error only for registered numbers, revealing which accounts exist. Provider failures are now logged and the response is identical; regression test in `notifications.test.ts`.
- GHSA-7589-6fvf-x4pw (`effect` < 3.22.1, via Prisma): pinned with a pnpm override.

## External integrations awaiting credentials

| Integration | Needed for | State |
|---|---|---|
| AWS account | Staging deploy, S3, restore drill | Not provided |
| Resend API key + verified domain | Real email (invitations, password resets, announcements) | Adapter built and tested against a local stub. No key provided, so no real email has been sent. Production refuses to start without `RESEND_API_KEY` and `EMAIL_FROM` |
| SMS provider + DLT registration (OD-04) | **Absence alerts to parents**, parent OTP login | Not provided. In production, SMS deliveries are recorded as `CHANNEL_NOT_CONFIGURED` and not sent |
| Razorpay test/live keys | Online fee payment | Built and tested against a stub server. No keys provided, so it has never talked to Razorpay; the hosted checkout window is untested. Switched off until all three keys are set |
| Firebase project + APNs key | Phase 3 push | Not provided. Sending is built behind the messenger adapter and tested with the test adapter only; no FCM adapter has been written |
| GPS source (OD-09), biometric/RFID hardware (OD-08) | Phases 5 and 7 | Not selected |
| AI provider (OD-07) | Phase 7 | Not selected |

## Remaining blockers

- "An admin signs in with MFA **on staging**" needs an AWS account. The restore drill has passed locally (see [runbooks/backup-and-restore.md](runbooks/backup-and-restore.md)); it has not been run against hosted infrastructure.
- The mobile app needs test devices, a Firebase project and Apple Developer and Google Play accounts (OD-19).
- The code is in Git with a remote at github.com/abraj12/school-erp (public).

## Documentation changes made during implementation

- 16 Dec 2026, readiness audit: doc 09 gained `auth_tokens`, `users.must_change_password`, `sessions.mfa_verified_at`, `user_mfa_factors.last_used_step`, `user_roles.status`/`approved_by`, file ownership columns, `payments.payer_guardian_id`/`intended_invoice_ids`, `invoice_lines.voided`; doc 11 clarified C-35 and C-39 (cheque receipts); doc 06 completed the invoice and payment state machines.
- 16 Dec 2026, Phase 1 build: implementation differs from doc 09 in three recorded places: `calendar_events.kind` has an extra value `WORKING_DAY` (compensatory days, required by M072), `attendance_registers.voided_at` (holiday declared after attendance was taken), and `application_documents.file_id` is nullable (office verifies a paper original).

- 16 Dec 2026, Phase 3 build: `school_document_versions.file_id` is nullable and versions carry a text `body`, so circulars can be written in the app without an upload.

## Editing student and guardian details

Students can be edited from their page (name, date of birth, gender), as can each linked guardian (name, relation, contact details, primary contact, pickup, fee payer). Staff cannot change the email or mobile number of a guardian who has an account, because those are sign-in and password-reset details; the exception is an unaccepted parent invitation, whose address can be corrected and re-invited.

Known gaps: there is no verified flow for a parent with an account to change their own email or mobile number.

## Student and staff document uploads

Office staff upload student documents from the student's page (`student_documents.manage`; Principal and Vice Principal can read, teachers cannot see them) and HR uploads staff documents from Staff admin (`staff_documents.manage`). PDF, JPEG, PNG and WebP. A file can be attached only by its uploader and only once, and cannot be downloaded or verified until the virus check passes. The end-to-end tests run against SeaweedFS and a stand-in that speaks the ClamAV protocol.

To switch this on in a real deployment:
- Create the `erp-files` and `erp-quarantine` buckets (private), with a CORS rule on the quarantine bucket allowing `PUT` with `Content-Type` from the app's origin.
- Run ClamAV and set `CLAMAV_HOST`. Without a scanner, uploads stay at "Checking for viruses". **This has not been run against a real clamd or real AWS S3 yet.**
- Run `node dist/seed-roles.js` so existing roles get the new permissions.

Known gaps: a document attached to the wrong person can be rejected but not deleted; staff cannot see their own documents; parents cannot upload.

## Automatic bus and hostel fees

A fee structure line whose fee head is of kind Transport is charged only to children with a bus seat in that month, and one of kind Hostel only to children checked in to the hostel. There is no `fee_assignments` table: the invoice run reads seats and hostel stays directly. Lines marked pro-rated are charged by days of use.

Stops can have their own fare (Fee set-up, "Bus fares by stop"): a Transport fee head chosen for a stop is charged only to children from its stops, by the morning stop where a child has two. The invoice preview names children who use a service and would not be charged for it. Changing a stop's fare needs the Principal's approval. A seat is ended from Transport, "Children on it", with a last day of today or later.

To deploy: run the migration `20261217100000_transport_fares`. **Behaviour change:** a Transport or Hostel line in an existing fee structure used to be charged to the whole class.

Known gaps: ending a seat or a stay after the month was invoiced does not credit the invoice (the accountant cancels and reissues); one hostel fare for all hostels; mess fees are not linked to meal plans; no caution deposits; the fee-structure simulator still counts the whole class for these lines.

## Student photos

A photo can be uploaded on the student's profile (`students.update`) and is seen by anyone with `students.read`. It goes through the same virus check as documents; a replacement is shown only once it has passed. It is served by the API as a 320x400 JPEG and printed on the student's ID card. Removing it deletes the stored files.

To deploy: nothing beyond what document uploads already need (S3 and ClamAV). No migration.

Known gaps: one student at a time (no bulk upload for a class); parents and teachers do not see the photo; no staff photos; no cropping on screen (the crop keeps the top of the picture).
