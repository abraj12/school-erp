# 07. System Architecture

## 1. Style

A **modular monolith**. One NestJS codebase deployed as two processes (API and worker), one Next.js web application, one Expo mobile application, one PostgreSQL database.

Why not microservices: one school, one team, strongly related data (a fee invoice touches students, enrolments, hostel, transport and the ledger in one transaction). Network boundaries would add failure modes and buy nothing at this scale.

## 2. Context diagram

```mermaid
flowchart LR
  subgraph Users
    P[Parents and students]
    T[Teachers and staff]
    A[Administrators]
    V[Website visitors]
    G[Gate and bus devices]
  end

  subgraph ERP["School ERP (AWS ap-south-1)"]
    WEB[Next.js web<br/>staff app, portals, public site]
    API[NestJS API<br/>REST + Socket.IO]
    WRK[NestJS worker<br/>BullMQ processors]
    PG[(PostgreSQL 18)]
    RD[(Valkey / Redis)]
    S3[(S3 private buckets)]
    PDF[Gotenberg<br/>PDF renderer]
    AV[ClamAV<br/>file scanner]
  end

  MOB[Expo mobile app<br/>SQLite offline store]

  P --> MOB
  T --> MOB
  G --> MOB
  P --> WEB
  T --> WEB
  A --> WEB
  V --> WEB
  MOB --> API
  WEB --> API
  API --> PG
  API --> RD
  API --> S3
  WRK --> PG
  WRK --> RD
  WRK --> S3
  WRK --> PDF
  WRK --> AV

  API <--> RZP[Razorpay]
  WRK --> RES[Resend]
  WRK --> FCM[Firebase Cloud Messaging]
  WRK --> SMS[SMS gateway, DLT registered]
  WRK --> WA[WhatsApp Business Platform]
  WRK --> AI[LLM provider, optional]
  GPS[GPS units / driver app] --> API
  BIO[Biometric and RFID readers] --> API
```

## 3. Deployable units

| Unit | Technology | Responsibility | Scales by |
|---|---|---|---|
| `web` | Next.js 16 | Staff app, parent/student/teacher portals, public website. Holds no business logic and no database access | Request volume |
| `api` | NestJS 12 | All business logic, authorisation, REST, Socket.IO, webhooks | Request volume |
| `worker` | NestJS 12 standalone context, same code | Queues: notifications, PDFs, imports, reports, reminders, outbox relay, file scanning | Queue depth |
| `mobile` | Expo SDK 58 | One app, role-based home screens, offline outbox | n/a |
| `gotenberg` | Container | HTML → PDF for receipts, report cards, certificates, ID cards, payslips | Queue depth |
| `clamav` | Container | Malware scan of uploads before they become downloadable | Upload volume |

## 4. Repository layout

One pnpm workspace with Turborepo.

```text
apps/
  api/        NestJS: src/modules/<context>/..., entrypoints main.ts and worker.ts
  web/        Next.js App Router
  mobile/     Expo Router app
packages/
  contracts/  Zod schemas + inferred types for every API request/response
  ui/         Web design-system components (shadcn-based)
  config/     tsconfig, eslint, prettier presets
  testing/    Factories, fixtures, test helpers
prisma/
  schema/     Multi-file Prisma schema, one file per bounded context
  migrations/
docs/
infra/        AWS infrastructure as code
```

## 5. Bounded contexts and module ownership

The 100 functional modules map onto 16 code-level contexts. A module number is a unit of **functionality**; a context is a unit of **code ownership**. Only the owning context writes its tables.

