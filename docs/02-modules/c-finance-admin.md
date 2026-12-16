# Module specifications C: Finance and administration (M021–M030)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`. Financial flows are detailed in [17](../17-fees-and-financial-workflows.md).

## M021 Fees Management

**Purpose.** Own what each student owes: fee assignments, invoices, dues and outstanding balances.

**Complete features**
- Invoice generation runs per period with preview, approval and idempotent execution.
- Ad-hoc invoices (excursion, damage charge).
- Concessions and late fees as explicit invoice lines.
- Student fee statement across years; family view across siblings.
- Advance (credit) balance and its application to new invoices.
- Defaulter list, ageing report, class-wise and head-wise collection reports.
- Invoice cancellation with reversing ledger entry.

**Workflow.** Structures approved (M090) → run previewed → approved → invoices `ISSUED` → payments move them to `PARTIALLY_PAID` / `PAID`. Full steps: [WF-05](../32-mandatory-workflows.md#wf-05-fee-generation-payment-refunds-and-reconciliation).

**User roles.** Accountant: manage. Principal: read, approve cancellations. Admin: read. Student: own. Parent: linked. Others: per matrix.

**Pages and screens.** Invoice runs; invoices list; invoice detail; student statement; family statement; defaulters; ageing.

**Database entities.** `invoices`, `invoice_lines`, `invoice_runs`, `fee_assignments`, `advance_balances_movements`, `journal_entries`.

**API requirements**
- `POST /invoice-runs` (preview), `POST /invoice-runs/{id}/approve`
- `GET|POST /invoices`, `POST /invoices/{id}/cancel`
- `GET /students/{id}/fee-statement`, `GET /reports/defaulters`

**Business rules**
- The same student, fee head and period is never billed twice (constraint C-35).
- An issued invoice is immutable; changes are a cancellation plus a new invoice, or an adjustment line on a later invoice.
- An invoice with allocated payments cannot be cancelled until the allocations are moved to advance balance.
- Issuing posts Dr Fees Receivable / Cr Income in the same transaction.

**Related module dependencies.** M001, M022, M023, M026, M031, M033, M063, M087, M090.

**Notifications.** Parent: invoice issued, due reminder, overdue, invoice cancelled.

**Testing scenarios**
1. Running April generation twice produces no additional invoices.
2. A student who joined on 20 July is pro-rated according to the structure's due rule.
3. Cancelling an invoice posts an exact reversal and the trial balance still balances.

**Acceptance criteria**
- [ ] Sum of open invoice balances equals the Fees Receivable ledger balance at any time.
- [ ] A parent sees one total payable per child with a line-by-line explanation.

## M022 Payment Management

**Purpose.** Record all money received from students and applicants and all money refunded to them, online and offline, exactly once.

**Complete features**
- Razorpay checkout for invoices and application fees, confirmed by server-side signature check and webhook.
- Counter collection: cash, cheque, demand draft, bank transfer, UPI, POS.
- Partial payments and allocation across multiple invoices and siblings.
- Gapless receipt numbering and PDF receipts with QR verification.
- Cheque lifecycle including bounce.
- Refund requests, approval, execution and tracking.
- Settlement import and reconciliation; daily cashier closing.

**Workflow.** `INITIATED → PENDING → CAPTURED` or `FAILED` / `EXPIRED`; later `BOUNCED` or `REVERSED`. Refund `REQUESTED → APPROVED → PROCESSING → COMPLETED`. See [WF-05](../32-mandatory-workflows.md#wf-05-fee-generation-payment-refunds-and-reconciliation).

**User roles.** Accountant: collect, reconcile, create refunds. Principal: approve refunds. Parent: pay, request refund. Student: pay if enabled.

**Pages and screens.** Collect payment; online checkout; receipts; refunds queue; cheque register; reconciliation workbench; cashier closing.

**Database entities.** `payments`, `payment_allocations`, `refunds`, `settlements`, `reconciliation_items`, `cash_closings`, `webhook_events`, `number_sequences`.

**API requirements**
- `POST /payments/online-orders`, `POST /payments/online-confirmations`, `POST /webhooks/razorpay`
- `POST /payments/counter`, `POST /payments/{id}/bounce`, `GET /payments/{id}/receipt`
- `POST /refunds`, `POST /refunds/{id}/decision`, `GET|POST /reconciliation`, `POST /cash-closings`
- All money-creating `POST`s require an `Idempotency-Key` header.

**Business rules**
- A payment is `CAPTURED` only on verified provider evidence or an authorised counter entry. A client-reported success is never sufficient.
- The amount for an online order is computed on the server from invoice balances; client-supplied amounts are ignored except for permitted partial payment within configured limits.
- Refund maker and approver are different users.
- Receipts are never deleted; a reversal produces its own document.

**Related module dependencies.** M002, M021, M023, M034, M046, M084, M096.

**Notifications.** Parent: payment received with receipt, payment failed, cheque bounced, refund status. Accountant: reconciliation mismatch, webhook failures. Principal: refund awaiting approval.

**Testing scenarios**
1. Webhook delivered three times creates one payment and one receipt.
2. Browser closed after paying; webhook alone completes the payment.
3. Forged webhook signature is rejected and logged.
4. Parent pays online while the accountant collects cash for the same invoice; the second money goes to advance balance, not a double allocation.

**Acceptance criteria**
- [ ] Day-end: captured payments = receipts issued = ledger bank/cash debits, to the paisa.
- [ ] Card data never touches ERP servers.

## M023 Accounts Management

**Purpose.** Keep the school's books as a double-entry ledger fed by operational modules.

**Complete features**
- Chart of accounts with hierarchy.
- Automatic postings from invoices, payments, refunds, expenses, payroll, purchases.
- Manual journal vouchers and reversals with approval.
- Period locking.
- Trial balance, income and expenditure, receipts and payments, balance sheet, ledger drill-down to source document.
- Export for the school's auditor and for Tally-compatible import (CSV/XML).

**Workflow.** Source event → journal entry in the same transaction → month-end review → period lock. Corrections after lock are dated in the open period.

**User roles.** Accountant: manage. Principal: read, approve reversals and unlocks. Admin: no default access.

**Pages and screens.** Chart of accounts; journal; voucher entry; ledger view; trial balance; financial statements; period locks; export.

**Database entities.** `ledger_accounts`, `journal_entries`, `journal_lines`, `period_locks`.

**API requirements**
- `CRUD /ledger-accounts`, `GET|POST /journal-entries`, `POST /journal-entries/{id}/reverse`
- `GET /reports/trial-balance`, `GET /reports/income-expenditure`, `GET /reports/balance-sheet`, `POST /period-locks`, `POST /accounts/exports`

**Business rules**
- Every entry balances (C-30) and is immutable (C-32).
- No posting on or before a locked date (C-34).
- Financial year (April–March by default) is independent of the academic year.

**Related module dependencies.** M021, M022, M024, M025, M028, M030, M094.

**Notifications.** Principal: reversal awaiting approval. Accountant: month-end lock reminder.

**Testing scenarios**
1. Property test: any generated sequence of invoices, payments, refunds and cancellations leaves the trial balance at zero difference.
2. Posting dated inside a locked month is rejected by the database.

**Acceptance criteria**
- [ ] Every figure on a financial statement drills down to the source documents that compose it.

## M024 Expense Management

**Purpose.** Capture, approve and pay the school's operating expenses against categories and budgets.

**Complete features**
- Expense claims and bills with attachments, category, department and vendor or employee.
- Approval chains by amount.
- Payment recording and ledger posting.
- Department and category budgets with utilisation.
- Duplicate-bill warning (same vendor, amount and bill date).

**Workflow.** `DRAFT → SUBMITTED → APPROVED → PAID`, or `REJECTED` / `CANCELLED`. Approval posts the liability; payment clears it.

**User roles.** Any employee: submit own claims. Accountant: manage and pay. VP: approve within limit. Principal: approve.

**Pages and screens.** My claims; expenses list; approval inbox; record payment; budget vs actual.

**Database entities.** `expenses`, `expense_categories`, `budgets`, `approval_requests`, `journal_entries`, `files`.

**API requirements**
- `CRUD /expenses`, `POST /expenses/{id}/submit`, `POST /expenses/{id}/decision`, `POST /expenses/{id}/pay`
- `CRUD /budgets`, `GET /reports/budget-utilisation`

**Business rules**
- The submitter cannot approve the expense.
- Exceeding a budget does not block; it requires Principal approval and is flagged.
- Paid expenses can only be reversed, not edited.

**Related module dependencies.** M009, M023, M027, M028, M088.

**Notifications.** Approver: pending expense. Submitter: approved, rejected with reason, paid.

**Testing scenarios**
1. An expense above the VP limit routes to the Principal.
2. Submitting the same vendor bill twice shows the duplicate warning.

**Acceptance criteria**
- [ ] Every paid expense has an approver, a posting and, above a configured amount, an attached bill.

## M025 Payroll & Salary Management

**Purpose.** Calculate, approve, post and publish monthly staff salaries.

**Complete features**
- Configurable salary components (earnings, deductions, employer contributions) and effective-dated structures per employee.
- Monthly run pulling attendance, approved leave and loss-of-pay days.
- One-off additions and recoveries with reason.
- Variance report against the previous month.
- Three-step approval; ledger posting; bank payment file export; payslip PDFs.
- Statutory fields (PF, ESI, professional tax, TDS) as configurable components to be validated by the school's accountant.

**Workflow.** `DRAFT → PREPARED → VERIFIED → APPROVED → POSTED → PAID`. See [WF-09](../32-mandatory-workflows.md#wf-09-teacher-recruitment-to-payroll-processing).

**User roles.** HR: prepare. Accountant: verify, post, mark paid. Principal: approve. Employee: own payslips.

**Pages and screens.** Components; employee salary structures; payroll runs; run review with variance; bank file; my payslips.

**Database entities.** `salary_components`, `salary_structures`, `payroll_runs`, `payslips`, `employee_bank_accounts`, `staff_attendance`, `journal_entries`.

**API requirements**
- `CRUD /salary-components`, `GET|POST /employees/{id}/salary-structures`
- `POST /payroll-runs`, `POST /payroll-runs/{id}/transitions`, `GET /payroll-runs/{id}/variance`, `GET /payroll-runs/{id}/bank-file`, `GET /me/payslips`

**Business rules**
- Preparer, verifier and approver are three different users.
- One non-cancelled run per month (C-13).
- A payslip snapshot is immutable after `APPROVED`; later corrections are adjustments in a later month.
- Compensation data needs `employees.compensation.read`.

**Related module dependencies.** M023, M051, M052, M053, M056, M088, M098.

**Notifications.** Next approver at each step. Employee: payslip available (no amounts in the message body).

**Testing scenarios**
1. Golden tests for mid-month joiner, mid-month exit, unpaid leave and a salary revision effective mid-month.
2. The preparer attempts to approve and is refused.
3. A teacher requests a colleague's payslip id and receives 404.

**Acceptance criteria**
- [ ] Sum of net pay on payslips equals the bank file total and the salary-payable posting.

## M026 Scholarship & Concession Management

**Purpose.** Grant and track reductions in fees under defined, approved schemes.

**Complete features**
- Schemes: merit, need-based, sibling, staff ward, RTE; flat or percentage; applicable fee heads; optional budget.
- Proposal with evidence, approval, revocation.
- Automatic application as concession lines during invoice runs.
- Yearly renewal review list.
- Scheme utilisation reporting.

**Workflow.** `PROPOSED → APPROVED` or `REJECTED`; `APPROVED → REVOKED` with effective date. Approved awards apply to invoices generated afterwards.

**User roles.** Accountant: propose. Principal (VP within limit): approve. Parent/student: see own awards.

**Pages and screens.** Schemes; awards list; award proposal; approval inbox; renewal review; utilisation report.

**Database entities.** `scholarship_schemes`, `scholarship_awards`, `invoice_lines`, `approval_requests`.

**API requirements**
- `CRUD /scholarship-schemes`, `GET|POST /scholarship-awards`, `POST /scholarship-awards/{id}/decision`, `POST /scholarship-awards/{id}/revoke`

**Business rules**
- Total concessions on a fee head cannot exceed that head's charge.
- Stacking order of multiple awards is fixed: percentage schemes first on the original amount, then flat.
- Revocation never changes already issued invoices.

**Related module dependencies.** M001, M021, M023, M088, M090.

**Notifications.** Parent: award approved or revoked. Principal: awards awaiting approval.

**Testing scenarios**
1. A 50% merit award plus a ₹2,000 sibling award on ₹10,000 yields ₹3,000 payable.
2. An award that would take a scheme over budget is flagged at approval.

**Acceptance criteria**
- [ ] Every concession line on an invoice links to an approved award.

## M027 Vendor Management

**Purpose.** Maintain suppliers and service providers used for purchases and expenses.

**Complete features**
- Vendor profile with GSTIN, contacts, encrypted bank and PAN details, documents.
- Block/unblock with reason.
- Purchase and payment history per vendor; outstanding payables.
- Simple performance notes (delivery, quality).

**Workflow.** Created by Accountant → verified → usable on POs and expenses → blocked when required, which stops new POs but keeps history.

**User roles.** Accountant: manage. Principal: read, unblock. Store Keeper: read.

**Pages and screens.** Vendors list; vendor profile; vendor ledger.

**Database entities.** `vendors`, `purchase_orders`, `expenses`, `journal_lines`.

**API requirements**
- `CRUD /vendors`, `POST /vendors/{id}/block`, `POST /vendors/{id}/unblock`, `GET /vendors/{id}/ledger`

**Business rules**
- A change to vendor bank details requires a second user's confirmation before the next payment.
- A blocked vendor cannot receive a new purchase order.

**Related module dependencies.** M023, M024, M028, M098.

**Notifications.** Principal: vendor bank details changed.

**Testing scenarios**
1. Creating a PO for a blocked vendor is rejected.
2. Bank account values are masked in list and detail responses.

**Acceptance criteria**
- [ ] Vendor payable balance equals the sum of that vendor's unpaid approved bills.

## M028 Purchase Management

**Purpose.** Control buying from requisition through purchase order to goods received and billed.

**Complete features**
- Departmental requisitions; approval by amount.
- Purchase orders with lines and taxes; PDF to vendor.
- Partial and complete goods receipts with accepted and rejected quantities.
- Three-way check: PO, goods receipt, vendor bill.
- Received consumables go to stock; received capital items create asset records.

**Workflow.** Requisition → approval → PO `DRAFT → APPROVED → SENT → PARTIALLY_RECEIVED → RECEIVED → CLOSED`. See [WF-15](../32-mandatory-workflows.md#wf-15-inventory-purchasing-and-asset-allocation).

**User roles.** Employees: raise requisitions. Store Keeper: receive. Accountant: create PO, match bills. Principal: approve.

**Pages and screens.** Requisitions; PO list and editor; goods receipt; bill matching.

**Database entities.** `purchase_requisitions`, `purchase_orders`, `purchase_order_lines`, `goods_receipts`, `goods_receipt_lines`, `approval_requests`.

**API requirements**
- `CRUD /purchase-requisitions`, `CRUD /purchase-orders`, `POST /purchase-orders/{id}/transitions`, `POST /purchase-orders/{id}/goods-receipts`, `POST /purchase-orders/{id}/bill-match`

**Business rules**
- Received quantity cannot exceed ordered quantity without PO amendment and re-approval.
- The PO approver cannot record its goods receipt.
- A vendor bill that exceeds received value is held for Principal decision.

**Related module dependencies.** M023, M024, M027, M029, M030, M088.

**Notifications.** Requester: approved, items arrived. Approver: pending. Accountant: receipt recorded, bill mismatch.

**Testing scenarios**
1. Two partial receipts totalling the ordered quantity move the PO to `RECEIVED`.
2. Retrying a goods-receipt request with the same idempotency key does not double stock.

**Acceptance criteria**
- [ ] No vendor payment for goods is possible without a matching approved PO and receipt, except through a flagged Principal override.

## M029 Inventory Management

**Purpose.** Track consumable stock across school stores.

**Complete features**
- Item master with units, categories and reorder levels; multiple stores.
- Movement ledger: receipt, issue, return, transfer, adjustment, write-off.
- Staff item requests and issue.
- Low-stock list and alerts; stock count (physical verification) with variance posting.

**Workflow.** Goods receipt increases stock → staff request → store keeper issues → periodic count → variance adjustment with reason.

**User roles.** Store Keeper: manage. Employees: request. Accountant, Principal: read, approve write-offs.

**Pages and screens.** Items; stock by store; issue desk; item requests; stock count; low stock.

**Database entities.** `inventory_items`, `stores`, `stock_movements`, `item_requests`.

**API requirements**
- `CRUD /inventory/items`, `GET /inventory/stock`, `POST /inventory/movements`, `GET|POST /inventory/requests`, `POST /inventory/requests/{id}/issue`, `POST /inventory/counts`

**Business rules**
- On-hand quantity is the sum of movements and cannot go below zero (checked under row lock).
- Write-offs above a configured value need Principal approval.

**Related module dependencies.** M028, M030, M034, M040, M084, M087.

**Notifications.** Store Keeper: low stock, new request. Requester: issued or rejected.

**Testing scenarios**
1. Two simultaneous issues of the last ten units: one succeeds.
2. A stock count showing 3 fewer units creates a −3 adjustment with the counter's name.

**Acceptance criteria**
- [ ] For any item and date, on-hand quantity can be explained movement by movement.

## M030 Asset Management

**Purpose.** Track durable assets, who or which room holds them, and their condition over their life.

**Complete features**
- Asset register with tag, serial, cost, warranty and QR label.
- Assignment to employee or room; return; transfer history.
- Link to maintenance work orders and preventive schedules.
- Physical verification by QR scan.
- Loss and disposal with approval and ledger posting.

**Workflow.** `IN_STORE → ASSIGNED ⇄ IN_STORE`, `→ IN_REPAIR`, `→ LOST | DISPOSED`. See [WF-15](../32-mandatory-workflows.md#wf-15-inventory-purchasing-and-asset-allocation).

**User roles.** Store Keeper: manage. Employees: see assets held. Accountant: disposals. Principal: approve disposal.

**Pages and screens.** Asset register; asset detail; assign/return; verification scan; disposal requests.

**Database entities.** `assets`, `asset_assignments`, `inventory_items`, `work_orders`, `qr_tokens`.

**API requirements**
- `CRUD /assets`, `POST /assets/{id}/assign`, `POST /assets/{id}/return`, `POST /assets/{id}/dispose`, `GET /assets/{id}/history`

**Business rules**
- An asset has at most one open assignment (C-12).
- Employee exit clearance lists all assets still assigned to the employee.

**Related module dependencies.** M023, M028, M029, M037, M051, M084, M089.

**Notifications.** Employee: asset assigned or return due. Store Keeper: warranty expiring.

**Testing scenarios**
1. Assigning an already assigned laptop is rejected.
2. Employee exit with an unreturned asset shows a clearance blocker.

**Acceptance criteria**
- [ ] Scanning an asset QR as authorised staff shows its current holder and history.
