# Module specifications I: Advanced (M078–M087)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`.

## M078 AI-Powered Analytics

**Purpose.** Provide the single, governed gateway through which any AI feature runs, plus natural-language summaries of school-level metrics for leadership.

**Complete features**
- Provider-agnostic AI gateway with versioned prompts, per-feature enable switches and a monthly spend cap.
- Data minimisation layer: replaces names and identifiers with placeholders before a request leaves the system; `RESTRICTED` data is never sent.
- Leadership digest: written summary of attendance, collections and academic metrics with links to the underlying numbers.
- Review queue for AI-generated insights; run log with tokens and cost.

**Workflow.** Feature requests a run → gateway checks flag, budget and data classification → calls provider → stores `ai_runs` → output enters the review queue as `PENDING` → a permitted human accepts or dismisses it.

**User roles.** Admin: configure. Principal, VP: use leadership digest, review. Others: only through M079–M081.

**Pages and screens.** AI settings; insight review queue; leadership digest; usage and cost.

**Database entities.** `ai_runs`, `ai_insights`, `feature_flags`, `metric_snapshots`, `integrations`.

**API requirements**
- `GET /ai/insights`, `POST /ai/insights/{id}/review`, `GET /ai/usage`, `POST /ai/leadership-digest`

**Business rules**
- All AI features are off by default and need OD-07 in [29](../29-technical-risks-and-decisions.md) resolved before being enabled.
- AI output never writes to marks, fees, admissions, payroll or disciplinary data.
- Numbers shown in AI text are taken from computed metrics; the UI links each to its source.

**Related module dependencies.** M020, M079, M080, M081, M094, M096, M099, M100.

**Notifications.** Admin: spend cap at 80% and 100%. Reviewer: insights awaiting review.

**Testing scenarios**
1. Captured outbound payloads contain no student names, phone numbers or health data.
2. With the provider unreachable, every page hosting an AI panel still loads.
3. Spend cap reached: new runs are `BLOCKED`.

**Acceptance criteria**
- [ ] Turning the global AI flag off removes all outbound AI traffic.

## M079 AI Student Performance Analysis

**Purpose.** Help teachers notice students who may need support and draft a plain-language explanation of why.

**Complete features**
- Draft support summaries for students flagged by M020's deterministic rules.
- Evidence list: the specific marks, attendance and homework figures behind the summary.
- Suggested discussion points for a PTM.
- Teacher edit, accept or dismiss.

**Workflow.** M020 flags a student → class teacher requests a summary → AI run through M078 → teacher reviews and edits → accepted text can be saved as a note or used in a PTM.

**User roles.** Teacher: assigned/class scope. VP, Principal: all. Students and parents: see nothing unless a teacher sends their own accepted text.

**Pages and screens.** Support summary panel on the student analytics page.

**Database entities.** `ai_insights`, `ai_runs`, `metric_snapshots`.

**API requirements**
- `POST /ai/students/{id}/support-summary`, review via M078 endpoints

**Business rules**
- Inputs exclude health data, category, religion, caste and family income.
- No automated ranking or labelling of children is produced.
- Output is advisory and marked as AI-drafted until edited and accepted.

**Related module dependencies.** M007, M012, M014, M020, M049, M078.

**Notifications.** None automatic.

**Testing scenarios**
1. A subject teacher cannot request a summary for a student outside their sections.
2. A dismissed summary never appears on any other screen.

**Acceptance criteria**
- [ ] Every sentence of numeric evidence is traceable to a stored metric.

## M080 AI Attendance Analytics

**Purpose.** Detect attendance patterns that deserve a human look, such as repeated day-of-week absence or a sudden decline.

**Complete features**
- Deterministic pattern detection (streaks, weekday clustering, trend change) computed nightly.
- Chronic-absence list by class.
- Optional AI narrative summarising patterns for a section, through M078.
- Warden view for residents.

