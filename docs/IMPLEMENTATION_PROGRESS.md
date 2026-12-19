# Implementation Progress

Living record of what is actually built and verified. Update after every milestone. A module is **Done** only when its backend, frontend, permissions and tests are in place and passing.

## Resume here

- **Where it stands (19 Dec 2026):** every phase, 0 to 7, has been built and tested, and the code is on GitHub with CI green on the latest commit. **No phase is complete against its full launch scope.** The per-module audit is in [MODULE_AUDIT.md](MODULE_AUDIT.md): of 100 modules, 68 are Done, 31 are Partial and 1 is Not built (SMS, which needs a provider). Seven of the eight module phases (0 to 6) each have at least one Partial module. Done means built and tested against test adapters, not verified against real money, email, devices or a phone.
- **The phone app (M043)** exists as a first version in `apps/mobile` with a tested sync engine in `packages/mobile-sync` and `GET /mobile/bootstrap` and `POST /sync/operations` on the server. It type-checks and bundles for Android; **it has never been run on a phone or emulator**. See `apps/mobile/README.md`.
- **Last checks:** CI on GitHub passed on commit 910fdcf (lint, type check, unit tests, the sync engine tests, all API integration tests in four parts, 93 browser tests, the phone-app type check and Android bundle, dependency audit). The count of API integration tests was not recounted for this update.
- **Next tasks, in order:**
  1. Close the Partial modules in [MODULE_AUDIT.md](MODULE_AUDIT.md), starting with those that block daily use: M004 clone, M005 streams, M006 electives, M013 timetable editing, M019 manual grading, M051 lifecycle events, M100 health page.
  2. Run the phone app on a real phone or emulator with a development build; build the parent, student and principal screens.
  3. Things that need the school or an outside party: see "Needs something from outside the code" in [MODULE_AUDIT.md](MODULE_AUDIT.md), [REMAINING_WORK.md](REMAINING_WORK.md) and [LAUNCH_STATUS.md](LAUNCH_STATUS.md).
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

Counts are modules by the phase in which doc 03 first ships them. Detail for every module is in [MODULE_AUDIT.md](MODULE_AUDIT.md).

| Phase | Modules | Done | Partial | Not built | Notes |
|---|---|---|---|---|---|
| 0 Foundation | 8 | 6 | 2 | 0 | Staging sign-in, real backups and restore drills need AWS |
| 1 Core records and daily basics | 20 | 14 | 5 | 1 | SMS provider missing; clone year, streams, electives not built |
| 2 Money | 10 | 8 | 2 | 0 | Never run against Razorpay; accountant's review pending |
| 3 Academics and mobile | 11 | 7 | 4 | 0 | Phone app is a first version, never run on a phone |
| 4 Staff and campus operations | 18 | 14 | 4 | 0 | Payroll needs the school's statutory figures |
| 5 Residential and transport | 14 | 9 | 5 | 0 | No GPS-unit feed; today board and bed map not built |
| 6 Engagement and learning | 13 | 4 | 9 | 0 | Most gaps are here: units, manual grading, website builder, alumni, WhatsApp provider |
| 7 Hardware and intelligence | 6 | 6 | 0 | 0 | Built against simulated devices; no real device and no AI provider |
| 8 Hardening | n/a | | | | Local restore drill, secret scan and accessibility checks done; the rest needs the school, hosting or an outside firm: [LAUNCH_STATUS.md](LAUNCH_STATUS.md) |

## Data import

Students (with up to two guardians each) and staff can be imported from .xlsx at `/app/admin/import` (`data.import`, School Administrator only). The file is checked first and goes in as one transaction or not at all; admission numbers and staff codes are the keys, so a re-upload skips existing people. No messages are sent and no logins, portal access or pickup permission are created. Not covered: fee balances, attendance history, marks, roll numbers, .xls or .csv files. Tested by `data-import.test.ts` and two end-to-end tests; **not yet tried with a file from the school's real records**.

## Database migrations

> Written as of 17 December 2026 and **not updated** for the work since. The code is the source of truth: `prisma/migrations`, the controllers under `apps/api/src/modules`, and `apps/web/src/app`.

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

> Written as of 17 December 2026 and **not updated** for the work since. The code is the source of truth: `prisma/migrations`, the controllers under `apps/api/src/modules`, and `apps/web/src/app`.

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

> Written as of 17 December 2026 and **not updated** for the work since. The code is the source of truth: `prisma/migrations`, the controllers under `apps/api/src/modules`, and `apps/web/src/app`.

`apps/web` (Next.js 16): `/login` (password + MFA challenge), `/setup-mfa`, `/accept-invite`, `/forgot-password`, `/reset-password`, `/app`, `/app/account`, `/app/admin/users`, `/app/admin/roles`, `/app/admin/audit`, `/app/admin/school`, `/app/admin/settings`, `/app/academics`, `/app/students`, `/app/students/[id]`, `/app/staff`, `/app/attendance`, `/app/calendar`, `/app/admissions`, `/app/admissions/[id]`, `/app/announcements`, `/app/facilities`, `/app/notifications`, `/portal` (parents, including fees and receipts), `/enquire` (public), `/app/approvals`, `/app/fees`, `/app/invoices`, `/app/payments`, `/app/payments/[id]` (receipt), `/app/expenses`, `/app/accounts`, `/app/accounts/bank`, `/app/timetable`, `/app/homework`, `/app/exams`, `/app/report-cards`, `/app/promotion`, `/app/events`, `/app/certificates`, `/app/circulars`, `/verify/[token]` (public). The portal also shows homework, report cards, timetable, study material, certificates and the calendar.

## Tests

| Suite | Passing | Failing | Last run |
|---|---|---|---|
| API unit | 1 | 0 | 16 Dec 2026 |
| Phone sync engine (`packages/mobile-sync`) | 30 | 0 | 19 Dec 2026 |
| API integration (PostgreSQL 18 + Valkey 8 + S3), run in four parts in CI | all passing in CI (not recounted) | 0 | 19 Dec 2026, CI on 910fdcf |
| End-to-end (Playwright, real API + web + PostgreSQL; axe on the main screens of all phases) | 93 | 0 | 19 Dec 2026 |

Run: `pnpm --filter @erp/api test`, `pnpm --filter @erp/api test:integration`, then `pnpm build` and `pnpm --filter @erp/web test:e2e`. Integration and e2e need Docker. Locally e2e uses the installed Microsoft Edge; CI uses Chromium.

## Phase 0 verification

| Deliverable / exit criterion | Result |
|---|---|
| Monorepo, Next.js, NestJS, PostgreSQL + Prisma, shared contracts | Built, typecheck clean |
| Redis-compatible queue (BullMQ) with worker | Built; integration test runs a real worker against Valkey |
| Auth, sessions, RBAC, audit log, document storage | Built; covered by integration tests |
| A route without a permission fails CI | Enforced by the route-enumeration test in `rbac.test.ts`, which CI runs |
| GitHub Actions CI | Runs on every push (`.github/workflows/ci.yml`) and is green on the latest commit |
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
