# 03. Module Features and Subfeatures

A planning catalogue: the subfeatures of each module, and **when** each is built. Behaviour, rules and acceptance criteria are in [02](02-complete-module-functional-specification.md) and are not repeated here.

- **Phase** is the phase in [28 Development Roadmap](28-development-roadmap.md) in which the module first ships.
- **Launch** subfeatures ship in that phase. **Later** subfeatures are specified but follow in a later iteration and are not needed for the module's first release.

## A. Core

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M001 Student | 1 | Profile; enrolment history; status lifecycle; section change; roll numbers; search; CSV/XLSX import | Duplicate-person merge tool |
| M002 Admission | 1 | Cycles; seats; applications; document verification; offers; registration | Ranking view; funnel by officer |
| M003 Parent | 1 | Guardian profile; per-child flags; portal invitation; consents | Portal change-request queue |
| M004 Academic Year | 1 (promotion: 3) | Create, activate, close; clone structure | Promotion workbench ships in Phase 3, after results exist |
| M005 Class & Section | 1 | Classes; streams; sections; capacity; class teacher | Allocation assistant |
| M006 Subject | 1 | Catalogue; class-subject mapping; electives | Syllabus chapter outline |
| M007 Attendance | 1 (offline: 3) | Daily marking; submit and lock; corrections; leave requests; absence alerts; registers | Period-wise mode; device suggestions |
| M008 Teacher & Staff | 1 | Teaching assignments; directory | Workload ceilings; handover report |
| M009 Department | 1 | Departments; heads; department scope | Department report |
| M010 Role & Permission | 0 | System roles; custom roles; scopes; time-boxed grants | Access explainer; access review report |

## B. Academic

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M011 Examination | 3 | Exams; papers; date sheet; marks entry; completion tracker; moderation | Seating planner; admit cards |
| M012 Result & Report Card | 3 | Computation; remarks; approval; PDF cards; publish and revoke | Rank and topper lists |
| M013 Timetable | 3 | Bell schedules; editor; conflict detection; publish; substitutions | Assisted auto-fill |
| M014 Homework | 3 | Create; attachments; submission; evaluation; return | Completion matrix |
| M015 LMS | 6 | Courses; units; lessons; progress | HOD review; course clone |
| M016 Online Classes | 6 | Schedule with pasted provider link; join log | Automatic link creation |
| M017 Study Material | 3 | Upload; links; publish by class/section | Offline download in app |
| M018 Question Bank | 6 | Questions; approval; versioning | Import; blueprint paper builder |
| M019 Digital Assessment | 6 | Builder; timed attempts; auto-grading; manual grading; release | Item analysis |
| M020 Performance Analytics | 3 | Student trends; section distributions | Early-attention rules; class comparison |

## C. Finance and administration

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M021 Fees | 2 | Invoice runs; ad-hoc invoices; statements; defaulters; cancellation | Ageing analysis views |
| M022 Payment | 2 | Razorpay; counter collection; receipts; allocation; refunds; cashier closing | Automated settlement import (manual reconciliation at launch) |
| M023 Accounts | 2 | Chart of accounts; automatic postings; vouchers; reversals; period locks; trial balance | Balance sheet; Tally export |
| M024 Expense | 2 | Claims; approvals; payment | Budgets; duplicate-bill warning |
| M025 Payroll | 4 | Components; structures; runs; three-step approval; payslips | Bank file formats beyond one bank |
| M026 Scholarship & Concession | 2 | Schemes; awards; approval; automatic lines | Renewal review; scheme budgets |
| M027 Vendor | 4 | Profiles; block; ledger | Performance notes |
| M028 Purchase | 4 | Requisitions; POs; goods receipt | Three-way bill match UI |
| M029 Inventory | 4 | Items; stores; movements; requests; low stock | Stock count workflow |
| M030 Asset | 4 | Register; assignment; history | QR verification; disposal postings |

## D. Operations

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M031 Transport | 5 | Vehicles; routes; stops; allocations; trips; manifests; boarding | Day swaps UI |
| M032 Hostel | 5 | Occupancy; today board | Trend reports |
| M033 Library | 4 | Catalogue; copies; issue/return/renew; policies; fines | Reservations; public-terminal search |
| M034 Mess & Canteen | 5 | Venues; menus; POS cash/UPI | Prepaid wallet with parent limits |
| M035 Visitor | 4 | Walk-in; host approval; check-in/out; block list | Pre-registration QR badges |
| M036 Gate Pass | 4 (hostel kinds: 5) | Student early exit; staff exit; escort check; QR scan | Material passes; offline scan |
| M037 Maintenance | 4 | Work orders; assignment; verification | Preventive schedules; SLA reports |
| M038 School Security | 4 | Incidents; emergency broadcast; gate view | Patrol checkpoints; handover notes |
| M039 Medical & Health | 4 | Health profile; emergency summary; infirmary visits | Annual screenings |
| M040 Laboratory | 6 | Labs; bookings; incidents | Preparation lists |

## E. Communication

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M041 Parent & Student Portal | 1, grows each phase | Home; child switcher; attendance (P1); fees (P2); results, homework (P3); transport, hostel (P5) | Data-rights self-service (required before 13 May 2027, see [27](27-privacy-and-compliance.md)) |
| M042 Teacher Portal | 1, grows each phase | Today; my classes; attendance | Unified to-do |
| M043 Mobile App | 3, grows each phase | Parent and teacher experiences; push; offline attendance | Student experience; driver, warden, gate (P4–P5) |
| M044 SMS | 1 | Templates; sending; delivery status | Budget controls |
| M045 WhatsApp | 6 | Opt-in; templates; delivery status | SMS fallback rules |
| M046 Email (Resend) | 1 | Templates; idempotent send; bounce handling | Admin preview UI |
| M047 Push & In-app | 1 (push: 3) | In-app centre; preferences | Push; quiet hours |
| M048 Announcement | 1 | Audience builder; schedule; publish | Acknowledgement chase list |
| M049 Parent-Teacher Communication | 6 | Conversations; moderation | PTM slot booking |
| M050 Complaint & Grievance | 4 | Categories; tickets; SLA; escalation; confidential routing | Analytics |