**Workflow.** Nightly job computes patterns → class teacher sees new items → acknowledges, contacts guardian, or dismisses with reason.

**User roles.** Class teacher: class scope. Warden: hostel scope. VP, Principal: all.

**Pages and screens.** Attendance insights; pattern detail; chronic-absence list.

**Database entities.** `metric_snapshots`, `attendance_records`, `ai_insights`.

**API requirements**
- `GET /analytics/attendance/patterns`, `POST /analytics/attendance/patterns/{id}/dismiss`, `POST /ai/sections/{id}/attendance-summary`

**Business rules**
- Pattern detection works with AI disabled; only the narrative needs the model.
- Days on approved leave are excluded from decline detection.

**Related module dependencies.** M007, M020, M062, M072, M078, M087.

**Notifications.** Class teacher: weekly digest of new patterns.

**Testing scenarios**
1. Fixture with four consecutive absent Mondays produces one weekday-clustering item.
2. Adding a retroactive holiday removes the false pattern on the next run.

**Acceptance criteria**
- [ ] Each pattern shows the exact dates that produced it.

## M081 AI Fee Collection Forecasting

**Purpose.** Forecast expected fee collections for cash planning.

**Complete features**
- Baseline statistical forecast from due schedules and the school's historical payment-delay distribution.
- Scenario view: expected, pessimistic, optimistic by month.
- Accuracy tracking against actuals.
- Optional AI-written explanation of month-on-month changes through M078.

**Workflow.** Monthly job computes forecast → Accountant and Principal view → actuals are compared as the month closes.

**User roles.** Accountant, Principal: view. Admin: read.

**Pages and screens.** Collection forecast; forecast accuracy.

**Database entities.** `metric_snapshots`, `invoices`, `payments`, `ai_insights`.

**API requirements**
- `GET /analytics/fees/forecast`, `GET /analytics/fees/forecast-accuracy`

**Business rules**
- Forecasts are aggregate. The system does not produce a "likelihood to pay" score for an individual family.
- With fewer than 12 months of history, the screen shows the due schedule only and says why.

**Related module dependencies.** M021, M022, M078, M087, M099.

**Notifications.** Accountant: monthly forecast ready.

**Testing scenarios**
1. Back-test on a fixture history reproduces documented expected values.
2. New installation with no history shows the insufficient-data state.

**Acceptance criteria**
- [ ] Forecast figures reconcile to open invoices plus scheduled future demands.

## M082 Biometric Integration

**Purpose.** Accept attendance punches from biometric terminals without the ERP ever storing biometric templates.

**Complete features**
- Device registration with per-device credentials.
- Ingestion endpoint and an adapter layer for the chosen vendor's push or pull protocol.
- Mapping of device user ids to persons via `credentials`.
- Unknown-punch queue; device heartbeat and offline alerts.

**Workflow.** Terminal matches a finger or face locally → sends user id and time → ERP deduplicates, maps to a person → staff attendance is derived, or a student attendance suggestion is created for the teacher to confirm.

**User roles.** Admin: manage devices. HR: staff mapping. Teachers: see suggestions.

**Pages and screens.** Devices; credential mapping; unknown punches; device health.

**Database entities.** `devices`, `device_punches`, `credentials`, `staff_attendance`.

**API requirements**
- `POST /ingest/punches` (device-authenticated, batch, idempotent), `GET /device-punches/unknown`, `CRUD /credentials`

**Business rules**
- Fingerprint or face templates are never transmitted to or stored in the ERP.
- Punches are deduplicated on `(device_id, external_id)`.
- Student biometric use requires guardian consent and a non-biometric alternative.

**Related module dependencies.** M007, M052, M083, M095, M096.

**Notifications.** Admin: device silent for more than the configured minutes during school hours.

**Testing scenarios**
1. A terminal that was offline for a day uploads 800 punches twice; 800 rows exist.
2. A punch with an unknown id lands in the queue and creates no attendance.

