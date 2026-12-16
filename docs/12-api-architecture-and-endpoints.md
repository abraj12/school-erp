# 12. API Architecture and Endpoint Documentation

NestJS 12 REST API, described by OpenAPI (generated with `@nestjs/swagger`). This document fixes conventions and lists the endpoint surface; request and response schemas are authored in `packages/contracts` during implementation and published through OpenAPI.

## 1. Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` |
| Format | JSON, `camelCase` fields, UTF-8 |
| Ids | UUIDv7 strings |
| Money | Integer paise in fields suffixed `Paise`, e.g. `"amountPaise": 125000` |
| Instants | ISO 8601 UTC, fields suffixed `At` |
| Calendar dates | `YYYY-MM-DD`, fields suffixed `On` or named `date` |
| Pagination | Cursor: `?limit=25&cursor=...`; response `{ "items": [], "nextCursor": "..." }`; max limit 100 |
| Filtering and sorting | Allow-listed query params; `?sort=-dueOn` |
| State changes | `POST /{resource}/{id}/transitions` with `{ "to": "...", "reason": "..." }` where the resource has a state machine |
| Idempotency | `Idempotency-Key: <uuid>` required on money, stock, numbered-document and message-sending POSTs; response replayed for 24 h |
| Concurrency | `PATCH` carries `updatedAt`; mismatch → `409 STALE_RECORD` |
| Versioning | Additive changes within `v1`; breaking changes get `v2`. The mobile app's minimum supported version is served by `GET /mobile/min-version` |
| Docs UI | Swagger UI at `/api/docs` in non-production; disabled in production |

## 2. Authentication

| Client | Credential |
|---|---|
| Web | `HttpOnly`, `Secure`, `SameSite=Lax` session cookie + CSRF token header on unsafe methods |
| Mobile | `Authorization: Bearer <opaque session token>` |
| Gate / bus device | Device token + staff session opened with PIN |
| Readers, GPS units, backup jobs | Scoped API key on `/ingest/*` only, IP allow-list where possible |
| Providers | Signature verification on `/webhooks/*` |
| Anonymous | Only `/public/*` and `/health/*` |

## 3. Errors

```json
{
  "error": {
    "code": "SEATS_EXHAUSTED",
    "message": "No seats remain in Class VI for 2027-28.",
    "details": [{ "field": "classId", "issue": "no_capacity" }],
    "requestId": "0199f3c2-..."
  }
}
```

| Status | Meaning |
|---|---|
| 400 | Malformed request or invalid signature |
| 401 | Not authenticated |
| 403 | Authenticated, lacks the permission entirely |
| 404 | Does not exist **or is outside the caller's scope** |
| 409 | State conflict: `STALE_RECORD`, `INVALID_STATE_TRANSITION`, `BED_TAKEN`, `SEATS_EXHAUSTED` |
| 422 | Valid shape, violates a business rule: `DEADLINE_PASSED`, `CONSENT_REQUIRED`, `PERIOD_LOCKED` |
| 429 | Rate limited, with `Retry-After` |
| 503 | Dependency unavailable, retryable |

## 4. Rate limits

Enforced with `@nestjs/throttler` using a Redis store, plus AWS WAF in front.

| Bucket | Limit (default) |
|---|---|
| `POST /auth/login` | 5 per 15 min per identifier; 20 per 15 min per IP |
| `POST /auth/otp/request` | 3 per 15 min per number; 10 per day |
| `/public/*` writes | 10 per hour per IP |
| `/public/certificates/verify/*` | 30 per hour per IP |
| Authenticated reads | 300 per min per session |
| Authenticated writes | 120 per min per session |
| Exports | 10 per hour per user |
| `/ingest/vehicle-positions` | 12 per min per vehicle |
| `/webhooks/*` | Not throttled by count; signature-checked, body size capped at 1 MB |

Carrier NAT puts many parents behind one IP, so per-IP limits on authenticated traffic are deliberately not used.

## 5. Endpoint catalogue

