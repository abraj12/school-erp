# 05. Complete User Journeys and Workflows

This document describes the product from each person's point of view: what a day or a year looks like. The exact system behaviour behind each journey, including failures and permission checks, is in [32 Mandatory Workflows](32-mandatory-workflows.md) and is linked rather than repeated.

## 1. Student lifecycle

```mermaid
flowchart LR
  E[Enquiry] --> A[Application] --> O[Offer] --> R[Registration]
  R --> C[Class allocation] --> Y[Academic year<br/>attendance, homework,<br/>exams, fees]
  Y --> P{Year end}
  P -->|Promote| C
  P -->|Detain| C
  P -->|Leave| TC[Exit clearance and<br/>transfer certificate]
  P -->|Graduate| G[Exit clearance]
  TC --> AL[Alumni]
  G --> AL
```

Workflows: [WF-01](32-mandatory-workflows.md#wf-01-admission-enquiry-to-student-registration), [WF-02](32-mandatory-workflows.md#wf-02-student-registration-to-class-allocation), [WF-03](32-mandatory-workflows.md#wf-03-academic-year-creation-and-student-promotion).

## 2. Employee lifecycle

```mermaid
flowchart LR
  V[Vacancy] --> A[Application] --> I[Interview and demo] --> O[Offer]
  O --> H[Hire and onboarding] --> W[Working<br/>attendance, leave, roster,<br/>payroll, appraisal]
  W --> N[Notice] --> X[Exit clearance] --> D[Access revoked,<br/>history retained]
```

Workflow: [WF-09](32-mandatory-workflows.md#wf-09-teacher-recruitment-to-payroll-processing).

## 3. A parent's journey

| Moment | What the parent does | What the system does | Detail |
|---|---|---|---|
| Considering the school | Submits an enquiry on the website | Acknowledges; assigns an officer | WF-01 |
| Applying | Fills the form on a phone, uploads documents | Saves drafts; shows what is missing | WF-01 |
| First week | Opens the invitation SMS, verifies by OTP | Shows the child's class, timetable and teachers | M003, M041 |
| 07:30 on a school day | Watches the bus approach | Shows live position only while the trip runs | WF-13 |
| 07:42 | Nothing | Push: "Aarav boarded Bus 12 at 07:42" | WF-13 |
| 10:05, child absent | Reads the alert, replies with a leave request | Sends one absence alert after the hold window | WF-04 |
| Evening | Checks homework and a teacher's message | Shows pending work per child; thread with the teacher | WF-08, WF-16 |
| Fee due | Taps **Pay** for both children | One checkout, verified server-side, receipt in seconds | WF-05 |
| Exam season | Opens date sheet, later the report card | Shows results only after publication | WF-06 |
| Child needs to leave early | Requests a gate pass naming the escort | Routes for approval; notifies on exit | WF-11 |
| Something is wrong | Raises a complaint | Gives a ticket number, an owner and a status | M050 |
| Child leaves the school | Requests a transfer certificate | Shows clearance items; issues a verifiable certificate | M076 |

## 4. A teacher's school day

```mermaid
journey
  title Teacher, an ordinary Wednesday
  section Morning
    Open app, see today's periods and a substitution: 4: Teacher
    Accept substitution for VIII-B period 5: 4: Teacher
    Mark VII-A attendance, three taps and submit: 5: Teacher
  section Midday
    Book chemistry lab for Friday: 4: Teacher
    Publish science homework with a worksheet: 4: Teacher
  section Afternoon
    Cover VIII-B and mark its period: 3: Teacher
    Evaluate twelve homework submissions: 3: Teacher
  section Evening
    Reply to a parent message: 4: Teacher
    Enter unit test marks before the deadline: 3: Teacher
```

Workflows: [WF-04](32-mandatory-workflows.md#wf-04-daily-attendance-and-parent-notifications), [WF-07](32-mandatory-workflows.md#wf-07-timetable-creation-and-teacher-substitution), [WF-08](32-mandatory-workflows.md#wf-08-homework-creation-to-submission-and-evaluation), [WF-06](32-mandatory-workflows.md#wf-06-examination-creation-to-final-report-card).

## 5. A student's journey (classes with student logins)

1. Activates the account with a link approved by a guardian.
2. Each morning checks the timetable and any period changes.
3. Opens homework, submits files from a phone, sees feedback when evaluated.
4. Works through released lessons and takes a timed assessment.
5. Sees results after publication, with their own trend over terms.
6. Requests a bonafide certificate and downloads it when issued.

## 6. Office and leadership journeys

| Role | Morning | During the day | Periodically |
|---|---|---|---|
| Principal | Dashboard: attendance, uncovered periods, residents unaccounted for | Approval inbox: offers, refunds, purchases, certificates | Publish results; approve payroll; close the year |
| Vice Principal | Substitution board; unsubmitted registers | Attendance corrections; announcements; gate passes | Build timetables; prepare promotion |
| Accountant | Yesterday's online payments and exceptions | Counter collection; expenses; vendor bills | Invoice runs; reconciliation; verify payroll; lock the month |
| Admission Officer | Follow-ups due | Verify documents; schedule interviews | Offers; waitlist; registration |
| HR Manager | Staff not marked in | Leave and regularisation; onboarding | Prepare payroll; appraisals; recruitment |
| Receptionist | Expected visitors | Walk-ins, enquiries, calls, gate-pass requests | End-of-day check for visitors still on campus |
| School Administrator | System health and failed jobs | User and role changes | Access review; settings; integration health |

## 7. Campus operations journeys

| Role | Journey |
|---|---|
| Hostel Warden | Morning roll call → sick-bay follow-up → approve leave requests → verify completed repairs → visiting hours approvals → night roll call, escalate anyone missing → handover note |
| Security Staff | Shift PIN on gate device → scan visitor badges and gate passes → refuse and report mismatches → patrol checkpoints → confirm nobody unaccounted for at closing |
| Transport Manager | Check today's trips started on time → handle a breakdown by swapping a vehicle → allocate a new student → renew an insurance flagged as expiring |
| Driver / Attendant | Open rostered trip → start → mark boarding at each stop → resolve every child → "bus checked" confirmation → end trip |
| Librarian | Issue and return by scanning → call up overdue list → mark a lost copy → release a reserved title |
| Nurse | Infirmary visit → record treatment → inform guardian → set sick-bay status for a resident |
| Store Keeper | Receive a delivery against a PO → label new assets → issue consumables → act on low-stock alerts |
| Mess Manager | Check tomorrow's headcount → publish menu → monitor meal service → run month-end rebates |

## 8. The school year, end to end

```mermaid
flowchart TD
  subgraph Before["Before the year (Jan–Mar)"]
    A1[Create next year and configure session] --> A2[Admissions cycle]
    A2 --> A3[Approve fee structures]
  end
  subgraph Start["Start (Apr)"]
    B1[Promote and allocate sections] --> B2[Publish timetables]
    B2 --> B3[Allocate transport seats and hostel beds]
    B3 --> B4[First invoice run]
  end
  subgraph Running["Running (Apr–Feb)"]
    C1[Daily attendance and communication]
    C2[Monthly invoicing, payroll, reconciliation]
    C3[Term exams and report cards]
  end
  subgraph End["Year end (Mar)"]
    D1[Final exams and annual report cards] --> D2[Promotion run]
    D2 --> D3[Clearances and certificates]
    D3 --> D4[Close year]
  end
  Before --> Start --> Running --> End
```