| Context | Folder | Functional modules | Owns |
|---|---|---|---|
| Platform | `platform` | 92, 93 (settings part), 96, 97, 100 | School profile, settings, integrations, feature flags |
| Identity & access | `iam` | 10, 95 | Users, sessions, roles, permissions, devices |
| Audit | `audit` | 94 | Audit events |
| Files | `files` | 56, 77, 98 | File objects, document records, retention |
| People & admissions | `people` | 1, 2, 3, 70, 75 | Persons, students, guardians, applications, alumni |
| Academic structure | `academics` | 4, 5, 6, 9, 13, 93 | Years, terms, classes, sections, subjects, timetable |
| Learning | `learning` | 14, 15, 16, 17, 18, 19, 40 | Homework, courses, materials, question bank, assessments, labs |
| Attendance | `attendance` | 7, 62, 82, 83 | Student and hostel attendance, device events |
| Assessment & results | `results` | 11, 12, 20, 74, 76 | Exams, marks, report cards, achievements, certificates |
| Finance | `finance` | 21, 22, 23, 24, 26, 63, 90 | Fee structures, invoices, payments, ledger, expenses, concessions |
| Procurement & assets | `procurement` | 27, 28, 29, 30 | Vendors, purchase orders, stock, assets |
| HR | `hr` | 8, 25, 51, 52, 53, 54, 55, 57, 58 | Employees, leave, staff attendance, payroll, roster |
| Campus operations | `campus` | 34, 35, 36, 37, 38, 39, 64, 65, 67, 84, 89 | Visitors, gate passes, maintenance, security, health, mess, facilities, QR tokens |
| Residential | `hostel` | 32, 59, 60, 61, 68 | Hostel buildings, rooms, beds, residency, wardens |
| Transport & library | `transport`, `library` | 31, 85; 33 | Fleet, routes, trips, positions; catalogue, loans |
| Engagement & insight | `comms`, `website`, `insights` | 41–50, 66, 69, 71, 72, 73, 78–81, 86, 87, 88, 91, 99 | Notifications, messages, tickets, CMS, calendar, reports, dashboards, AI |

Modules 41, 42, 43 (portals and mobile app) and 91, 99 (dashboards) are **presentation modules**: they own screens and read models, and write only through other contexts' services.

## 6. Resolving overlapping modules

The requested module list contains intentional overlaps. Each pair below has exactly one implementation.

| Overlap | Single owner of the data | What the other module adds |
|---|---|---|
| 4 Academic Year / 93 Academic Session Configuration | 4 owns the year record and its lifecycle | 93 owns terms, working-day pattern, grading-scheme binding and rollover settings |
| 8 Teacher & Staff / 51 Employee | 51 owns the employee record | 8 owns teaching assignments (who teaches what to which section) and the staff directory |
| 21 Fees / 90 Fee Configuration / 63 Hostel Fee | 21 owns invoices and dues | 90 owns fee heads, structures and rules; 63 is a set of fee heads plus residency-driven assignment rules |
| 21 Fees / 22 Payment / 23 Accounts | 21 what is owed; 22 money moving; 23 ledger | One-way posting: 21, 22 → 23 |
| 32 Hostel / 59–68 | 59–68 own the detail | 32 is the hostel landing module: overview, occupancy, cross-module reports |
| 34 Mess & Canteen / 64 Hostel Mess | 34 owns menus, meal sessions, items, POS | 64 adds resident meal plans, resident meal attendance and rebates |
| 35 Visitor / 65 Hostel Visitor | 35 owns visitor visits | 65 adds resident allow-lists, visiting hours and warden approval for visits with `context = HOSTEL` |
| 37 Maintenance / 67 Hostel Maintenance | 37 owns work orders | 67 is a hostel-scoped queue, SLA set and room-inspection checklist |
| 50 Complaint / 66 Hostel Complaint | 50 owns tickets | 66 is a category tree and routing to wardens |
| 48 Announcement / 77 Document & Circular Management | 48 owns the act of publishing to an audience | 77 owns the numbered, versioned document being referred to |
| 56 Staff Document / 77 / 98 Document Storage | 98 owns bytes and file metadata | 56 and 77 own business records that point at files |
| 44–47 channels / 87 Reminders | One notification engine (see [18](18-resend-email-and-notifications.md)) owns delivery | 44–47 are channel adapters; 87 decides *when* to ask the engine to send |
| 20 Performance Analytics / 79 AI Performance / 78 AI Analytics | 20 owns deterministic metrics | 79 adds model-generated risk flags and narratives over 20's metrics; 78 owns the shared AI gateway, prompts, budgets and review queue |
| 86 Automated Reports / 99 Dashboard & Reporting / 91 Admin Dashboard | 99 owns report definitions and execution | 86 schedules and delivers them; 91 is one curated dashboard |
| 88 School Administration / 92 School Configuration / 100 System Settings | Distinct data | 88: governance (committees, approval chains, user lifecycle tasks). 92: facts about the school (profile, branding, numbering). 100: technical behaviour (security policy, limits, flags) |