Permission column shows the primary permission; scope is applied per [04](04-user-roles-and-permission-matrix.md). `CRUD /x` means `GET /x`, `POST /x`, `GET /x/{id}`, `PATCH /x/{id}` and, where the module allows it, `DELETE /x/{id}`, with permissions `x.read`, `x.create`, `x.update`, `x.delete`.

### Identity and platform

| Endpoint | Permission | Module |
|---|---|---|
| `POST /auth/login`, `/auth/otp/request`, `/auth/otp/verify`, `/auth/mfa/verify`, `/auth/password/reset` | anonymous | M095 |
| `POST /auth/logout`, `GET\|DELETE /me/sessions`, `POST /me/mfa/totp`, `GET /me` | authenticated | M095 |
| `CRUD /users`, `POST /users/{id}/roles`, `DELETE /users/{id}/roles/{roleId}` | `users.*`, `roles.assign` | M010 |
| `CRUD /roles`, `PUT /roles/{id}/permissions`, `GET /permissions`, `GET /access/explain`, `GET /access/review` | `roles.*` | M010 |
| `GET\|PATCH /school-profile`, `GET\|PUT /number-sequences/{key}` | `school_profile.*` | M092 |
| `GET /settings`, `PUT /settings/{key}`, `GET\|PUT /feature-flags/{key}`, `GET /system/health` | `settings.*` | M100 |
| `GET\|PATCH /integrations/{provider}`, `POST /integrations/{provider}/test`, `GET /webhook-events`, `POST /webhook-events/{id}/replay`, `CRUD /api-clients` | `integrations.manage` | M096 |
| `GET /audit-events`, `POST /audit-events/exports`, `GET /audit/integrity` | `audit.read`, `audit.export` | M094 |
| `GET /system/backups` | `system.backups.read` | M097 |
| `POST /files/upload-intents`, `POST /files/{id}/complete`, `GET /files/{id}/download-url` | follows owning record | M098 |
| `POST /devices`, `DELETE /devices/{id}` | `devices.*` or own | M043 |

### People and admissions

| Endpoint | Permission | Module |
|---|---|---|
| `GET /students`, `GET\|PATCH /students/{id}`, `GET /students/{id}/enrollments` | `students.read`, `students.update` | M001 |
| `POST /students/{id}/section-change`, `POST /students/{id}/status-changes`, `GET /students/{id}/exit-clearance` | `enrollments.section_change`, `students.status.change` | M001 |
| `POST /students/imports`, `POST /students/exports` | `students.import`, `students.export` | M001 |
| `GET\|POST /guardians`, `GET\|PATCH /guardians/{id}`, `POST\|PATCH\|DELETE /students/{id}/guardians/{guardianId}`, `POST /guardians/{id}/invite` | `guardians.*` | M003 |
| `GET\|POST /me/consents` | own | M003 |
| `GET\|POST /enquiries`, `PATCH /enquiries/{id}`, `POST /enquiries/{id}/followups`, `POST /enquiries/{id}/convert` | `enquiries.*` | M070 |
| `CRUD /admission-cycles`, `PUT /admission-cycles/{id}/seats` | `admission_cycles.*` | M002 |
| `GET /applications`, `POST /applications/{id}/transitions`, `POST /applications/{id}/assessments`, `POST /applications/{id}/register` | `applications.*`, `students.register` | M002 |
| `POST /public/enquiries`, `POST /public/applications`, `GET /public/applications/{token}` | anonymous / token | M070, M002 |
| `GET /alumni`, `PATCH /alumni/{id}`, `POST /public/alumni/otp`, `PATCH /public/alumni/me` | `alumni.*` / OTP | M075 |

### Academic structure and attendance

