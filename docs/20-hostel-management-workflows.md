# 20. Complete Hostel Management Workflows

How the ten residential modules (M059–M068) and the hostel landing module (M032) work together. The failure-level detail for the three mandatory hostel workflows is in [WF-10](32-mandatory-workflows.md#wf-10-hostel-admission-to-room-and-bed-allocation), [WF-11](32-mandatory-workflows.md#wf-11-hostel-attendance-leave-approval-and-gate-passes) and [WF-12](32-mandatory-workflows.md#wf-12-hostel-mess-complaints-and-maintenance).

## 1. Who owns what

| Need | Module | Shared engine used |
|---|---|---|
| Buildings, rooms, beds | M059 | Buildings and rooms from M089 |
| Who sleeps where, when | M060 | Own tables with exclusion constraints |
| Entering and leaving residence | M061 | Consents from M003 |
| Knowing where every child is | M062 | Gate passes from M036, sick bay from M039 |
| Charging residents | M063 | Fee engine M021/M022/M090 |
| Feeding residents | M064 | Mess engine M034 |
| Who may visit | M065 | Visitor engine M035 |
| Problems residents report | M066 | Ticket engine M050 |
| Fixing things | M067 | Work-order engine M037 |
| Adults responsible | M068 | Duty roster M058 |

## 2. A residency, start to finish

```mermaid
flowchart TD
  A[Guardian applies] --> B[Warden review]
  B --> C{Bed available?}
  C -- No --> W[Waitlist] --> C
  C -- Yes --> D[Principal approves]
  D --> E[Guardian consent + visitor allow-list]
  E --> F[Bed allocated]
  F --> G[Check-in: fees and meal plan start]
  G --> H[Daily life]
  H --> H1[Roll calls]
  H --> H2[Leave and outings via gate pass]
  H --> H3[Meals]
  H --> H4[Visitors]
  H --> H5[Complaints and repairs]
  H1 & H2 & H3 & H4 & H5 --> I{Leaving residence?}
  I -- No --> H
  I -- Yes --> J[Check-out clearance<br/>inspection, keys, passes, dues]
  J --> K[Bed freed, fees and meals end]
  K --> L[Deposit settlement and refund]
```

## 3. Where is this child? State model

At any moment an active resident is in exactly one of these states. The today board and roll-call pre-fill are derived from it.

```mermaid
stateDiagram-v2
  [*] --> InResidence: check-in
  InResidence --> OnOuting: gate scan out, outing pass
  OnOuting --> InResidence: gate scan in
  InResidence --> OnLeave: gate scan out, leave pass
  OnLeave --> InResidence: gate scan in
  OnOuting --> Overdue: valid_until passed
  OnLeave --> Overdue: valid_until passed
  Overdue --> InResidence: gate scan in
  InResidence --> SickBay: nurse admits
  SickBay --> InResidence: nurse discharges
  InResidence --> Missing: marked missing at roll call
  Missing --> InResidence: located
  InResidence --> [*]: check-out
```

## 4. A residential day

| Time (example) | Event | System behaviour |
|---|---|---|
| 06:30 | Morning roll call | Opens pre-filled; warden submits from phone, offline if needed |
| 07:30 | Breakfast | Meal attendance by QR or tick; allergen notes visible to mess staff |
| 08:30–14:30 | School | Classroom attendance (M007) is taken separately by teachers |
| 16:00–18:00 | Visiting hours | Visits need allow-list match and warden approval |
| 17:00 | Local outings return | Passes not scanned back by `valid_until` turn `OVERDUE` |
| 18:00 | Kitchen planning | Tomorrow's headcount by meal is published to the Mess Manager |
| 19:00 | Evening roll call | Any missing resident starts the escalation ladder |
| 21:30 | Night roll call | Night-duty warden from the roster submits; handover note recorded |

## 5. Missing-resident escalation

```mermaid
sequenceDiagram
  participant W as Duty warden
  participant A as ERP
  participant C as Chief warden
  participant P as Principal
  participant G as Guardian

  W->>A: submit roll call with resident MISSING
  A->>C: T+0 safety alert (push + SMS)
  C->>A: located? update status with note
  alt not resolved in 15 min
    A->>P: T+15 safety alert
    A->>G: T+15 safety alert
    A->>A: open security incident (CRITICAL)
  end
  W->>A: located, status updated
  A->>C: resolved
  A->>P: resolved
  A->>G: resolved
```

The escalation interval is a setting with a maximum of 30 minutes. The system prompts the warden to phone people; it does not treat a delivered message as a completed escalation.

## 6. Leave types compared

| | Local outing | Home leave | Emergency departure |
|---|---|---|---|
| Who requests | Resident or guardian | Guardian | Warden or nurse |
| Who approves | Warden (guardian notified) | Warden; chief warden beyond configured days | Warden, immediate; mandatory review afterwards |
| Escort | Per school policy by class | Required, verified | Required (staff or guardian) |
| Affects mess rebate | No | Yes, above threshold | Yes, above threshold |
| Roll-call pre-fill | `OUTING` | `ON_LEAVE` | `ON_LEAVE` |

## 7. Year boundaries

1. Four weeks before year end, renewal applications are opened for current residents.
2. Residents not renewing get check-out tasks dated to the last day.
3. New-year bed allocations are planned as future-dated allocations; exclusion constraints apply to them as well.
4. Hostel fee structures for the new year must be approved (M090) before the first residential invoice run.

## 8. Safeguarding defaults

- Every hostel has exactly one chief warden on any date and a named adult for every night.
- Complaints about safety or staff conduct bypass hostel staff and go to the Principal and the designated committee.
- Gender policy is enforced at bed allocation.
- Visitor access is allow-list first; overrides need the chief warden and a recorded guardian phone confirmation.
- All overrides in this document require a reason and appear in the audit log.