## F. HR and staff

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M051 Employee | 1 | Profile; lifecycle events; exit; import | Org chart |
| M052 Staff Attendance | 4 | Manual and device sources; regularisation; month lock | Geofenced mobile check-in |
| M053 Staff Leave | 4 | Types; balances; requests; approvals; substitution hook | Team calendar |
| M054 Recruitment | 4 | Openings; applications; pipeline; hire | Scorecards |
| M055 Staff Performance | 6 | Cycles; self and reviewer assessment | Goal tracking |
| M056 Staff Document | 4 | Upload; verification; expiry reminders | Missing-documents report |
| M057 ID Cards | 4 | Staff and student cards; batch PDF; revoke | Visual template designer |
| M058 Duty Roster | 4 | Rosters; conflict detection; my duties | Swap requests |

## G. Hostel and residential

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M059 Building & Room | 5 | Hostels; rooms; beds; out of service | Floor plan view |
| M060 Bed Allocation | 5 | Allocate; transfer; vacate; history | Roommate suggestions; bulk allocation |
| M061 Hostel Admission | 5 | Applications; consent; check-in; check-out | Yearly renewals |
| M062 Hostel Attendance | 5 | Roll calls with pre-fill; offline; escalation | Compliance reports |
| M063 Hostel Fee | 5 | Fee heads; residency assignments; deposit settlement | n/a |
| M064 Hostel Mess | 5 | Plans; headcount; meal attendance | Rebate runs |
| M065 Hostel Visitor | 5 | Allow-list; warden approval; visiting hours | n/a |
| M066 Hostel Complaint | 5 | Categories; routing; work-order conversion | n/a |
| M067 Hostel Maintenance | 5 | Work orders; inspections | Recurring safety checks |
| M068 Hostel Warden | 5 | Assignments; scope; coverage | Handover notes |

## H. Website and events

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M069 Website | 6 | Pages; blocks; publish; dynamic feeds | Menu editor |
| M070 Online Enquiry | 1 | Public form; inbox; follow-ups; conversion | Source analytics |
| M071 Events & Calendar | 3 | Events; audiences; calendar views | Registration; iCal feeds |
| M072 Holiday | 1 | Holiday list; working-day service | Emergency closure dialog |
| M073 Gallery | 6 | Albums; consent gate; EXIF stripping | Takedown self-service |
| M074 Achievements | 6 | Records; approval; profile display | Website honour roll |
| M075 Alumni | 6 | Records from graduates; opt-in | Self-update portal; segments |
| M076 Certificate | 3 | Templates; request; approval; PDF; QR verify | Bulk participation certificates |
| M077 Document & Circular | 3 | Numbered documents; versions; approval | Full-text search |

## I. Advanced

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M078 AI-Powered Analytics | 7 | Gateway; budget; review queue | Leadership digest |
| M079 AI Performance | 7 | Teacher support summaries | PTM discussion points |
| M080 AI Attendance | 7 | Deterministic patterns | AI section narrative |
| M081 AI Fee Forecast | 7 | Statistical forecast | Accuracy tracking; AI explanation |
| M082 Biometric | 7 | Staff punches from one vendor | Student suggestions |
| M083 RFID | 7 | Cards; gate taps | Bus and mess readers |
| M084 QR Codes | 3 | Token service for certificates and report cards | Each later module adds its purpose |
| M085 GPS Tracking | 5 | Driver-app and device ingestion; fleet map; parent view | Trip replay; deviation flags |
| M086 Automated Reports | 6 | Schedules; delivery | Relative-date presets |
| M087 Automated Reminders | 2 | Fee reminder rules; dispatch history | Rule editor for all modules; dry run |

## J. System

| Module | Phase | Launch subfeatures | Later |
|---|---|---|---|
| M088 School Administration | 2 | Approval chains and inbox | Delegation; committees (P4); tasks |
| M089 Building & Facility | 1 | Buildings; rooms | Facility booking |
| M090 Fee Configuration | 2 | Heads; structures; late fees; overrides | Simulation |
| M091 Admin Dashboard | 2, grows each phase | Attendance and collections widgets | Leadership mobile summary |
| M092 School Configuration | 0 | Profile; numbering; branding; set-up wizard | Module visibility switches |
| M093 Session Configuration | 1 | Terms; weekly offs; attendance mode | Grading schemes ship with Phase 3 |
| M094 Audit Log | 0 | Append-only events; hash chain; explorer | Auditor export |
| M095 Authentication & Security | 0 | Password; OTP; TOTP; sessions; lockout | Device enrolment for gate and bus (P4) |
| M096 API & Integrations | 0, grows each phase | Integration records; webhook intake | Webhook replay UI |
| M097 Backup & Recovery | 0 | Automated backups; alerts; restore drill | Status screen |
| M098 Document Storage | 0 | Presigned upload; scan; classification; download | Retention UI; usage reports |
| M099 Dashboard & Reporting | 2, grows each phase | Report framework; CSV/XLSX export | PDF reports for all modules |
| M100 System Settings | 0 | Typed settings; security floors; health page | Maintenance-mode banner |
