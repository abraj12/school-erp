# 31. Final Master Implementation Specification

The entry point for an engineering team picking up this project. It states what to build, in what order, under which non-negotiable rules, and where each detail lives.

## 1. The product in one paragraph

A School ERP for one individual school, owned by ALGIONS AI LABS PRIVATE LIMITED: a Next.js web application (staff ERP, parent/student portal, public website), an Expo mobile app, and a NestJS API with a background worker over one PostgreSQL database, hosted on AWS in India. 100 functional modules. Not SaaS. Not multi-tenant.

## 2. Precedence

If two documents appear to disagree, the order is:

1. This document's non-negotiables (section 3).
2. Database constraints in [11](11-database-relationships-and-constraints.md) and table definitions in [09](09-database-schema.md).
3. Business rules in [06](06-business-logic-and-validation-rules.md) and workflows in [32](32-mandatory-workflows.md).
4. Module specifications in [02](02-complete-module-functional-specification.md).
5. All other documents.

A real conflict is a documentation bug: fix the documents in the same pull request as the code.

## 3. Non-negotiables

1. **One school.** No tenant ids, no school switcher, no subscription logic.
2. **One source of truth per fact.** A context writes only its own tables ([07 §5](07-system-architecture.md#5-bounded-contexts-and-module-ownership)). Overlapping modules share one implementation ([07 §6](07-system-architecture.md#6-resolving-overlapping-modules)).
3. **Deny by default.** Every route declares a permission; scope is applied server-side in the query; out-of-scope is 404.
4. **Audit in the same transaction** as the change it describes.
5. **Money is integer paise, posted double-entry, corrected only by reversal.** Payments are captured only on verified evidence.
6. **Maker is not checker** wherever [04 §5](04-user-roles-and-permission-matrix.md#5-separation-of-duties) says so.
7. **Side effects go through the outbox.** No message or PDF for a rolled-back change.
8. **Children's data rules** in [27 §6](27-privacy-and-compliance.md#6-childrens-data-specific-rules) are requirements, not guidance.
9. **No integration is called done until tested against the real provider or device.**
10. **No production data outside production.**

## 4. Stack

| Layer | Choice |
|---|---|
| Runtime / language | Node.js 26 LTS, TypeScript 6.0 strict |
| Web | Next.js 16.5, React 19.3, Tailwind CSS 4.3, shadcn/ui, TanStack Query |
| API / worker | NestJS 12.7, Zod 4, CASL, pino |
| Data | PostgreSQL 18, Prisma 7.10 with `@prisma/adapter-pg` |
| Cache / jobs / realtime | Valkey 8, BullMQ 6.7, Socket.IO 4.8 |
| Mobile | Expo SDK 58, `expo-sqlite` with SQLCipher |
| Files / documents | S3, ClamAV, Gotenberg |
| Messaging | Resend, FCM, DLT-registered SMS, WhatsApp Business Platform |
| Payments | Razorpay |
| Tests | Jest 30, Supertest 7, Playwright, Maestro, k6 |
| Delivery | GitHub Actions, AWS ECS Fargate, RDS, ElastiCache |

Version notes and compatibility warnings: [01 §6](01-project-overview-and-requirements.md#6-technology-baseline).

## 5. System shape

```mermaid
flowchart TB
  subgraph Clients
    W[Web: staff, portal, public]
    M[Mobile: parents, teachers, field staff]
  end
  subgraph API["NestJS modular monolith"]
    direction LR
    IAM[iam] --- PEO[people]
    PEO --- ACA[academics]
    ACA --- ATT[attendance]
    ATT --- RES[results]
    RES --- FIN[finance]
    FIN --- HR[hr]
    HR --- CAM[campus]
    CAM --- HOS[hostel]
    HOS --- TRL[transport / library]
    TRL --- COM[comms / website / insights]
  end
  subgraph Async["Worker"]
    OB[Outbox relay] --> J[Notifications, PDFs, imports,<br/>reports, reminders, scans]
  end
  DB[(PostgreSQL 18)]
  W --> API
  M --> API
  API --> DB
  DB --> OB
  J --> EXT[Resend, FCM, SMS, WhatsApp, S3]
  API <--> PAY[Razorpay]
```

## 6. Build order

| Phase | Deliver | Read first |
|---|---|---|
| 0 | Foundation: auth, RBAC, audit, files, settings, CI, infra, backups | 07, 11, 16, 24 |
| 1 | Students, guardians, admissions, structure, attendance, announcements | 02 groups A and H, WF-01, WF-02, WF-04, WF-17 |
| 2 | Fees, payments, ledger, approvals, reminders | 02 group C, 06 §6, 17, WF-05 |
| 3 | Exams, results, timetable, homework, certificates, mobile app | 02 group B, 15, WF-03, WF-06, WF-07, WF-08 |
| 4 | HR, payroll, procurement, library, campus operations | 02 groups D and F, WF-09, WF-14, WF-15 |
| 5 | Hostel, mess, transport, GPS | 02 group G, 19, 20, WF-10 to WF-13 |
| 6 | LMS, assessments, messaging, website, appraisals | 02 groups B, E, H, WF-16 |
| 7 | Biometric, RFID, AI | 02 group I, 21, 27 |
| 8 | Hardening and launch | 23, 25, 26, 30, WF-18 |

Detail, estimates and exit criteria: [28](28-development-roadmap.md).

## 7. How to implement one module

1. Read the module's section in [02](02-complete-module-functional-specification.md), its tables in [09](09-database-schema.md) and any constraints tagged in [11](11-database-relationships-and-constraints.md).
2. Write the Prisma models and migration, including hand-written SQL for partial indexes and exclusion constraints.
3. Define request/response schemas in `packages/contracts`.
4. Write `domain/` logic test-first: state machine and calculations.
5. Write use cases with permission, scope, state guard, audit and outbox.
6. Add controllers; register permissions; confirm the scope-matrix test covers the new routes.
7. Build screens from the five patterns in [08 §7](08-frontend-architecture-and-pages.md#7-standard-screen-patterns) with all required states from [13 §7](13-ui-ux-design-system.md#7-states-every-screen-must-have).
8. Automate each of the module's testing scenarios; demonstrate each acceptance criterion.

## 8. Where to find the answer

| Question | Document |
|---|---|
| What does module X do? | [02](02-complete-module-functional-specification.md) |
| When is feature Y built? | [03](03-module-features-and-subfeatures.md) |
| Can role R do action A? | [04](04-user-roles-and-permission-matrix.md) |
| How is Z calculated? | [06](06-business-logic-and-validation-rules.md) |
| Which table holds this? | [09](09-database-schema.md), [10](10-entity-relationship-diagrams.md) |
| What must the database enforce? | [11](11-database-relationships-and-constraints.md) |
| What is the endpoint? | [12](12-api-architecture-and-endpoints.md) |
| What should the screen look like? | [08](08-frontend-architecture-and-pages.md), [13](13-ui-ux-design-system.md), [14](14-dashboard-specifications.md) |
| What happens when it fails? | [32](32-mandatory-workflows.md) |
| Should we use library L? | [22](22-open-source-research.md) |
| How do we test it? | [23](23-testing-strategy.md) |
| How do we ship it? | [24](24-cicd-and-aws-deployment.md), [30](30-production-readiness-checklist.md) |
| Has this been decided? | [29](29-technical-risks-and-decisions.md) |

## 9. Clarifications that are already answered

| You might ask | Answer |
|---|---|
| Should I add `school_id` for the future? | No |
| Where does hostel billing live? | In the standard fee engine (M021/M090); M063 adds assignment rules |
| Is a hostel complaint a different table from a school complaint? | No. `tickets` with a hostel category |
| Can an accountant edit a wrong receipt? | No. Reverse it with approval and record a new one |
| What if a teacher is also a parent? | One `persons` row, one `users` row, two roles |
| What does a user see for a record outside their scope? | 404 |
| Can the app work fully offline? | No. Only the tasks in [15 §2](15-mobile-application-architecture.md#2-what-works-offline) |
| Do we store fingerprints? | No. Devices match locally and send an id |
| Can AI change a grade or flag a family as likely to default? | No |
| What rounding do fees use? | Half-up to the paisa |
| Which timezone decides "today"? | The school's, default `Asia/Kolkata` |
| What if an open decision is still unanswered when I reach it? | Use the working default in [29 §2](29-technical-risks-and-decisions.md#2-open-decisions) and keep it configurable |

## 10. Definition of complete

The system is complete when every module's acceptance criteria are demonstrated, all 18 workflows in [32](32-mandatory-workflows.md) pass including their failure scenarios, and every blocker in [30](30-production-readiness-checklist.md) is ticked.