**Acceptance criteria**
- [ ] Integration is verified on the school's actual terminal model before go-live (OD-08). It is **not** tested at specification time.

## M083 RFID Integration

**Purpose.** Accept card taps at gates, buses and meal counters as attendance or access evidence.

**Complete features**
- Card issue, replacement and revocation linked to persons.
- Reader registration and purpose (gate, bus, mess, library).
- Tap ingestion through the same pipeline as biometric punches, routed by reader purpose.

**Workflow.** Tap → reader sends card reference → ERP resolves active credential → routes event: gate punch, boarding event, or meal attendance.

**User roles.** Admin: cards and readers. Transport, Mess, Library staff: see events in their module.

**Pages and screens.** Cards; readers; tap log.

**Database entities.** `credentials`, `devices`, `device_punches`, `id_cards`.

**API requirements**
- `POST /ingest/punches` (source `RFID`), `POST /credentials/{id}/revoke`

**Business rules**
- A revoked card produces `IGNORED` events and an alert.
- Card references are stored hashed.

**Related module dependencies.** M007, M031, M034, M057, M064, M082.

**Notifications.** Admin: repeated taps from a revoked card. Parent: boarding alerts come from M031.

**Testing scenarios**
1. Tap with a lost card after revocation creates no attendance.
2. Two taps within 5 seconds count once.

**Acceptance criteria**
- [ ] Replacing a lost card takes effect on the next tap. Hardware integration is verified on actual readers before go-live (OD-08).

## M084 QR Code Management

**Purpose.** Issue and verify QR tokens used by ID cards, assets, books, gate passes, certificates and events through one service.

**Complete features**
- Token issue per purpose with optional expiry; revocation.
- Scan resolution returning a purpose-appropriate, permission-checked view.
- Signed offline manifest for gate passes.
- Batch label printing for assets and books.

**Workflow.** Owning module requests a token → QR is rendered → scanner calls verify → service checks token state, scanner's permission and target state → returns the allowed view.

**User roles.** Varies by purpose: Security for gate, Librarian for books, Store Keeper for assets, public for certificate verification.

**Pages and screens.** Scanner (web and mobile); label printing; token lookup for admins.

**Database entities.** `qr_tokens`.

**API requirements**
- `POST /qr/verify`, `POST /qr/tokens`, `POST /qr/tokens/{id}/revoke`, `POST /qr/labels`

**Business rules**
- QR payloads are random opaque values; only their hash is stored; they contain no personal data.
- A valid token alone never grants access to a record; the scanner's own permission is checked too, except for public certificate verification.

**Related module dependencies.** M011, M012, M030, M033, M035, M036, M057, M076.

**Notifications.** None.

**Testing scenarios**
1. A parent scanning a staff asset label gets "not permitted".
2. An expired event token is refused.

**Acceptance criteria**
- [ ] Verification responds in < 300 ms p95.

## M085 GPS & Live Vehicle Tracking

**Purpose.** Show live bus positions to the transport team, and to guardians only for their child's bus while the trip is running.

**Complete features**
- Position ingestion from vehicle GPS units or, as fallback, the driver app.
- Live map for the Transport Manager; per-child live view for guardians.
- Approaching-stop alerts; speeding and route-deviation flags for staff.
- 90-day position history for incident review.

**Workflow.** Trip goes `LIVE` → positions accepted and broadcast over Socket.IO to authorised rooms → trip completes → guardian access ends. Design: [19](../19-transport-and-gps.md).

**User roles.** Transport Manager: all. Driver: own trip. Parent/Student: own bus during own live trip. Reception, Security, Principal: read.

**Pages and screens.** Fleet map; trip replay; parent tracking screen; alerts list.

**Database entities.** `vehicle_positions`, `trips`, `transport_allocations`, `route_stops`.

**API requirements**
- `POST /ingest/vehicle-positions`, `GET /transport/trips/{id}/position`, `GET /transport/trips/{id}/track`, Socket.IO room `trip:{id}`