| Endpoint | Permission | Module |
|---|---|---|
| `GET\|POST /academic-years`, `POST /academic-years/{id}/clone`, `POST /academic-years/{id}/transitions`, `GET /academic-years/{id}/close-checklist` | `academic_years.*` | M004 |
| `POST /promotion-runs`, `PATCH /promotion-runs/{id}/items`, `POST /promotion-runs/{id}/approve`, `POST /promotion-runs/{id}/execute` | `promotion_runs.*` | M004 |
| `GET\|PUT /academic-years/{id}/session-config`, `CRUD /academic-years/{id}/terms`, `CRUD /grading-schemes` | `session_config.*` | M093 |
| `CRUD /classes`, `CRUD /streams`, `CRUD /sections`, `POST /sections/allocation-proposals`, `POST /sections/allocations`, `GET /sections/{id}/students` | `sections.*`, `enrollments.create` | M005 |
| `CRUD /subjects`, `GET\|PUT /classes/{id}/subjects`, `PUT /enrollments/{id}/electives` | `subjects.*` | M006 |
| `CRUD /departments`, `PUT /departments/{id}/head`, `GET /departments/{id}/summary` | `departments.*` | M009 |
| `GET\|POST /teaching-assignments`, `POST /teaching-assignments/{id}/end`, `GET /staff/directory`, `GET /staff/{id}/workload` | `teaching_assignments.*` | M008 |
| `GET /attendance/registers`, `PUT /attendance/registers/{id}/records`, `POST /attendance/registers/{id}/submit` | `attendance.read`, `attendance.mark` | M007 |
| `POST /attendance/records/{id}/corrections` | `attendance.correct` | M007 |
| `GET\|POST /students/{id}/leave-requests`, `GET /students/{id}/attendance` | `student_leave.*`, `attendance.read` | M007 |
| `GET\|POST /holidays`, `DELETE /holidays/{id}`, `GET /working-days`, `POST /holidays/emergency-closure` | `holidays.*` | M072 |

### Timetable and learning

| Endpoint | Permission | Module |
|---|---|---|
| `CRUD /period-templates`, `CRUD /timetables`, `POST /timetables/{id}/validate`, `POST /timetables/{id}/publish`, `POST /timetables/{id}/autofill` | `timetables.*` | M013 |
| `GET /substitutions`, `GET /substitutions/{id}/suggestions`, `POST /substitutions/{id}/assign`, `POST /substitutions/{id}/respond` | `substitutions.*` | M013 |
| `CRUD /homework`, `POST /homework/{id}/publish`, `GET /sections/{id}/homework-matrix` | `homework.manage` | M014 |
| `POST /homework/{id}/submissions`, `POST /submissions/{id}/evaluate`, `POST /submissions/{id}/return` | `homework.submit`, `homework.evaluate` | M014 |
| `CRUD /courses`, `CRUD /courses/{id}/units`, `CRUD /units/{id}/lessons`, `POST /lessons/{id}/complete`, `GET /courses/{id}/progress`, `POST /courses/{id}/clone` | `courses.*` | M015 |
| `CRUD /online-sessions`, `POST /online-sessions/{id}/cancel`, `POST /online-sessions/{id}/join`, `GET /online-sessions/{id}/participants` | `online_sessions.*` | M016 |
| `CRUD /study-materials`, `POST /study-materials/{id}/publish`, `GET /me/study-materials` | `study_materials.*` | M017 |
| `CRUD /questions`, `POST /questions/{id}/approve`, `POST /questions/{id}/retire`, `POST /questions/imports`, `POST /question-papers/render` | `questions.*` | M018 |
| `CRUD /assessments`, `POST /assessments/{id}/publish`, `POST /assessments/{id}/release`, `GET /assessments/{id}/analysis` | `assessments.manage` | M019 |
| `POST /assessments/{id}/attempts`, `PUT /attempts/{id}/answers/{questionId}`, `POST /attempts/{id}/submit`, `POST /attempts/{id}/grades` | `assessments.attempt`, `assessments.grade` | M019 |
| `CRUD /labs`, `GET\|POST /lab-bookings`, `POST /lab-bookings/{id}/cancel`, `GET\|POST /labs/{id}/incidents` | `labs.*` | M040 |

### Exams, results, certificates

