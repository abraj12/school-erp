# 14. Dashboard Specifications

All dashboards are compositions of widgets served by M099. A widget is defined by: the question it answers, its query, its permission, its scope and its drill-down. A widget whose permission the user lacks is not rendered and its query is not run.

## 1. Rules for every dashboard

1. Every number links to the list that produces it, and equals that list's count or sum.
2. Every aggregate shows its "as of" time.
3. Operational counters refresh every 60 s; financial figures on load and on manual refresh; analytics from nightly snapshots.
4. Comparisons name their baseline ("vs. same day last week").
5. Charts have a table alternative.

## 2. School Admin Dashboard (M091): Admin, Principal, Vice Principal

```text
┌──────────────────────────────────────────────────────────────┐
│ day line: assembly, periods, exams today, events, dismissal   │
├──────────────────────────────┬───────────────────────────────┤
│ Needs you                    │ Today                         │
│  7 approvals waiting         │  Students present   2,291/2,450│
│  2 uncovered periods         │  Staff present        231/246 │
│  1 critical incident         │  Registers pending          4 │
│  3 complaints past SLA       │  Residents unaccounted      0 │
│                              │  Buses not started          1 │
├──────────────────────────────┼───────────────────────────────┤
│ Collections this month       │ Attendance, last 30 days      │
│  collected / demanded        │  line by stage                │
└──────────────────────────────┴───────────────────────────────┘
```

| Widget | Query | Permission | Drill-down |
|---|---|---|---|
| Approvals waiting | Pending `approval_requests` where the user is an eligible approver | `approvals.read` | `/app/approvals` |
| Uncovered periods | `substitutions` in `OPEN` for today's remaining periods | `substitutions.assign` | Substitution board |
| Students present | Present + late in submitted registers today / active enrolments | `attendance.read` | Today's registers |
| Registers pending | Sections with no `SUBMITTED` register today | `attendance.read` | Unsubmitted list |
| Residents unaccounted | `MISSING` in today's roll calls | `roll_calls.read` | Missing-residents board |
| Buses not started | Trips `SCHEDULED` past start + 10 min | `transport.read` | Today's trips |
| Collections this month | Captured payments this month; invoices due this month | `payments.read` | Collection report |
| Complaints past SLA | Non-terminal tickets with `due_at < now` | `tickets.read` | Ticket queue |
| Critical incidents | Open incidents of severity `CRITICAL` | `security.incidents.read` | Incident register |

## 3. Accountant

| Widget | Shows | Drill-down |
|---|---|---|
| Collected today | Total by method | Receipts for today |
| Outstanding | Open invoice balance, split not-due / overdue | Defaulters |
| Ageing | 0–30, 31–60, 61–90, 90+ days | Ageing report |
| Exceptions | Unmatched settlements, mismatches, failed webhooks, cheques pending clearance | Reconciliation workbench |
| Cash closing | Today's status | Cashier closing |
| Payables | Approved unpaid expenses, due this week | Expenses |
| Forecast | Expected collections next 3 months (Phase 7) | Forecast |

## 4. Admission Officer

Funnel for the open cycle (enquiry → application → offer → accepted → registered); follow-ups due today; documents awaiting verification; offers expiring in 7 days; seats remaining by class.

## 5. Teacher

Day line with periods and substitutions; registers to submit; homework awaiting evaluation; marks due with deadlines; unread parent messages; for class teachers, today's absentees and newly flagged students.

## 6. HR Manager

Staff present today; leave requests pending; staff on leave this week; documents expiring in 30 days; open vacancies by stage; payroll run status for the month; onboarding and exit checklists in progress.

## 7. Transport Manager

Fleet map of live trips; trips by status today; students boarded versus expected; vehicles with papers expiring in 30 days; open vehicle work orders; GPS silence alerts.

## 8. Hostel Warden

Scoped to assigned hostels. Day line with roll calls and expected pass returns; residents by state (present, leave, outing, sick bay, missing); overdue returns; leave requests to approve; visitor requests; open complaints and work orders; vacant beds.

## 9. Librarian

Issued today; returned today; overdue loans; reservations ready for pickup; lost/damaged awaiting action.

## 10. Receptionist

Expected visitors today; visitors on campus now; new walk-in enquiries; gate-pass requests raised today; school directory quick search.

## 11. Security Staff (tablet)

Large scan button; visitors on campus; students and residents currently out on passes; expected returns in the next hour; block-list alerts.

## 12. Parent

Per selected child: day line; today's attendance status; amount due with **Pay fees**; homework pending; latest notice requiring acknowledgement; bus status while a trip is live; next exam.

## 13. Student

Day line with periods; homework due this week; assessments open; newly published results; new materials.

## 14. Other employees

Own attendance this month, leave balance, next duty, latest payslip availability, assigned work orders (maintenance staff), infirmary queue (nurse), low stock and pending requests (store keeper), tomorrow's headcount (mess manager), today's lab bookings (lab assistant).

## 15. Performance

| Dashboard | Target (design load, warm cache) |
|---|---|
| Admin | < 1.5 s to all widgets |
| Role dashboards | < 1 s |
| Parent home (mobile, 4G) | < 2 s |

Widgets load in parallel and fail independently: one failing widget shows its own retry state and does not blank the page.
