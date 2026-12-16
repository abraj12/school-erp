# 01. Project Overview and Requirements

Owner: **ALGIONS AI LABS PRIVATE LIMITED**
Status: Specification for review. No application code has been written.
Baseline date: 16 December 2026

## 1. What we are building

A School ERP for **one individual school**: a web application for staff, portals for parents, students and teachers, a mobile app, and the school's public website, all running against **one PostgreSQL database**. It covers the full life of a student (enquiry → admission → years of study → certificate → alumni) and of an employee (application → hire → payroll → exit), plus the school's money, buildings, buses and hostel.

## 2. Scope

### In scope

- All 100 modules in [02 Module Functional Specification](02-complete-module-functional-specification.md).
- Web (desktop and responsive), Android and iOS app, public website.
- Offline operation for the specific field tasks listed in [15 Mobile Architecture](15-mobile-application-architecture.md).
- Integrations: Razorpay, Resend, Firebase Cloud Messaging, SMS, WhatsApp, GPS, biometric, RFID.

### Out of scope (deliberately)

The following must **not** be built, scaffolded, or "prepared for":

| Excluded | Consequence for the design |
|---|---|
| Multi-tenancy | No `tenant_id` / `school_id` columns, no tenant resolver, no per-tenant schemas or databases, no subdomain routing by school |
| SaaS / subscription management | No plans, seats, licences, billing of schools, trials or feature entitlements |
| Central SaaS admin console | The highest role is the School Administrator of this school |
| Multi-school / multi-branch product | One legal school, one campus record set. Multiple **buildings** are supported; multiple **schools** are not |
| Marketplace / white-labelling | Branding is a settings value for this school only |

School identity (name, logo, affiliation number, address) lives in a singleton configuration record owned by M092.

## 3. Stakeholders and users

| User group | Primary surface | Typical tasks |
|---|---|---|
| School Administrator | Web | Configuration, users, roles, oversight |
| Principal, Vice Principal | Web + mobile | Approvals, academic oversight, dashboards |
| Accountant | Web | Fees, receipts, expenses, payroll posting, reconciliation |
| Admission Officer | Web | Enquiries, applications, seat allocation |
| Teachers | Mobile + web | Attendance, homework, marks, communication |
| Students | Portal + mobile | Timetable, homework, results, LMS |
| Parents / guardians | Mobile + portal | Attendance alerts, fees, results, communication, bus tracking |
| HR Manager | Web | Recruitment, employees, leave, payroll preparation |
| Librarian | Web | Catalogue, issue/return, fines |
| Transport Manager, drivers, attendants | Web / mobile | Routes, allocation, live trips, boarding |
| Hostel Warden | Web + mobile | Beds, roll call, leave, gate passes |
| Receptionist | Web | Enquiries, visitors, front-desk requests |
| Security Staff | Mobile / tablet | Gate scans, visitor entry, incidents |
| Other employees | Web / mobile | Nurse, lab assistant, store keeper, maintenance, mess staff |
| Website visitors | Public website | Information, enquiry, admission application, certificate verification |

## 4. Functional requirements (top level)

Detailed requirements live in the module specification. These are the system-wide ones every module inherits.

| ID | Requirement |
|---|---|
| FR-01 | One school, one centralised database, one source of truth per fact. |
| FR-02 | Multiple academic years coexist. Exactly one is `ACTIVE`; past years are read-only except through audited corrections. |
| FR-03 | A human being is stored once (`persons`). Student, guardian, employee and alumni records are roles of that person. |
| FR-04 | A student's class, section and roll number belong to a per-year **enrolment**, so history is never overwritten. |
| FR-05 | Day scholars and hostel residents are both first-class; residency is a dated fact and can change mid-year. |
| FR-06 | Classes, sections, departments and buildings are configurable data, not code. |
| FR-07 | Parents, students, teachers and administrators have separate login experiences over one identity service. |
| FR-08 | Permissions are role-based, configurable at runtime, deny-by-default, and scope-aware (own / linked child / assigned class / department / hostel / all). |
| FR-09 | Every create, update, delete, approval, export of personal data and permission change is audited. |
| FR-10 | Complete student and staff histories are retained subject to the retention policy in [27](27-privacy-and-compliance.md). |
| FR-11 | Listed field operations work offline and sync idempotently. |
| FR-12 | Modules integrate through shared entities and services. No module keeps its own copy of students, staff, files, notifications or money. |
| FR-13 | Money is recorded once and posted to a double-entry ledger; financial records are corrected by reversal, never edited or deleted. |
| FR-14 | Every list screen supports search, filter, sort, pagination and (where permitted) export. |
| FR-15 | AI features are advisory. No AI output changes a grade, a fee, an admission decision or a disciplinary record without a named human approving it. |

## 5. Non-functional requirements (summary)

| Area | Target | Detail |
|---|---|---|
| Availability | 99.5% monthly; 99.9% during 07:00–17:00 IST on school days | [26](26-performance-and-scalability.md) |
| API latency | p95 < 400 ms reads, < 800 ms writes | [26](26-performance-and-scalability.md) |
| Recovery | RPO ≤ 15 min, RTO ≤ 4 h | [25](25-backup-and-recovery.md) |
| Security | OWASP ASVS 5.0 Level 2 as the verification baseline | [16](16-authentication-and-security.md) |
| Privacy | Designed for India's DPDP Act 2023 and DPDP Rules 2025 | [27](27-privacy-and-compliance.md) |
| Accessibility | WCAG 2.2 AA for web and portals | [13](13-ui-ux-design-system.md) |
| Maintainability | Modular monolith, strict TypeScript, enforced module boundaries | [07](07-system-architecture.md) |