| Endpoint | Permission | Module |
|---|---|---|
| `CRUD /exams`, `CRUD /exams/{id}/papers`, `POST /exams/{id}/transitions`, `GET /exams/{id}/completion` | `exams.manage` | M011 |
| `POST /exam-papers/{id}/seating`, `GET /exams/{id}/admit-cards` | `exams.manage` | M011 |
| `GET\|PUT /exam-papers/{id}/marks` | `marks.enter`, `marks.moderate` | M011 |
| `POST /results/compute`, `PUT /report-cards/{id}/remarks`, `POST /report-cards/{id}/approve`, `POST /report-cards/publish`, `POST /report-cards/{id}/revoke` | `report_cards.*` | M012 |
| `GET /students/{id}/report-cards`, `GET /report-cards/{id}/pdf` | `report_cards.read` | M012 |
| `GET /analytics/students/{id}`, `/analytics/sections/{id}`, `/analytics/classes/{id}`, `/analytics/attention-list` | `analytics.academic.read` | M020 |
| `GET\|POST /achievements`, `POST /achievements/{id}/decision`, `GET /students/{id}/achievements` | `achievements.*` | M074 |
| `CRUD /certificate-templates`, `GET\|POST /certificates`, `POST /certificates/{id}/transitions` | `certificates.*` | M076 |
| `GET /public/certificates/verify/{code}`, `GET /public/achievements` | anonymous | M076, M074 |

### Finance

| Endpoint | Permission | Module |
|---|---|---|
| `CRUD /fee-heads`, `CRUD /fee-structures`, `POST /fee-structures/{id}/simulate`, `POST /fee-structures/{id}/approve`, `CRUD /late-fee-rules`, `GET\|POST /students/{id}/fee-assignments` | `fee_structures.*` | M090 |
| `POST /invoice-runs`, `POST /invoice-runs/{id}/approve` | `invoices.generate` | M021 |
| `GET\|POST /invoices`, `POST /invoices/{id}/cancel`, `GET /students/{id}/fee-statement` | `invoices.*` | M021 |
| `POST /payments/online-orders`, `POST /payments/online-confirmations` | `payments.online.create` | M022 |
| `POST /webhooks/razorpay` | provider signature | M022 |
| `POST /payments/counter`, `POST /payments/{id}/bounce`, `POST /payments/{id}/reverse`, `GET /payments/{id}/receipt` | `payments.*` | M022 |
| `POST /refunds`, `POST /refunds/{id}/decision` | `refunds.create`, `refunds.approve` | M022 |
| `GET\|POST /reconciliation`, `POST /cash-closings`, `POST /cash-closings/{id}/verify` | `reconciliation.manage`, `cash_closings.*` | M022 |
| `CRUD /ledger-accounts`, `GET\|POST /journal-entries`, `POST /journal-entries/{id}/reverse`, `POST /period-locks`, `POST /accounts/exports` | `ledger.*` | M023 |
| `GET /reports/trial-balance`, `/reports/income-expenditure`, `/reports/balance-sheet` | `ledger.read` | M023 |
| `CRUD /expenses`, `POST /expenses/{id}/submit`, `POST /expenses/{id}/decision`, `POST /expenses/{id}/pay`, `CRUD /budgets` | `expenses.*`, `budgets.*` | M024 |
| `CRUD /scholarship-schemes`, `GET\|POST /scholarship-awards`, `POST /scholarship-awards/{id}/decision`, `POST /scholarship-awards/{id}/revoke` | `scholarships.*` | M026 |
| `POST /hostel-admissions/{id}/deposit-settlement`, `GET /reports/hostel-dues` | `deposits.settle` | M063 |

### Procurement and assets

| Endpoint | Permission | Module |
|---|---|---|
| `CRUD /vendors`, `POST /vendors/{id}/block`, `POST /vendors/{id}/unblock`, `GET /vendors/{id}/ledger` | `vendors.*` | M027 |
| `CRUD /purchase-requisitions`, `CRUD /purchase-orders`, `POST /purchase-orders/{id}/transitions`, `POST /purchase-orders/{id}/goods-receipts`, `POST /purchase-orders/{id}/bill-match` | `purchase_*`, `goods_receipts.create` | M028 |
| `CRUD /inventory/items`, `GET /inventory/stock`, `POST /inventory/movements`, `GET\|POST /inventory/requests`, `POST /inventory/requests/{id}/issue`, `POST /inventory/counts` | `inventory.*` | M029 |
| `CRUD /assets`, `POST /assets/{id}/assign`, `POST /assets/{id}/return`, `POST /assets/{id}/dispose`, `GET /assets/{id}/history` | `assets.*` | M030 |

