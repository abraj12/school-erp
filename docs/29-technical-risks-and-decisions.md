# 29. Technical Risks and Decisions

## 1. Decisions taken in this specification

These are settled unless the review changes them. Each can be revisited, but the rest of the documents assume them.

| ID | Decision | Alternatives considered | Why |
|---|---|---|---|
| D-01 | Single-school system, no tenancy of any kind | Multi-tenant "just in case" | Explicit requirement; tenancy would add cost to every table and query |
| D-02 | Modular monolith (API + worker) | Microservices | One team, one school, strongly transactional data |
| D-03 | Opaque server-side sessions | JWT access/refresh tokens | Immediate revocation matters more than statelessness here |
| D-04 | One person record with role records | Separate student/parent/staff identities | Avoids duplicates; a teacher can also be a parent |
| D-05 | Per-year enrolment rows | Class and section columns on the student | Preserves history across promotions |
| D-06 | Integer paise + double-entry ledger, reversal-only corrections | Editable payment records | Auditability |
| D-07 | Transactional outbox for side effects | Fire-and-forget after commit | No lost receipts, no messages for rolled-back changes |
| D-08 | Shared engines for tickets, work orders, visitors, fees, approvals, files, notifications | Separate hostel versions | The module list overlaps; duplicating would create two sources of truth |
| D-09 | Offline only for six field tasks | General offline-first app | Keeps conflict handling small and testable |
| D-10 | HTML templates rendered by Gotenberg for PDFs | pdfmake, client-side PDF | Indic scripts and consistent output |
| D-11 | PostgreSQL constraints for race-prone invariants | Application checks only | Beds, receipts and seats must be correct under concurrency |
| D-12 | TypeScript 6.0, Prisma 7.10, PostgreSQL 18 at baseline | TS 7.0, Prisma 8 RC, PostgreSQL 19.0 | Peer-dependency support, release maturity |
| D-13 | Jest 30 for tests | Vitest (NestJS 12's new ESM default) | Requested stack; workable on Node 26. Revisit if ESM friction is high in the spike |
| D-14 | AI features optional, off by default, human-reviewed | AI in core flows | Children's data and reliability |
| D-15 | The ERP never initiates payouts | Payout API integration | A human executes bank payments from approved records |

## 2. Open decisions

Things this specification cannot decide for the school. Each has a **working default** so development is not blocked before its "needed by" phase.

| ID | Question | Who decides | Needed by | Working default until answered |
|---|---|---|---|---|
| OD-01 | Which board (CBSE, CISCE, state, IB/IGCSE) and its grading and report-card rules? | Principal | Phase 3 | Configurable percentage bands; generic report card |
| OD-02 | Which state, and which statutory payroll deductions apply? | Accountant | Phase 4 | Configurable components, no statutory presets |
| OD-03 | Which languages besides English for parents and printed documents? | Management | Phase 3 | English only, strings externalised |
| OD-04 | SMS provider and WhatsApp route (Meta direct or a BSP)? | Management | SMS: Phase 1. WhatsApp: Phase 6 | Adapter with a fake; parents cannot use OTP login in production until SMS exists |
| OD-05 | Who bears payment-gateway charges, and are partial payments allowed? | Management, Accountant | Phase 2 | School bears charges; partial payments off |
| OD-06 | Is the ERP ledger the book of record, or does Tally remain so? | Accountant, auditor | Phase 2 | ERP keeps a full ledger and provides an export |
| OD-07 | Will AI features be used, with which provider, and may minimised data leave India? | Management, counsel | Phase 7 | AI off |
| OD-08 | Which biometric terminals and RFID readers, if any? | Management | Phase 7 | Manual and QR attendance |
| OD-09 | GPS source: driver phones, new trackers with Traccar, or existing tracker vendor? | Transport, Management | Phase 5 | Driver app |
| OD-10 | From which class do students get their own login? | Principal | Phase 3 | Class IX and above |
| OD-11 | GST applicability to any fee head; receipt and invoice wording? | Accountant | Phase 2 | No GST lines |
| OD-12 | May results or certificates ever be withheld for unpaid fees? (This may be restricted by board or state rules.) | Principal, counsel | Phase 3 | Results are never withheld; a transfer certificate shows dues as a clearance item with Principal override |
| OD-13 | Late-fee amounts, caps and refund policy, within any fee-regulation limits? | Management, Accountant | Phase 2 | Late fees off; refunds by Principal approval |
| OD-14 | Which meeting product for online classes? | Principal | Phase 6 | Teachers paste links |
| OD-15 | What existing data must be migrated, from which systems, how far back? | Management | Phase 1 | Current students, guardians, staff and opening fee balances |
| OD-16 | Confirmed retention periods and parental-consent method? | Counsel | Before production data is loaded | Proposed table in [27](27-privacy-and-compliance.md) |
| OD-17 | Hosting budget: Multi-AZ from day one, and who operates the system after launch? | ALGIONS AI LABS, school management | Phase 0 | Multi-AZ production, ALGIONS operates |
| OD-18 | Actual school size (students, staff, buses, beds) and whether hostel and transport exist? | Management | Phase 0 | Assumption A-03 |
| OD-19 | Under whose developer accounts and name is the app published? | ALGIONS AI LABS, school | Phase 3 | School-owned accounts |

## 3. Risks

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-01 | Scope: 100 modules is a multi-year-sized product for a small team; a big-bang launch slips | High | High | Phased roadmap with production use after Phase 3; "Later" subfeatures in doc 03 |
| R-02 | Incorrect financial postings or double captures | Medium | High | DB constraints, property tests, parallel run for a full month |
| R-03 | Cross-family data leak through a scope bug | Medium | Critical | Scope in queries, generated scope-matrix tests, 404 policy, penetration test |
| R-04 | New major versions (NestJS 12 ESM-only, Prisma 7 adapters, TanStack Table 9, Expo 58) interact badly | Medium | Medium | Phase 0 compatibility spike before feature work; documented fallbacks (Node 24, table v8) |
| R-05 | Data migration from spreadsheets is dirty | High | Medium | Dry-run importers with error files; reconciliation reports signed off by the office |
| R-06 | Low adoption by teachers | Medium | High | 30-second attendance target, pilot with a few teachers, offline support |
| R-07 | DLT registration or WhatsApp template approval takes longer than expected | High | Medium | Start in Phase 0; in-app and email do not depend on them |
| R-08 | App-store review of driver background location | Medium | Medium | Disclosures prepared early; fallback to hardware trackers |
| R-09 | Biometric/GPS hardware protocols are undocumented or closed | Medium | Low | Choose hardware only after receiving protocol docs; core works without them |
| R-10 | DPDP obligations from May 2027 arrive before the product's privacy features are complete | Medium | High | Consent in Phase 1; counsel review before loading real data |
| R-11 | A safety notification is not delivered | Low | Critical | Multiple channels, escalation ladder, UI prompts to phone; the system is documented as an aid, not the only safeguard |
| R-12 | Key-person dependency for operations and restores | Medium | High | Runbooks, IaC, two named operators, monthly drills |
| R-13 | Stale dependencies (`exceljs` has had no push since January 2025) | Medium | Low | Wrapped behind an interface; re-evaluate in Phase 0 |
| R-14 | Result-day or fee-day traffic spikes | Medium | Medium | k6 scenarios P-02 and P-05 as release gates; scheduled scale-up |