## 6. Technology baseline

Versions were checked on 16 December 2026 against the npm registry, nodejs.org, endoflife.date and current vendor documentation (through Context7). They have **not** been installed together or compiled; Phase 0 of the [roadmap](28-development-roadmap.md) includes a compatibility spike.

| Concern | Choice | Version line | Compatibility note |
|---|---|---|---|
| Runtime | Node.js LTS | 26.x (fallback 24.x) | Both are LTS. NestJS 12 needs ≥ 20.19 / 22.12 to run; Jest 30 can `require()` Nest 12's ESM-only packages only on Node ≥ 24.9 |
| Language | TypeScript, `strict` | **6.0.x** (6.0.3) | 7.0 is published but `@nestjs/swagger` 12 declares peer `^5.5 \|\| ^6`, and editor tooling still lags. Do not take 7.x at baseline |
| Web | Next.js (App Router) | 16.5.x | Turbopack is default; `middleware.ts` is renamed to `proxy.ts`; request APIs are async-only |
| UI runtime | React | 19.3.x | Same line as Expo SDK 58 |
| Styling | Tailwind CSS + shadcn/ui | Tailwind 4.3.x, shadcn CLI 4.x | shadcn components are vendored source, owned by us |
| API | NestJS | 12.7.x | v12 packages are ESM-only |
| ORM | Prisma ORM | **7.10.x, pinned** | npm `latest` for the `prisma` CLI currently points at `8.0.0-rc.*`. A plain `npm i prisma` would install a release candidate. v7 requires a driver adapter (`@prisma/adapter-pg`) |
| Database | PostgreSQL | 18.x (18.7) | 19.0 was released 19 Nov 2026; wait for a few minor releases and RDS maturity. 18 provides native `uuidv7()` |
| Cache / queue store | Valkey or Redis (Redis protocol) | Valkey 8.x on ElastiCache; Redis 8.x locally acceptable | BullMQ supports Valkey and requires `maxmemory-policy=noeviction` |
| Jobs | BullMQ | 6.7.x | Job Schedulers for recurring work |
| Mobile | Expo + React Native | Expo SDK 58 (bundles RN 0.88.2, React 19.3.0) | Use the RN version Expo bundles, not npm `latest` (0.89) |
| Offline store | SQLite via `expo-sqlite` + SQLCipher | 58.0.x | SQLCipher needs the config plugin and a prebuild; without it `PRAGMA key` silently does nothing |
| Object storage | AWS S3 | SDK v3 | ap-south-1 |
| Email | Resend | SDK 6.45.x | Idempotency keys and signed webhooks |
| Push | Firebase Cloud Messaging | `firebase-admin` 14.x | Needs Node ≥ 22 |
| Payments | Razorpay | SDK 2.9.x | Server-side signature verification plus webhooks |
| API docs | OpenAPI via `@nestjs/swagger` | 12.1.x | |
| Realtime | Socket.IO | 4.8.x | Redis adapter when more than one API task runs |
| Validation | Zod | 4.6.x | Shared schemas between API, web and mobile |
| Testing | Jest 30, Supertest 7, Playwright 1.6x, Maestro, k6 | current | Nest 12's new ESM template defaults to Vitest; we stay on Jest as requested, on Node 26 |
| Hosting | AWS, region ap-south-1 (Mumbai) | | DR copies in ap-south-2 (Hyderabad) |
| CI/CD | GitHub Actions | | OIDC to AWS, no static keys |

## 7. Assumptions

Each assumption is safe to build on until the school says otherwise. Questions that must be answered by the school are tracked as open decisions in [29 Technical Risks and Decisions](29-technical-risks-and-decisions.md).

| ID | Assumption |
|---|---|
| A-01 | The school is in India; currency INR, timezone `Asia/Kolkata`, academic year typically April–March (all configurable). |
| A-02 | K-12 school (Nursery to Class XII). Class list is data. |
| A-03 | Design load: 2,500 students, 4,000 guardians, 250 employees, 30 buses, 400 hostel beds. Architecture must hold at 2× without redesign. |
| A-04 | Default language English; UI strings externalised from day one so Hindi or a regional language can be added. |
| A-05 | The school owns its AWS, Razorpay, Resend, Firebase, SMS and WhatsApp accounts; credentials are supplied at deployment. |
| A-06 | Staff have reliable internet on campus except during outages; buses have intermittent mobile data. |
| A-07 | Guardians can receive SMS. Email and app are preferred channels but not guaranteed. |
| A-08 | Grading scheme, report-card layout, fee heads, late-fee rules and leave types are configurable because they differ by board and change yearly. |
| A-09 | Statutory outputs (payroll deductions, UDISE+ data, board formats) are configurable and will be validated by the school's accountant or counsel before first use. This specification is not legal or tax advice. |

## 8. Glossary

| Term | Meaning in this specification |
|---|---|
| Academic year / session | One dated school year, e.g. 2027–28 |
| Term | A subdivision of the academic year used for exams and reporting |
| Class | A grade level, e.g. Class VII |
| Section | A division of a class in a given academic year, e.g. VII-B (2027–28) |
| Enrolment | A student's membership of one section in one academic year |
| Guardian | Parent or other responsible adult linked to a student |
| Employee | Anyone on the school's staff register, teaching or non-teaching |
| Demand / invoice | An amount the school has asked a student account to pay |
| Receipt | Proof of money received |
| Scope | The set of records a permission applies to |