### HR

| Endpoint | Permission | Module |
|---|---|---|
| `GET\|POST /employees`, `GET\|PATCH /employees/{id}`, `POST /employees/{id}/events`, `GET /employees/{id}/exit-clearance`, `POST /employees/{id}/exit` | `employees.*` | M051 |
| `GET /staff-attendance`, `POST /me/staff-attendance/check-in`, `POST /me/staff-attendance/check-out`, `POST /staff-attendance/regularisations`, `POST /staff-attendance/months/{month}/lock` | `staff_attendance.*` | M052 |
| `CRUD /leave-types`, `GET\|POST /leave-requests`, `POST /leave-requests/{id}/decision`, `POST /leave-requests/{id}/cancel`, `GET /employees/{id}/leave-balances` | `leave.*` | M053 |
| `CRUD /job-openings`, `GET /job-applications`, `POST /job-applications/{id}/transitions`, `POST /job-applications/{id}/hire`, `POST /public/job-applications` | `recruitment.*` / anonymous | M054 |
| `CRUD /appraisal-cycles`, `GET\|PUT /appraisals/{id}/self`, `PUT /appraisals/{id}/review`, `POST /appraisals/{id}/acknowledge` | `appraisals.*` | M055 |
| `GET\|POST /persons/{id}/documents`, `POST /person-documents/{id}/verification` | `person_documents.*` | M056 |
| `POST /id-cards/batches`, `GET /id-cards`, `POST /id-cards/{id}/revoke` | `id_cards.*` | M057 |
| `GET\|POST /duty-rosters`, `DELETE /duty-rosters/{id}`, `POST /duty-rosters/{id}/swap-requests`, `GET /me/duties` | `duty_rosters.*` | M058 |
| `CRUD /salary-components`, `GET\|POST /employees/{id}/salary-structures`, `POST /payroll-runs`, `POST /payroll-runs/{id}/transitions`, `GET /payroll-runs/{id}/variance`, `GET /payroll-runs/{id}/bank-file`, `GET /me/payslips` | `payroll.*` / own | M025 |

### Campus, hostel, mess

| Endpoint | Permission | Module |
|---|---|---|
| `CRUD /buildings`, `CRUD /rooms`, `GET /rooms/{id}/usage`, `GET\|POST /facility-bookings`, `POST /facility-bookings/{id}/decision` | `facilities.*` | M089 |
| `GET\|POST /visits`, `POST /visits/{id}/transitions`, `GET /visits/on-campus`, `CRUD /visitors`, `POST /visitors/{id}/block` | `visits.*` | M035, M065 |
| `GET\|POST /gate-passes`, `POST /gate-passes/{id}/decision`, `POST /gate-passes/{id}/scan`, `GET /gate-passes/offline-manifest` | `gate_passes.*` | M036 |
| `GET\|POST /work-orders`, `POST /work-orders/{id}/transitions`, `POST /work-orders/{id}/events`, `CRUD /preventive-schedules`, `GET\|POST /rooms/{id}/inspections` | `work_orders.*` | M037, M067 |
| `GET\|POST /security/incidents`, `POST /security/incidents/{id}/transitions`, `POST /security/patrol-scans`, `POST /security/emergency-broadcasts` | `security.*` | M038 |
| `GET\|PUT /persons/{id}/health-profile`, `GET\|POST /persons/{id}/health-visits`, `GET /persons/{id}/emergency-summary`, `CRUD /health-screenings` | `health.*` | M039 |
| `GET /hostels`, `CRUD /hostels/{id}/rooms`, `CRUD /rooms/{id}/beds`, `GET /hostels/{id}/occupancy`, `GET /hostels/{id}/capacity`, `GET /hostels/{id}/today`, `GET /students/{id}/residency` | `hostels.*` | M032, M059 |
| `GET /hostels/{id}/bed-map`, `POST /bed-allocations`, `POST /bed-allocations/{id}/transfer`, `POST /bed-allocations/{id}/vacate` | `bed_allocations.manage` | M060 |
| `GET\|POST /hostel-admissions`, `POST /hostel-admissions/{id}/transitions`, `GET /hostel-admissions/{id}/checkout-clearance`, `GET\|POST /hostel-admissions/{id}/visitor-allowlist` | `hostel_admissions.*` | M061, M065 |
| `GET /hostels/{id}/roll-calls`, `PUT /roll-calls/{id}/records`, `POST /roll-calls/{id}/submit` | `roll_calls.*` | M062 |
| `GET\|POST /hostels/{id}/wardens`, `POST /warden-assignments/{id}/end`, `GET /hostels/{id}/coverage` | `wardens.*` | M068 |
| `CRUD /meal-venues`, `CRUD /menus`, `CRUD /menu-items`, `POST /canteen/sales`, `POST /canteen/sales/{id}/reverse`, `GET /students/{id}/wallet`, `PUT /students/{id}/wallet/limit` | `mess.*`, `canteen.*` | M034 |
| `GET /hostels/{id}/meal-headcount`, `POST /meal-attendance`, `CRUD /meal-subscriptions`, `POST /mess-rebate-runs` | `mess.*` | M064 |

