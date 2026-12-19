# Module audit against the launch scope

Checked on 19 December 2026 by comparing each module's **launch scope** in [03](03-module-features-and-subfeatures.md) with the routes, data models, screens and tests in the code. Subfeatures that doc 03 marks *Later* do not stop a module being Done; they are listed so nothing is hidden.

**How to read the status**

- **Done**: everything in the launch scope is built, with tests, and works against the test adapters. It does **not** mean verified against real money, real email, real devices or a real phone; those are listed per module and in the last section.
- **Partial**: part of the launch scope is missing. The cell says what.
- **Not built**: nothing usable exists.

How the checks were made: the routes in the code were listed and matched to each module by reading, the data models and screens were looked for, and a keyword search was used where a feature was in doubt. A feature reported as missing was not found by that search; a feature reported as built has tests. Nobody has used the system as the Principal, Accountant or Admission Officer, so this is not user acceptance.

## Totals

| Phase | Name | Modules | Done | Partial | Not built |
|---|---|---|---|---|---|
| 0 | Foundation | 8 | 6 | 2 | 0 |
| 1 | Core records and daily basics | 20 | 14 | 5 | 1 |
| 2 | Money | 10 | 8 | 2 | 0 |
| 3 | Academics and mobile | 11 | 7 | 4 | 0 |
| 4 | Staff and campus operations | 18 | 14 | 4 | 0 |
| 5 | Residential and transport | 14 | 9 | 5 | 0 |
| 6 | Engagement and learning | 13 | 4 | 9 | 0 |
| 7 | Hardware and intelligence | 6 | 6 | 0 | 0 |
| | **All** | **100** | **68** | **31** | **1** |

Phases with at least one module that is not Done: **7 of 8** (0, 1, 2, 3, 4, 5, 6). Phase 8 (hardening) is not a module phase; its status is in [LAUNCH_STATUS.md](LAUNCH_STATUS.md).

## Phase 0: Foundation

| Module | Status | Missing, or still to verify |
|---|---|---|
| M010 Role & Permission | Done | Access explainer and access review report (later). |
| M092 School Configuration | Done | Module visibility switches (later); accent colour and signature images. |
| M094 Audit Log | Done | Auditor export (later); the daily anchor to object-locked storage needs AWS. |
| M095 Authentication & Security | Done | Device enrolment with staff PIN for gate and bus (later); new-device alerts and a login-history screen. |
| M096 API & Integrations | Done | Webhook replay screen (later); scoped API keys have no screen; OpenAPI documentation is not published. |
| M097 Backup & Recovery | Partial | Real backups, alerts and scheduled restore drills need AWS. A local restore drill has passed; reporting API and runbooks exist. |
| M098 Document Storage | Done | Real virus-scanner run; retention classes with scheduled deletion; usage reporting (later). |
| M100 System Settings | Done | System health page added 19 Dec (waiting and failing background work, message failures, connected services, latest backup). The maintenance-mode banner is later. |

## Phase 1: Core records and daily basics

| Module | Status | Missing, or still to verify |
|---|---|---|
| M001 Student | Done | Merge tool and the 360-degree tabs for results, fees, transport, hostel and library are not built; the profile page shows enrolments, guardians, attendance, leave and siblings. |
| M002 Admission | Done | Ranking view and funnel by officer (both marked later). |
| M003 Parent | Done | No guardian list or edit screen of its own (guardians are managed from the student). Restricted custody notes and the portal change-request queue are not built. |
| M004 Academic Year | Done | Copying sections and subjects into a new year, and a close checklist (unpromoted students, unpaid invoices), added 19 Dec. The checklist informs; it does not block closing. |
| M005 Class & Section | Partial | Streams for senior classes. Allocation assistant, capacity dashboard and printable class lists are also not built. |
| M006 Subject | Partial | Elective groups and per-student electives. Syllabus outline (later). |
| M007 Attendance | Done | Only the daily mode exists (the morning/afternoon and per-period modes in the spec are not built). Device suggestions from student punches are not built (later). |
| M008 Teacher & Staff | Done | Workload view, competency tags and handover report (later). |
| M009 Department | Done | Department budgets view and department report (later). |
| M041 Parent & Student Portal | Done | Parent profile-change requests and data-rights self-service (required before 13 May 2027 per doc 27). Student login exists only as an account link. |
| M042 Teacher Portal | Done | Unified to-do (later); self-service expense claims and item requests are not on the teacher portal. |
| M044 SMS | Not built | No SMS provider, no DLT templates, no delivery receipts, no budget. Needs the school's provider and DLT registration. |
| M046 Email (Resend) | Done | Never run against the live Resend service (no key). Admin preview and test-send are later. |
| M047 Push & In-app | Done | Push has only run against the test adapter. Live count over Socket.IO, deep links, quiet-hours override are not built. |
| M048 Announcement | Done | Attaching a numbered circular. |
| M051 Employee | Partial | Lifecycle events (confirmed, promoted, transferred, suspended); onboarding and exit checklists; org chart (later). |
| M070 Online Enquiry | Done | Source analytics (later). |
| M072 Holiday | Done | Emergency-closure dialog (later); the emergency broadcast exists on its own. |
| M089 Building & Facility | Done | Room usage view and condition from open work orders. Facility booking exists. |
| M093 Session Configuration | Partial | Choosing the attendance mode per year (only daily is built); copying configuration from the previous year. |

