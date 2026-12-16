# 17. Fees and Financial Workflows

How money moves through the system and how each movement reaches the books. Step-by-step operation with failure handling is in [WF-05](32-mandatory-workflows.md#wf-05-fee-generation-payment-refunds-and-reconciliation); formulas and posting rules are in [06 §6](06-business-logic-and-validation-rules.md#6-fees); constraints are in [11 §4](11-database-relationships-and-constraints.md#4-financial-integrity).

## 1. Principles

1. Amounts are integer paise.
2. One fee engine. Transport, hostel, mess and library charges are fee heads and assignments, not separate billing systems.
3. Every financial event posts a balanced journal entry in the same database transaction.
4. Nothing financial is edited or deleted. Corrections are reversals.
5. Whoever requests an exception does not approve it.
6. The ERP never holds card data and never moves money by itself: refunds and payouts need a named human approval.

## 2. The pipeline

```mermaid
flowchart LR
  subgraph Configure
    FH[Fee heads] --> FS[Fee structures<br/>approved]
    FS --> FA[Fee assignments]
    TR[Transport allocation] --> FA
    HO[Hostel check-in] --> FA
    SC[Scholarship awards] --> IR
  end
  subgraph Bill
    FA --> IR[Invoice run<br/>preview, approve]
    IR --> IN[Invoices + lines]
    LF[Late-fee job] --> IN
    LB[Library fines] --> IN
    AD[Ad-hoc charges] --> IN
  end
  subgraph Collect
    IN --> ON[Online: Razorpay]
    IN --> CO[Counter]
    ON --> PA[Payment CAPTURED]
    CO --> PA
    PA --> AL[Allocations]
    PA --> AV[Advance balance]
    PA --> RC[Receipt PDF]
  end
  subgraph Account
    IN --> JE[Journal entries]
    PA --> JE
    EX[Expenses] --> JE
    PR[Payroll] --> JE
    RF[Refunds] --> JE
    JE --> TB[Trial balance, statements, exports]
  end
  subgraph Reconcile
    ST[Gateway settlements] --> MA[Matching]
    BK[Bank statement] --> MA
    MA --> JE
  end
```

## 3. Invoice lifecycle

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> ISSUED: run approved (posts receivable)
  ISSUED --> PARTIALLY_PAID: allocation < total
  ISSUED --> PAID: allocation = total
  PARTIALLY_PAID --> PAID
  ISSUED --> CANCELLED: no allocations (posts reversal)
  PAID --> PARTIALLY_PAID: payment reversed, bounced or refunded to invoice
  PARTIALLY_PAID --> ISSUED: all allocations reversed
```

## 4. Payment lifecycle

```mermaid
stateDiagram-v2
  [*] --> INITIATED
  INITIATED --> PENDING: provider order created or cheque received
  INITIATED --> CAPTURED: counter cash, UPI, POS
  PENDING --> CAPTURED: verified signature or webhook, or cheque cleared
  PENDING --> FAILED: provider failure
  PENDING --> EXPIRED: no completion, confirmed by provider poll
  PENDING --> BOUNCED: cheque returned
  CAPTURED --> BOUNCED: late cheque return
  CAPTURED --> REVERSED: wrong entry, Principal approved
```

## 5. Worked example

Aarav, Class VII, April 2027. Tuition ₹10,000, transport ₹2,500, 50% merit award on tuition.

| Step | Document | Journal |
|---|---|---|
| Invoice run | INV/2027-28/000412: tuition 10,000; concession −5,000; transport 2,500; total 7,500 | Dr Fees Receivable 12,500 / Cr Tuition Income 10,000, Cr Transport Income 2,500; Dr Concessions Allowed 5,000 / Cr Fees Receivable 5,000 |
| Parent pays ₹8,000 online | RCP/2027-28/000184; ₹7,500 allocated, ₹500 advance | Dr Gateway Clearing 8,000 / Cr Fees Receivable 7,500, Cr Student Advances 500 |
| Settlement two days later, ₹160 charges incl. tax | Settlement match | Dr Bank 7,840, Dr Gateway Charges 160 / Cr Gateway Clearing 8,000 |
| May invoice for ₹7,500 issued | ₹500 advance auto-applied; ₹7,000 payable | Dr Student Advances 500 / Cr Fees Receivable 500 (in addition to the May invoice posting) |

## 6. Refunds

| Case | Money goes back through | Books |
|---|---|---|
| Unused advance | Razorpay refund or bank transfer | Dr Student Advances / Cr Clearing or Bank |
| Paid invoice later cancelled | First move allocation to advance, cancel invoice, then refund advance | Reversal of invoice, then as above |
| Caution deposit at hostel check-out | Bank transfer or Razorpay | Dr Deposits Held / Cr Bank; deductions Dr Deposits Held / Cr Damage Recovery Income |
| Canteen wallet at exit | Bank transfer | Dr Wallet Liability / Cr Bank |

Every refund: request with reason → Principal approval → execution → provider or bank confirmation → posting → guardian notified.

## 7. Reconciliation

Daily:

1. Poll Razorpay for payments stuck in `PENDING` over 15 minutes.
2. Cashier closing: counted cash against expected, verified by a second user.

Per settlement:

3. Match settlement lines to payments by provider payment id.
4. Match settlement to bank credit by UTR and net amount.
5. Post charges; push anything unmatched or different to the workbench.

Month end:

6. Gateway Clearing balance equals captured-but-unsettled payments.
7. Fees Receivable equals the sum of open invoice balances.
8. Student Advances, Deposits Held and Wallet Liability equal their sub-ledger sums.
9. Accountant locks the month.

Steps 6–8 are automated checks shown on the month-end screen; a failing check blocks the lock.

## 8. Money out

```mermaid
flowchart TD
  A[Expense or vendor bill] --> B{Approval chain}
  B -->|Approved| C[Liability posted]
  C --> D[Accountant pays outside the ERP<br/>and records bank reference]
  D --> E[Payment posted]
  F[Payroll run] --> G[Prepare: HR]
  G --> H[Verify: Accountant]
  H --> I[Approve: Principal]
  I --> J[Post + export bank file]
  J --> K[Accountant uploads file to bank]
  K --> L[Mark paid on bank confirmation]
```

The ERP does not initiate payouts to vendors or employees. It produces approved records and files; a human executes them at the bank.

## 9. Controls summary

| Control | Where |
|---|---|
| No double billing | C-35 |
| No double capture | C-15, C-16 |
| No over-refund | C-38 |
| Gapless receipts | C-39 |
| Balanced books | C-30 |
| Closed months stay closed | C-34 |
| Maker ≠ checker | [04 §5](04-user-roles-and-permission-matrix.md#5-separation-of-duties) |

## 10. Items the school's accountant must confirm

- Chart of accounts and whether the ERP is the book of record or feeds Tally (OD-06).
- GST applicability to any fee head, and receipt wording (OD-11).
- Late-fee and refund policy, including any board or state fee-regulation limits (OD-13).
- Who bears gateway charges (OD-05).