### Transport and library

| Endpoint | Permission | Module |
|---|---|---|
| `CRUD /transport/vehicles`, `CRUD /transport/routes`, `CRUD /transport/trip-templates`, `GET\|POST /transport/allocations`, `POST /transport/allocations/{id}/end` | `transport.manage` | M031 |
| `GET /transport/trips`, `POST /transport/trips/{id}/transitions`, `GET /transport/trips/{id}/manifest`, `POST /transport/trips/{id}/boarding-events` | `trips.operate`, `boarding.record` | M031 |
| `POST /ingest/vehicle-positions`, `GET /transport/trips/{id}/position`, `GET /transport/trips/{id}/track` | API key or `trips.operate` / `vehicle_positions.read` | M085 |
| `CRUD /library/titles`, `CRUD /library/copies`, `CRUD /library/policies`, `POST /library/loans`, `POST /library/loans/{id}/return`, `POST /library/loans/{id}/renew`, `GET\|POST /library/reservations`, `GET /me/loans` | `library.*` / own | M033 |

### Communication, website, calendar

| Endpoint | Permission | Module |
|---|---|---|
| `GET /me/notifications`, `POST /me/notifications/read`, `GET\|PUT /me/notification-preferences` | own | M047 |
| `CRUD /notification-templates`, `POST /notification-templates/{id}/test`, `GET /notification-deliveries`, `GET\|DELETE /contact-suppressions` | `notifications.manage` | M044–M047 |
| `POST /webhooks/resend`, `GET\|POST /webhooks/whatsapp`, `POST /webhooks/sms/{provider}` | provider signature | M044–M046 |
| `CRUD /announcements`, `POST /announcements/audience-preview`, `POST /announcements/{id}/publish`, `POST /announcements/{id}/retract`, `POST /announcements/{id}/ack`, `GET /announcements/{id}/acks` | `announcements.*` | M048 |
| `GET\|POST /conversations`, `GET\|POST /conversations/{id}/messages`, `POST /messages/{id}/hide`, `POST /conversations/{id}/review` | `messages.*`, `conversations.review` | M049 |
| `CRUD /ptm-events`, `POST /ptm-slots/{id}/book`, `POST /ptm-slots/{id}/cancel` | `ptm.*` | M049 |
| `GET\|POST /tickets`, `POST /tickets/{id}/events`, `POST /tickets/{id}/transitions`, `POST /tickets/{id}/assign`, `POST /tickets/{id}/work-order`, `CRUD /ticket-categories` | `tickets.*` | M050, M066 |
| `CRUD /calendar-events`, `POST /calendar-events/{id}/publish`, `GET\|POST /calendar-events/{id}/registrations`, `GET /me/calendar`, `GET /public/calendar` | `calendar.*` | M071 |
| `CRUD /gallery/albums`, `POST /gallery/albums/{id}/items`, `POST /gallery/albums/{id}/publish`, `POST /gallery/items/{id}/takedown`, `GET /public/gallery` | `gallery.*` | M073 |
| `CRUD /site/pages`, `POST /site/pages/{id}/publish`, `GET /public/site/pages/{slug}`, `GET /public/site/feed`, `GET /public/school-profile` | `site.*` / anonymous | M069 |
| `CRUD /school-documents`, `POST /school-documents/{id}/versions`, `POST /school-documents/{id}/transitions` | `school_documents.*` | M077 |