## 7. Internal structure of a context

```text
modules/finance/
  finance.module.ts
  http/          controllers, guards, DTO mapping (thin)
  application/   use cases; one class per command or query; owns transactions
  domain/        pure rules: fee calculation, state machines (no Nest, no Prisma)
  infra/         Prisma repositories, external clients
  events/        published event types and handlers
  index.ts       the only importable surface for other contexts
```

Rules, enforced by ESLint boundary rules in CI:

- A context imports another context only through its `index.ts`.
- `domain/` imports nothing from `infra/` or `http/`.
- Controllers contain no business logic.
- Cross-context **writes** go through the owning context's application service. Cross-context **reads** for reports may use read-only SQL views owned by `insights`.

## 8. Request lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Guards
  participant H as Controller
  participant U as Use case
  participant D as PostgreSQL
  participant O as Outbox relay
  participant Q as BullMQ

  C->>G: HTTPS request + session
  G->>G: rate limit, authenticate, check permission
  G->>H: request with principal
  H->>U: validated command (Zod)
  U->>U: resolve scope, check state guard
  U->>D: BEGIN
  U->>D: domain writes
  U->>D: insert audit_events
  U->>D: insert outbox_events
  U->>D: COMMIT
  U-->>C: 2xx + resource
  O->>D: poll unpublished outbox rows
  O->>Q: enqueue jobs (notifications, PDFs, projections)
  O->>D: mark published
```

## 9. Domain events and the outbox

Side effects that leave the transaction (notifications, PDFs, search refresh, ledger projections for dashboards) are triggered through a **transactional outbox** table. This guarantees that a rolled-back payment never sends a receipt and a committed payment always eventually does. Handlers are idempotent on `outbox_events.id`.

Ledger postings are **not** asynchronous: they happen in the same transaction as the payment or invoice that causes them.

## 10. Data access

- Prisma 7 with `@prisma/adapter-pg`; raw SQL allowed only in `infra/` for reports, locking and partition management.
- Primary keys: `uuid` generated as UUIDv7.
- Money: `bigint` paise. Never floating point.
- Instants: `timestamptz` in UTC. Calendar facts (attendance date, due date): `date` interpreted in the school timezone.
- Invariants that must survive bugs (no double bed allocation, balanced journals, unique attendance per student per day) are enforced by database constraints, listed in [11](11-database-relationships-and-constraints.md).

## 11. Realtime

Socket.IO namespace `/rt` on the API, authenticated with the same session. Rooms are joined server-side from permissions and scope; clients cannot name a room. Used for: in-app notification badge, live bus positions, gate alerts, long-running job progress. Everything delivered over a socket is also retrievable over REST, so a dropped socket loses nothing.

## 12. Caching

| Data | Cache | Invalidation |
|---|---|---|
| Sessions | Redis, backed by PostgreSQL | Explicit on logout/revoke |
| Effective permissions | Redis per user, 5 min | Version counter bumped on any role change |
| School settings | In-process + Redis | Pub/sub on change |
| Dashboard aggregates | Redis, 60–300 s | TTL |
| Public website pages | Next.js cache + CloudFront | Tag revalidation on publish |
| Financial balances | **Not cached** | n/a |

## 13. Failure posture

| Dependency down | Behaviour |
|---|---|
| Redis / Valkey | API serves requests with sessions read from PostgreSQL; queues pause; outbox rows accumulate and drain on recovery |
| Razorpay | Online payment button disabled with a message; counter collection unaffected |
| Resend / SMS / WhatsApp / FCM | Jobs retry with backoff; in-app notification is always written first |
| S3 | Uploads and downloads fail with a retryable error; other functions unaffected |
| Gotenberg | Document generation jobs retry; underlying records are already committed |
| LLM provider | AI panels show "unavailable"; no core flow depends on AI |
| Campus internet | Offline-capable mobile tasks continue and sync later |

## 14. Maintainability rules

- Prefer one obvious implementation over a configurable framework. Configuration exists only where [06](06-business-logic-and-validation-rules.md) says a school-level choice exists.
- State machines are explicit enums with a transition function in `domain/`, unit-tested exhaustively.
- No generic "workflow engine". Approval chains use one small shared `approvals` service (M088).
- TypeScript: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any` outside test code, API types inferred from `packages/contracts`.