**Business rules**
- Location is collected only while a trip is `LIVE`.
- Guardian subscription is authorised against an allocation on that trip and date and is dropped when the trip ends.
- A position older than 2 minutes is displayed as stale with its time.

**Related module dependencies.** M031, M043, M047, M096.

**Notifications.** Parent: bus approaching stop, bus delayed. Manager: no signal for 5 minutes on a live trip, speeding.

**Testing scenarios**
1. A guardian cannot join the socket room for another route's trip.
2. Positions arriving out of order do not move the displayed marker backwards.
3. k6: 30 buses at one update per 10 s with 1,500 connected viewers.

**Acceptance criteria**
- [ ] Median delay from device fix to parent screen is under 15 seconds, measured on the school's actual hardware before go-live.

## M086 Automated Report Generation

**Purpose.** Run selected reports on a schedule and deliver them to the right staff.

**Complete features**
- Schedules over any M099 report definition: daily, weekly, monthly, term-end.
- Parameters with relative dates ("yesterday", "last month").
- PDF, XLSX or CSV output; delivery as an in-app item with an email link.
- Run history and failure alerts.

**Workflow.** Scheduler fires → permission of each recipient is re-checked → report runs in the worker → file stored with expiry → recipients notified.

**User roles.** Admin, Principal, VP: manage schedules. Department users: schedules for reports they can run.

**Pages and screens.** Schedules list; schedule editor; run history.

**Database entities.** `report_schedules`, `report_runs`, `report_definitions`, `files`.

**API requirements**
- `CRUD /report-schedules`, `GET /report-runs`, `POST /report-schedules/{id}/run-now`

**Business rules**
- A recipient who has lost the report's permission receives nothing and the schedule owner is told.
- Emails contain a sign-in link, never the report as an attachment.
- Generated files expire after 30 days by default.

**Related module dependencies.** M046, M087, M094, M098, M099.

**Notifications.** Recipients: report ready. Owner: run failed.

**Testing scenarios**
1. Demoting a recipient stops their next delivery.
2. A monthly schedule for the 31st runs on the last day of shorter months.

**Acceptance criteria**
- [ ] A failed scheduled run is visible with its error and can be re-run.

## M087 Automated Reminder Management

**Purpose.** Decide when to remind people about things that are due, expiring or stuck, from one configurable rule set.

**Complete features**
- Rule types: offset from a date (fee due −3 days), recurring (weekly defaulters), state age (approval pending 48 h).
- Seeded rules for fees, library, document expiry, vehicle papers, follow-ups, unsubmitted attendance, pending approvals.
- Per-rule channels, template and enable switch.
- Dry run showing who would be reminded today.

**Workflow.** Scheduler evaluates enabled rules → for each target creates `reminder_dispatches` with an occurrence key → hands a notification event to the engine, which applies preferences and quiet hours.

**User roles.** Admin, VP: all rules. Function heads: rules in their area.

**Pages and screens.** Reminder rules; rule editor; dry run; dispatch history.

**Database entities.** `reminder_rules`, `reminder_dispatches`, `notifications`.

**API requirements**
- `CRUD /reminder-rules`, `POST /reminder-rules/{id}/dry-run`, `GET /reminder-dispatches`

**Business rules**
- A rule fires at most once per target and occurrence (C-18).
- A target that is resolved (invoice paid, book returned) is re-checked at send time and skipped.
- Modules do not create their own reminder cron jobs.

**Related module dependencies.** M021, M031, M033, M044–M047, M056, M070, M088.

**Notifications.** This module is a producer for the notification engine.

**Testing scenarios**
1. Scheduler runs twice in the same minute: one reminder.
2. Invoice paid between scheduling and sending: no reminder.

**Acceptance criteria**
- [ ] An admin can see why any given reminder was sent: rule, target and time.
