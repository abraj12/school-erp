# 23. Testing Strategy and Test Cases

## 1. Layers

```mermaid
flowchart TB
  E[End to end<br/>Playwright web, Maestro mobile<br/>~60 critical journeys]
  I[API integration<br/>Jest + Supertest against real PostgreSQL and Valkey<br/>every endpoint: success, validation, permission, scope]
  U[Unit<br/>Jest on domain/ pure logic<br/>calculations, state machines, golden files]
  L[Load: k6, before each major release]
  S[Security: scope matrix in CI, scanning, pre-launch penetration test]
  U --> I --> E
  E --- L
  E --- S
```

## 2. Tools and conventions

| Layer | Tool | Notes |
|---|---|---|
| Unit | Jest 30 on Node 26 | `domain/` has no I/O, so no mocking framework is needed. Node ≥ 24.9 is required for Jest to load NestJS 12's ESM-only packages |
| Integration | Jest + Supertest 7, Testcontainers for PostgreSQL 18 and Valkey | Real migrations, real constraints. External providers replaced by the fakes from [21](21-third-party-integrations.md) |
| Web E2E | Playwright | One `setup` project signs in each role once and saves `storageState`; tests select a role with `test.use`. Role- and label-based locators. `trace: 'on-first-retry'`. Sharded in CI. axe checks on each visited screen |
| Mobile E2E | Maestro | Android on every release branch; iOS before store submission |
| Load | k6 | Scenarios in [26](26-performance-and-scalability.md) |
| Time | Injectable clock | No test depends on the wall clock; timezone fixed to `Asia/Kolkata` plus a UTC run in CI |
| Data | Factories in `packages/testing` | Synthetic only. **Production data is never used in tests** |

## 3. Coverage gates

| Area | Gate |
|---|---|
| `finance/domain`, `results/domain`, payroll calculation | ≥ 95% branch coverage + golden tests |
| State machines | Every allowed and every disallowed transition asserted |
| Endpoints | 100% of routes appear in the permission/scope matrix test |
| Database invariants in [11](11-database-relationships-and-constraints.md) | One integration test per constraint id (C-xx), including a concurrent variant where the rule is about races |
| Overall unit + integration | ≥ 80% lines, as a floor rather than a target |

## 4. Where tests are specified

- **Per module:** the "Testing scenarios" section of each of the 100 modules in [02](02-complete-module-functional-specification.md). Each scenario becomes at least one automated test.
- **Per workflow:** every row in the "Failure scenarios" tables of [32](32-mandatory-workflows.md) becomes an integration or E2E test.
- **Cross-cutting:** the cases below.

## 5. Cross-cutting test cases

### Authorisation and scope

| ID | Case | Expected |
|---|---|---|
| T-SEC-01 | Parent A requests each portal endpoint with Parent B's child id | 404 on all |
| T-SEC-02 | Teacher of VII-A requests roster, marks and attendance of VIII-B | 404 |
| T-SEC-03 | Warden of Hostel 1 submits a roll call for Hostel 2 | 404 |
| T-SEC-04 | Guardian link revoked while a session is open | Next request denied |
| T-SEC-05 | Employee exited while signed in on mobile | Session revoked; app wipes offline data |
| T-SEC-06 | School Admin without health permission opens a health profile | 403 |
| T-SEC-07 | Route added without a permission declaration | CI fails |
| T-SEC-08 | Maker tries to approve their own refund, concession, payroll run | 422 |

### Money

| ID | Case | Expected |
|---|---|---|
| T-FIN-01 | Same webhook delivered 5 times in parallel | One capture, one receipt, one journal entry |
| T-FIN-02 | Browser confirmation and webhook arrive simultaneously | One capture |
| T-FIN-03 | Counter cash and online payment race for one invoice | Invoice paid once; surplus in advance balance |
| T-FIN-04 | 1,000 parallel counter receipts | Receipt numbers gapless and unique |
| T-FIN-05 | Posting dated in a locked month | Rejected by database |
| T-FIN-06 | Random sequence of invoices, payments, refunds, reversals (property test) | Trial balance difference = 0; receivable = open invoice sum |
| T-FIN-07 | Tampered webhook body | 400; no state change |
| T-FIN-08 | Two partial refunds racing to exceed the payment | One rejected |

### Offline and sync

| ID | Case | Expected |
|---|---|---|
| T-OFF-01 | Mark attendance offline, kill app, reopen, reconnect | Applied once |
| T-OFF-02 | Response lost after server commit | Replay returns `DUPLICATE` |
| T-OFF-03 | Two teachers submit the same register offline | First applied, second surfaced as conflict |
| T-OFF-04 | Gate scan of a pass cancelled while the device was offline | Scan recorded, security alert raised |
| T-OFF-05 | SQLCipher unavailable in the build | App refuses to create the offline database |
| T-OFF-06 | Device revoked while it has unsynced operations | Operations rejected server-side; local data wiped |

### Time and calendar

| ID | Case | Expected |
|---|---|---|
| T-TIME-01 | Attendance marked at 00:10 IST (18:40 UTC previous day) | Recorded against the IST date |
| T-TIME-02 | Homework submitted 1 s after deadline | Flagged late or rejected per setting |
| T-TIME-03 | Fine calculation spanning holidays | Uses the single working-day service |
| T-TIME-04 | Admission on 29 February birthdays and age-range checks | Correct age |
| T-TIME-05 | Records around 31 March / 1 April | Correct financial year in numbering |

### Data safety

| ID | Case | Expected |
|---|---|---|
| T-DATA-01 | EICAR test file uploaded | Rejected, never downloadable |
| T-DATA-02 | Name beginning with `=` exported to CSV/XLSX | Escaped |
| T-DATA-03 | Audit row altered directly in the database | Nightly verification alerts |
| T-DATA-04 | Logs scanned after the full E2E suite | No passwords, tokens, OTPs or health text |
| T-DATA-05 | Student import of the same file twice | No duplicate students |

## 6. Critical E2E journeys (must pass to release)

1. Enquiry → application → offer → registration → section allocation.
2. Teacher marks attendance on mobile → parent receives absence alert.
3. Invoice run → parent pays in Razorpay test mode → receipt → reconciliation.
4. Refund request → Principal approval → completion.
5. Exam → marks → moderation → publish → parent views report card → QR verifies.
6. Timetable publish → leave approval → substitution → substitute marks attendance.
7. Homework publish → submit → return → resubmit → evaluate.
8. Payroll prepare → verify → approve → payslip visible to the employee only.
9. Hostel admission → bed allocation → roll call → leave pass → gate out/in.
10. Transport allocation → trip start → boarding → parent live view → trip end.
11. Library issue → late return → fine invoice.
12. Requisition → PO → goods receipt → asset assignment.
13. Parent-teacher message → report → audited moderation.
14. Year clone → promotion run → activation.

## 7. Manual and field testing

Not everything can be automated; these are release checklist items:

- Print receipts, report cards and ID cards on the school's printers.
- Attendance on the oldest phone a teacher actually uses, on campus Wi-Fi and on 4G.
- One bus on one real route with real guardians in a pilot.
- Gate scanning in daylight and at night.
- Biometric/RFID with the real devices.
- Screen-reader and keyboard-only pass over portal and fee payment.

## 8. Definition of done for any feature

1. Acceptance criteria in its module spec are demonstrated.
2. Unit and integration tests exist, including permission and scope cases.
3. Audit events are asserted for its writes.
4. Loading, empty, error and no-permission states exist.
5. OpenAPI is updated and the change is reviewed by a second person.