### Portals, mobile, insight, automation

| Endpoint | Permission | Module |
|---|---|---|
| `GET /me/children`, `GET /me/home` | scope `linked`/`own` | M041 |
| `GET /me/teaching/today`, `/me/teaching/sections`, `/me/teaching/todo` | scope `assigned` | M042 |
| `GET /mobile/bootstrap`, `POST /sync/operations`, `GET /mobile/min-version` | authenticated / anonymous | M043 |
| `GET /me/approvals`, `POST /approval-requests/{id}/decisions`, `CRUD /approval-chains`, `CRUD /committees`, `CRUD /admin-tasks` | `approvals.*` | M088 |
| `GET /dashboards/admin`, `GET /dashboards/{role}`, `GET\|PUT /me/dashboard-preferences` | per widget | M091, M099 |
| `GET /reports`, `POST /reports/{key}/runs`, `GET /report-runs/{id}` | per definition | M099 |
| `CRUD /report-schedules`, `GET /report-runs`, `POST /report-schedules/{id}/run-now` | `report_schedules.*` | M086 |
| `CRUD /reminder-rules`, `POST /reminder-rules/{id}/dry-run`, `GET /reminder-dispatches` | `reminders.*` | M087 |
| `GET /ai/insights`, `POST /ai/insights/{id}/review`, `GET /ai/usage`, `POST /ai/leadership-digest`, `POST /ai/students/{id}/support-summary`, `POST /ai/sections/{id}/attendance-summary` | `ai.*` | M078–M080 |
| `GET /analytics/attendance/patterns`, `POST /analytics/attendance/patterns/{id}/dismiss` | `analytics.attendance.*` | M080 |
| `GET /analytics/fees/forecast`, `GET /analytics/fees/forecast-accuracy` | `analytics.fees.read` | M081 |
| `POST /ingest/punches`, `GET /device-punches/unknown`, `CRUD /credentials`, `POST /credentials/{id}/revoke` | API key / `credentials.*` | M082, M083 |
| `POST /qr/verify`, `POST /qr/tokens`, `POST /qr/tokens/{id}/revoke`, `POST /qr/labels` | per purpose | M084 |
| `POST /ingest/backup-runs` | API key | M097 |
| `GET /health/live`, `GET /health/ready` | anonymous, no data | Platform |

## 6. Example: record a counter payment

```http
POST /api/v1/payments/counter
Idempotency-Key: 6f1c2a9e-5b7d-4a43-9a55-2b8f3b0a1c11
Content-Type: application/json

{
  "studentId": "0199f3c2-7b1a-7c3e-9f10-2f4a9d6b1e22",
  "method": "CASH",
  "amountPaise": 1250000,
  "receivedOn": "2027-04-12",
  "invoiceIds": ["0199f3c2-8a44-71d0-a2c3-5e9b7f0d4c31"]
}
```

```http
201 Created

{
  "id": "0199f3c3-1d2e-7f55-8b90-6a1c4e2d9f77",
  "status": "CAPTURED",
  "receiptNo": "RCP/2027-28/000184",
  "amountPaise": 1250000,
  "allocations": [{ "invoiceId": "0199f3c2-8a44-71d0-a2c3-5e9b7f0d4c31", "amountPaise": 1200000 }],
  "advancePaise": 50000
}
```

## 7. Realtime events

Socket.IO namespace `/rt`. Events are hints; clients refetch over REST.

| Event | Room (joined server-side) | Payload |
|---|---|---|
| `notification.created` | `person:{id}` | `{ id, category }` |
| `trip.position` | `trip:{id}` | `{ lat, lng, recordedAt }` |
| `trip.status` | `trip:{id}` | `{ status }` |
| `gate.alert` | `role:security` | `{ kind, refId }` |
| `job.progress` | `user:{id}` | `{ jobId, done, total }` |
