# 28. Development Roadmap

Recommended build order for all 100 modules. Module-to-phase assignment matches [03](03-module-features-and-subfeatures.md). Development starts only after this documentation has been reviewed and approved.

## 1. Sequencing logic

1. Permissions, audit and files come first, because retrofitting them into 100 modules is far more expensive than building on them.
2. Money comes early, because it has the highest correctness risk and needs the longest time under real use before year-end.
3. Anything that needs hardware or a vendor decision comes late, so those decisions do not block the core.
4. AI comes last, because it needs real data and nothing depends on it.

## 2. Phases

Durations are planning estimates for a team of about 4 full-stack engineers, 1 mobile engineer, 1 QA engineer and a part-time designer and DevOps engineer. They have not been validated against a real team and should be re-estimated by whoever will do the work.

| Phase | Name | Modules | Estimate | Exit criterion |
|---|---|---|---|---|
| 0 | Foundation | M010, M092, M094, M095, M096, M097, M098, M100 + repo, CI, infra, design system | 6 weeks | An admin signs in with MFA on staging; a route without a permission fails CI; a restore drill has passed once |
| 1 | Core records and daily basics | M001, M002, M003, M004 (no promotion), M005, M006, M007 (web), M008, M009, M041 (basic), M042 (basic), M044, M046, M047 (in-app), M048, M051, M070, M072, M089, M093 | 12 weeks | WF-01, WF-02, WF-17 pass E2E; attendance with absence SMS works for one pilot section |
| 2 | Money | M021, M022, M023, M024, M026, M087, M088, M090, M091, M099 | 10 weeks | WF-05 passes E2E including webhook races; one month of parallel running matches the school's existing books |
| 3 | Academics and mobile | M011, M012, M013, M014, M017, M020, M071, M076, M077, M084, M043, M004 promotion, M007 offline, M047 push | 12 weeks | WF-03, WF-04, WF-06, WF-07, WF-08 pass; app in closed testing on both stores |
| 4 | Staff and campus operations | M025, M027, M028, M029, M030, M033, M035, M036, M037, M038, M039, M050, M052, M053, M054, M056, M057, M058 | 12 weeks | WF-09, WF-14, WF-15 pass; one payroll month run in parallel matches the existing payroll |
| 5 | Residential and transport | M031, M032, M034, M059, M060, M061, M062, M063, M064, M065, M066, M067, M068, M085 | 10 weeks | WF-10 to WF-13 pass; one bus route and one hostel floor piloted |
| 6 | Engagement and learning | M015, M016, M018, M019, M040, M045, M049, M055, M069, M073, M074, M075, M086 | 10 weeks | WF-16 passes; public website live |
| 7 | Hardware and intelligence | M078, M079, M080, M081, M082, M083 | 6 weeks | Biometric/RFID verified on real devices; AI features enabled only after OD-07 |
| 8 | Hardening and launch | All | 6 weeks | [30 Production Readiness Checklist](30-production-readiness-checklist.md) complete |

Sequential total: about 84 weeks. Phases 4–6 contain independent work that a larger team can run in parallel.

## 3. Module dependencies between phases

```mermaid
flowchart TD
  P0[Phase 0<br/>Foundation] --> P1[Phase 1<br/>Core records]
  P1 --> P2[Phase 2<br/>Money]
  P1 --> P3[Phase 3<br/>Academics and mobile]
  P2 --> P4[Phase 4<br/>Staff and campus ops]
  P3 --> P4
  P2 --> P5[Phase 5<br/>Residential and transport]
  P3 --> P5
  P4 --> P5
  P3 --> P6[Phase 6<br/>Engagement and learning]
  P4 --> P7[Phase 7<br/>Hardware and AI]
  P5 --> P7
  P6 --> P8[Phase 8<br/>Hardening and launch]
  P7 --> P8
```

## 4. Phase 0 detail (first things to do)

1. Review and approve this documentation; record answers to the open decisions that block Phases 0–2.
2. Compatibility spike: install the pinned stack together (Node 26, TypeScript 6.0, NestJS 12 + Jest 30, Prisma 7.10, Next.js 16.5, Expo 58) and record any pin changes in doc 01.
3. Scaffold the monorepo with boundary lint rules.
4. CI with lint, typecheck, tests and scans.
5. Infrastructure as code for staging.
6. Database baseline: platform, identity, audit and files tables with constraints.
7. Authentication, sessions, MFA, permission guard and the scope-matrix test harness.
8. File service with scanning.
9. Design tokens and the five screen patterns.
10. Backups on staging and the first restore drill.

## 5. Go-live strategy

- The school can go into production after **Phase 3** with core records, fees and academics, and take later phases as incremental releases. Waiting for all 100 modules before first real use is the riskier option.
- Align the first production cut-over with the start of an academic year or term.
- Run fees and payroll in parallel with the existing process for at least one full cycle each.
- DPDP obligations expected from May 2027 (see [27](27-privacy-and-compliance.md)) apply whichever phase is live; consent capture is in Phase 1 for that reason, and data-rights self-service must not be left to the end if real data is loaded before then.

## 6. School-side work that runs in parallel

| Needed by | Item |
|---|---|
| Phase 0 end | AWS account; domain; answers to OD-17, OD-18 |
| Phase 1 start | DLT registration for SMS (can take weeks); data from existing systems for import (OD-15); board and grading details (OD-01) |
| Phase 2 start | Razorpay KYC; chart of accounts; fee policies (OD-05, OD-06, OD-11, OD-13) |
| Phase 3 start | Apple Developer and Google Play accounts (OD-19); report-card format samples |
| Phase 4 start | Salary structures and statutory details (OD-02) |
| Phase 5 start | GPS decision (OD-09); hostel and route data |
| Phase 7 start | Device models (OD-08); AI decision (OD-07) |