## Phase 2: Money

| Module | Status | Missing, or still to verify |
|---|---|---|
| M021 Fees | Done | Class-wise and head-wise collection reports. |
| M022 Payment | Done | Never run against Razorpay. Needs test keys and the Accountant's review. |
| M023 Accounts | Done | Receipts-and-payments statement. |
| M024 Expense | Done | Duplicate-bill warning (later). |
| M026 Scholarship & Concession | Done | Renewal review and utilisation report (later). |
| M087 Automated Reminders | Partial | Dispatch history screen; seeded rules for modules other than fees; rule editor (later). Reminders for library, staff documents and complaints run from their own jobs. |
| M088 School Administration | Partial | Editable approval chains (limits and steps are in code); committees; administrative task list. |
| M090 Fee Configuration | Done | Nothing from the launch scope; streams and residency as structure dimensions are not built. |
| M091 Admin Dashboard | Done | Saved layout; leadership mobile summary (later). |
| M099 Dashboard & Reporting | Done | Three on-screen reports in the library; background export; PDF reports for all modules (later). |

## Phase 3: Academics and mobile

| Module | Status | Missing, or still to verify |
|---|---|---|
| M011 Examination | Done | Invigilator assignment feeding the duty roster. |
| M012 Result & Report Card | Done | Co-scholastic grades, editable report-card templates, tabulation sheet and topper lists. The school's own report-card format is waiting for a sample. |
| M013 Timetable | Partial | No drag-and-drop editor and a saved draft cannot be edited on screen; no effective-dated versions; no calendar feed for the timetable. Auto-fill is later. |
| M014 Homework | Done | Nothing from the launch scope. |
| M017 Study Material | Done | Offline download in the app (later); reuse across years. |
| M020 Performance Analytics | Partial | Per-student trends, attendance-versus-marks view, nightly snapshots. The attention list, class comparison and class trend exist. |
| M043 Mobile App | Partial | First version only, never run on a phone. Parent, student and principal screens; camera scanning; opening a notification to the right screen; driver location during a live trip; cached timetable and study files. |
| M071 Events & Calendar | Done | Event registration and attendance marking (later). |
| M076 Certificate | Partial | Editable certificate templates; duplicate-copy issue; bulk participation certificates (later). |
| M077 Document & Circular | Done | Full-text search (later); attachments; publishing to parents through an announcement link. |
| M084 QR Codes | Done | General token issue, revoke and batch label printing (each later module adds its purpose). |

## Phase 4: Staff and campus operations

| Module | Status | Missing, or still to verify |
|---|---|---|
| M025 Payroll | Done | Variance report against the previous month. PF, ESI, professional tax and TDS rules need the school's figures; never run in parallel with a real payroll. |
| M027 Vendor | Partial | Per-vendor ledger (purchases, payments, outstanding); performance notes (later). |
| M028 Purchase | Done | Purchase-order PDF for the vendor; three-way match screen (later). |
| M029 Inventory | Partial | Multiple stores and a low-stock list or alert (a reorder level is stored but nothing reads it); stock count exists. |
| M030 Asset | Done | Per-asset history screen; QR label and scan verification (later). |
| M033 Library | Done | Public-terminal search (OPAC) and overdue/popular reports; QR or barcode labels. |
| M035 Visitor | Done | Pre-registration QR badges (later); photo and masked ID at walk-in is not confirmed. |
| M036 Gate Pass | Done | Hostel outing and leave handled as hostel leaves rather than gate-pass kinds; overdue-return escalation. |
| M037 Maintenance | Done | SLA targets with escalation, preventive schedules and cost capture (later). |
| M038 School Security | Done | Patrol checkpoints and shift handover notes (later). |
| M039 Medical & Health | Done | Annual health screenings (later); medical-leave link to attendance. |
| M050 Complaint & Grievance | Partial | Category tree with owner role, SLA and confidentiality flag (categories are a fixed list); committee-based confidential routing; analytics (later). |
| M052 Staff Attendance | Done | Geofenced mobile check-in (later). |
| M053 Staff Leave | Done | Team calendar (later). |
| M054 Recruitment | Done | Onboarding checklist after hire; website publication of openings is only the public list. |
| M056 Staff Document | Done | Missing-documents report (later). |
| M057 ID Cards | Done | Visual template designer (later); staff cards carry a photo only if one was uploaded. |
| M058 Duty Roster | Partial | Conflict detection against other duties, leave and timetabled periods. Swap requests are later. |

## Phase 5: Residential and transport

| Module | Status | Missing, or still to verify |
|---|---|---|
| M031 Transport | Done | Vehicle or driver swap for a day and trip cancellation with guardian alerts (later). |
| M032 Hostel | Partial | Today board (present, on leave, outing, sick bay, missing, overdue returns); occupancy by floor and room; residency history; hostel reports. |
| M034 Mess & Canteen | Done | Prepaid wallet with parent spend limits and top-up (later); consumption reports; ingredient issues. |
| M059 Building & Room | Done | Gender policy, curfew and visiting hours on the hostel; floor-plan view (later). |
| M060 Bed Allocation | Done | Visual bed map, roommate suggestions and bulk allocation (later). |
| M061 Hostel Admission | Done | Yearly renewal (later); belongings checklist. |
| M062 Hostel Attendance | Done | Compliance reports (later); roll-call deadlines are built in, not settings. |
| M063 Hostel Fee | Done | Hostel dues and collection reports. |
| M064 Hostel Mess | Done | Rebates exist but approved ones cannot be revoked; QR or RFID meal scan. |
| M065 Hostel Visitor | Partial | Visiting-hours enforcement and meeting-area log. |
| M066 Hostel Complaint | Partial | Conversion of a facility complaint into a linked work order; automatic routing to the warden on duty is by hostel assignment. |
| M067 Hostel Maintenance | Done | Recurring tasks (water tank, pest control, extinguisher checks) (later). |
| M068 Hostel Warden | Partial | Coverage-gap detection; night-duty link to the duty roster; warden contact card; handover notes (later). |
| M085 GPS Tracking | Partial | GPS-unit ingestion (only the driver's phone reports position); approaching-stop alerts; route-deviation and speeding flags; 90-day position history. |

## Phase 6: Engagement and learning

| Module | Status | Missing, or still to verify |
|---|---|---|
| M015 LMS | Partial | Units (lessons sit directly under a course); scheduled lesson release; links from lessons to materials, homework and assessments; per-section progress view; course clone. |
| M016 Online Classes | Partial | Join log; recurring sessions; recording link; cancel and reschedule with notices. |
| M018 Question Bank | Partial | Versioning and retirement of questions; bulk import and the blueprint paper builder (later). |
| M019 Digital Assessment | Partial | Written answers and manual marking added 20 Dec (results are held back until every written answer is marked). Still missing: item analysis (later); autosave and resume after a dropped connection is not confirmed. |
| M040 Laboratory | Partial | Lab incident and breakage log; experiment log per booking. |
| M045 WhatsApp | Partial | Only opt-in capture exists. No provider, templates or delivery status; nothing is sent. |
| M049 Parent-Teacher Communication | Done | Teacher availability hours with auto-reply. |
| M055 Staff Performance | Partial | Appraisal cycles with rubric and timeline; evidence (observations, result trends, training); development goals. |
| M069 Website | Partial | Block-based page builder (pages are text with a picture); SEO fields, sitemap, structured data; mandatory-disclosures area; dynamic feeds are news only. |
| M073 Gallery | Done | Takedown self-service (later); no per-class albums. |
| M074 Achievements | Done | Website honour roll (later); yearly reports. |
| M075 Alumni | Partial | Opt-in directory; self-update by OTP link; segmented announcements. |
| M086 Automated Reports | Done | Run history and failure alerts; relative-date presets (later); only two report kinds. |

## Phase 7: Hardware and intelligence

| Module | Status | Missing, or still to verify |
|---|---|---|
| M078 AI-Powered Analytics | Done | No AI provider connected, so nothing has run for real (OD-07). Leadership digest (later). |
| M079 AI Performance | Done | Same: draft summaries exist; nothing has run against a provider. |
| M080 AI Attendance | Done | AI section narrative (later); warden view for residents. |
| M081 AI Fee Forecast | Done | Accuracy tracking and AI explanation (later); pessimistic/optimistic scenarios. |
| M082 Biometric | Done | Never run on a real device; a vendor bridge is needed (OD-08). Unknown-punch queue and device heartbeat alerts are not confirmed. |
| M083 RFID | Done | Never run on a real reader; bus and mess readers (later). |

## Needs something from outside the code

These apply even to modules marked Done. See [REMAINING_WORK.md](REMAINING_WORK.md) for the full list.

- Razorpay test keys, then live keys (M022); a Resend key and sending domain (M046); an SMS provider with DLT registration (M044); a WhatsApp Business provider (M045); a Firebase project and Apple push key (M047, M043).
- Card and fingerprint readers (M082, M083) and GPS units on buses (M085); an AI provider and key (M078 to M081).
- The school's report-card format (M012), PF/ESI/professional-tax/TDS figures (M025), the Accountant's review of fees and accounts, and a parallel month of payroll.
- AWS hosting, real backups and restore drills, a virus scanner (M097, M098, M094); an outside security audit.
