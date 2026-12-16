# Module specifications G: Hostel and residential (M059–M068)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`. End-to-end flows: [20 Hostel workflows](../20-hostel-management-workflows.md).

## M059 Hostel Building & Room Management

**Purpose.** Model hostel buildings, their rooms and physical capacity.

**Complete features**
- Hostel records attached to a building (M089), with gender policy, curfew and visiting hours.
- Rooms with floor, type and capacity; beds within rooms.
- Out-of-service marking for rooms and beds.
- Capacity and occupancy by hostel, floor and room.

**Workflow.** Admin marks a building as a hostel → defines rooms and beds → opens them for allocation; taking a bed out of service requires moving any occupant first.

**User roles.** Admin: manage structure. Warden: update bed condition in own hostel. Principal: read.

**Pages and screens.** Hostels; floor and room grid; room detail; bed management.

**Database entities.** `hostels`, `buildings`, `rooms`, `beds`.

**API requirements**
- `CRUD /hostels`, `CRUD /hostels/{id}/rooms`, `CRUD /rooms/{id}/beds`, `GET /hostels/{id}/capacity`

**Business rules**
- Number of in-service beds in a room cannot exceed the room's capacity.
- A bed with a current or future allocation cannot be deleted or set `OUT_OF_SERVICE`.
- One hostel record per building.

**Related module dependencies.** M032, M060, M067, M089.

**Notifications.** Warden: room or bed taken out of service.

**Testing scenarios**
1. Adding a fifth bed to a four-capacity room is rejected.
2. Setting an occupied bed out of service is rejected with the resident named.

**Acceptance criteria**
- [ ] Capacity totals equal the count of in-service beds.

## M060 Bed Allocation

**Purpose.** Assign residents to beds over dated periods, without double occupancy, and keep the history.

**Complete features**
- Allocate, transfer and vacate with effective dates.
- Visual bed map with available, occupied, reserved and out-of-service states.
- Suggestions by class group and roommate preferences.
- Bulk allocation at the start of the year; full allocation history per bed and per student.

**Workflow.** Approved hostel admission → warden picks bed → allocation created → check-in. Transfer end-dates one allocation and starts another in one transaction. See [WF-10](../32-mandatory-workflows.md#wf-10-hostel-admission-to-room-and-bed-allocation).

**User roles.** Warden: manage own hostels. Admin, Principal: read. Student/Parent: own allocation.

**Pages and screens.** Bed map; allocate dialog; transfer dialog; bulk allocation; history.

**Database entities.** `bed_allocations`, `beds`, `hostel_admissions`.

**API requirements**
- `GET /hostels/{id}/bed-map?date=`, `POST /bed-allocations`, `POST /bed-allocations/{id}/transfer`, `POST /bed-allocations/{id}/vacate`

**Business rules**
- No bed has two occupants on the same date (C-20); no resident has two beds (C-21).
- The student's recorded eligibility must match the hostel's gender policy.
- Allocation requires a hostel admission in `APPROVED` or `ACTIVE`.

**Related module dependencies.** M032, M059, M061, M063.

**Notifications.** Parent and student: bed allocated or changed. Accountant: residency change affecting fees.

**Testing scenarios**
1. Two wardens allocate the same bed at the same moment; one receives 409.
2. A transfer that fails on the new bed leaves the old allocation untouched.

**Acceptance criteria**
- [ ] "Who slept in bed B-204-3 on 14 August last year" is answerable from history.

## M061 Hostel Admission

**Purpose.** Manage a student's entry into and exit from residential care.

**Complete features**
- Applications by guardians or staff for an academic year; waitlist.
- Guardian consent capture and medical emergency information check.
- Approval, check-in with belongings checklist, check-out with clearance.
- Renewal for the next academic year.

**Workflow.** `APPLIED → APPROVED → ACTIVE → CHECKED_OUT`, with `WAITLISTED`, `REJECTED`, `CANCELLED`. See [WF-10](../32-mandatory-workflows.md#wf-10-hostel-admission-to-room-and-bed-allocation).

**User roles.** Parent: apply. Warden: review, check in/out. Principal: approve. Accountant: read for fees.

**Pages and screens.** Hostel application; applications queue; waitlist; check-in; check-out clearance; renewals.

**Database entities.** `hostel_admissions`, `consents`, `bed_allocations`, `fee_assignments`.

**API requirements**
- `GET|POST /hostel-admissions`, `POST /hostel-admissions/{id}/transitions`, `GET /hostel-admissions/{id}/checkout-clearance`

**Business rules**
- `ACTIVE` requires guardian consent, a bed allocation and an emergency contact.
- Check-out end-dates the bed allocation, meal subscription and hostel fee assignments in one transaction.
- One non-terminal hostel admission per student per academic year.

**Related module dependencies.** M001, M003, M039, M060, M063, M064, M090.

**Notifications.** Parent: application received, decision, checked in, checked out. Warden: new application.

**Testing scenarios**
1. Check-in without recorded consent is blocked.
2. Mid-month check-out produces pro-rated hostel fees according to the structure.

**Acceptance criteria**
- [ ] A student's residency status on any past date is correct in reports.

## M062 Hostel Attendance

**Purpose.** Account for every resident at scheduled roll calls and escalate anyone unaccounted for.

**Complete features**
- Morning, evening and night roll calls per hostel, on mobile, offline-capable.
- Pre-filled statuses from approved leave, active gate passes and sick-bay records.
- Missing-resident escalation ladder with timers.
- Roll-call compliance reports.

**Workflow.** Roll call opens with pre-fill → warden confirms presence → submits → any `MISSING` starts escalation. See [WF-11](../32-mandatory-workflows.md#wf-11-hostel-attendance-leave-approval-and-gate-passes).

**User roles.** Warden: own hostels. Principal, VP: read, receive escalations. Parent: linked child's status. Security: read.

**Pages and screens.** Roll call (mobile); submitted roll calls; missing-residents board; compliance report.

**Database entities.** `hostel_roll_calls`, `hostel_roll_call_records`, `gate_passes`, `health_visits`.

**API requirements**
- `GET /hostels/{id}/roll-calls?date=`, `PUT /roll-calls/{id}/records`, `POST /roll-calls/{id}/submit`

**Business rules**
- Every active resident appears on the roll call exactly once.
- A `MISSING` status alerts the chief warden immediately; if unresolved after the configured minutes, the Principal and guardian are alerted.
- A roll call not submitted by its deadline alerts the chief warden.
- Hostel roll call is separate from classroom attendance (M007).

**Related module dependencies.** M007, M032, M036, M039, M043, M061, M068.

**Notifications.** Chief warden: missing resident. Principal and parent: unresolved missing resident. Chief warden: roll call overdue.

**Testing scenarios**
1. A resident on an approved leave pass is pre-filled `ON_LEAVE`.
2. Offline roll call with one missing resident triggers escalation as soon as it syncs, and the app shows the warden a "call now" prompt while still offline.

**Acceptance criteria**
- [ ] No submitted roll call has a resident without a status.

## M063 Hostel Fee Management

**Purpose.** Charge residents correctly for boarding and lodging through the standard fee engine.

**Complete features**
- Hostel fee heads: lodging, mess, laundry, caution deposit.
- Residency-driven fee assignments created on check-in and ended on check-out.
- Pro-ration for partial periods; mess rebates from M064 as credit lines.
- Caution deposit held as a liability and settled at check-out against damages.
- Hostel dues and collection reports.

**Workflow.** Check-in → fee assignments created with `source = HOSTEL` → invoice runs include them → check-out ends them → deposit settlement. 

**User roles.** Accountant: manage. Warden: read dues status for own residents, propose damage deductions. Principal: approve deposit deductions. Parent: view and pay.

**Pages and screens.** Hostel fee overview; deposit ledger; check-out settlement; hostel dues report.

**Database entities.** `fee_heads`, `fee_assignments`, `invoices`, `invoice_lines`, `refunds`, `journal_entries`. No separate fee tables.

**API requirements**
- Uses M021/M022 endpoints, plus `GET /reports/hostel-dues` and `POST /hostel-admissions/{id}/deposit-settlement`

**Business rules**
- There is no separate hostel billing engine.
- Deposit deductions need evidence (inspection or work order) and Principal approval.

**Related module dependencies.** M021, M022, M023, M060, M061, M064, M067, M090.

**Notifications.** Parent: hostel invoice, deposit settlement statement. Accountant: check-out awaiting settlement.

**Testing scenarios**
1. Check-in on the 16th of a 30-day month bills half of a monthly head when the rule is daily pro-ration.
2. Running invoice generation twice does not duplicate hostel lines.

**Acceptance criteria**
- [ ] Sum of held deposits equals the deposit-liability ledger account.

## M064 Hostel Mess Management

**Purpose.** Add resident-specific meal service on top of the shared mess engine (M034).

**Complete features**
- Meal plans for residents; dietary notes and allergen visibility to mess staff.
- Daily expected headcount from roll calls, leave and subscriptions.
- Meal attendance by QR, RFID or manual tick, offline-capable.
- Rebate calculation for approved absences beyond a configured number of days.
- Food feedback captured as complaints in M066.

**Workflow.** Menu published → expected headcount computed for the kitchen → meals served and marked → month end computes rebates as credit lines. See [WF-12](../32-mandatory-workflows.md#wf-12-hostel-mess-complaints-and-maintenance).

**User roles.** Mess Manager: manage. Warden: own hostel. Student: view menu, plan. Parent: view. Accountant: rebates.

**Pages and screens.** Today's headcount; meal check-in; resident plans; rebate run.

**Database entities.** `meal_plans`, `meal_subscriptions`, `meal_attendance`, `menus`, `invoice_lines`.

**API requirements**
- `GET /hostels/{id}/meal-headcount?date=`, `POST /meal-attendance`, `CRUD /meal-subscriptions`, `POST /mess-rebate-runs`

**Business rules**
- One meal attendance row per student, date and meal.
- Rebates apply only to days covered by an approved leave pass.
- Allergen information comes from the health emergency summary and shows only the allergen, not the medical record.

**Related module dependencies.** M034, M036, M039, M061, M062, M063, M066.

**Notifications.** Mess Manager: headcount change above threshold. Parent: rebate applied.

**Testing scenarios**
1. A resident scanning twice at lunch is recorded once and the second scan says "already served".
2. A rebate run re-executed for the same month creates no second credit.

**Acceptance criteria**
- [ ] The kitchen sees tomorrow's expected headcount by meal by 18:00.

## M065 Hostel Visitor Management

**Purpose.** Apply residential safeguards on top of the shared visitor module (M035).

**Complete features**
- Per-resident visitor allow-list approved by the guardian.
- Visiting-hours enforcement per hostel.
- Warden approval for every hostel visit; meeting-area logging.
- Visit history per resident.

**Workflow.** Visitor arrives or is pre-registered with `context = HOSTEL` → gate matches allow-list → warden approves → check-in → check-out.

**User roles.** Warden: approve. Receptionist, Security: register and check in. Parent: manage allow-list requests. Student: see own visits.

**Pages and screens.** Resident allow-list; hostel visit queue; visit history.

**Database entities.** `hostel_visitor_allowlist`, `visits`, `visitors`, `hostels`.

**API requirements**
- `GET|POST /hostel-admissions/{id}/visitor-allowlist`, plus M035 endpoints with `context=HOSTEL`

**Business rules**
- A person not on the guardian-approved allow-list cannot be approved by a warden; the chief warden can override after recording a phone confirmation with the guardian.
- Visits outside visiting hours require chief-warden approval.

**Related module dependencies.** M003, M035, M038, M061, M068.

**Notifications.** Warden: visitor waiting. Parent: someone visited their child.

**Testing scenarios**
1. An unlisted visitor cannot be checked in by the gate.
2. A visit at 21:30 against 16:00–18:00 visiting hours is flagged for chief-warden approval.

**Acceptance criteria**
- [ ] Every completed hostel visit records resident, visitor, approver and in/out times.

## M066 Hostel Complaint Management

**Purpose.** Route residents' and guardians' hostel complaints to the right warden using the shared ticket engine (M050).

**Complete features**
- Hostel category tree: room, food, hygiene, roommate, staff conduct, safety.
- Automatic routing to the warden on duty for the resident's hostel.
- Conversion of a facility complaint into a linked work order (M067).
- Safety and staff-conduct categories are confidential and bypass the warden.

**Workflow.** Resident raises complaint → routed by category → warden resolves or converts to work order → resident confirms or reopens. See [WF-12](../32-mandatory-workflows.md#wf-12-hostel-mess-complaints-and-maintenance).

**User roles.** Student, Parent: raise. Warden: resolve non-confidential. Principal and committee: confidential.

**Pages and screens.** Raise hostel complaint; hostel ticket queue; hostel SLA view.

**Database entities.** `tickets`, `ticket_categories` (`context = HOSTEL`), `ticket_events`, `work_orders`.

**API requirements**
- M050 endpoints with `context=HOSTEL`, plus `POST /tickets/{id}/work-order`

**Business rules**
- A complaint about a warden is never routed to that warden.
- A ticket converted to a work order stays open until the work order is verified or the ticket is resolved separately.

**Related module dependencies.** M050, M061, M064, M067, M068.

**Notifications.** Warden: new complaint. Reporter: status changes. Principal: confidential complaint received.

**Testing scenarios**
1. A staff-conduct complaint naming the hostel's warden is invisible to that warden.
2. Verifying the linked work order prompts resolution of the ticket.

**Acceptance criteria**
- [ ] Open hostel complaints past SLA are listed on the hostel today board.

## M067 Hostel Maintenance

**Purpose.** Handle repairs and routine inspection of hostel facilities using the shared work-order engine (M037).

**Complete features**
- Hostel-scoped work-order queue with hostel SLAs.
- Scheduled room inspections with checklists.
- Damage attribution to a resident, feeding deposit settlement in M063.
- Recurring tasks: water tank cleaning, pest control, fire extinguisher checks.

**Workflow.** Issue reported or inspection fails → work order with `context = HOSTEL` → assigned → done → warden verifies. See [WF-12](../32-mandatory-workflows.md#wf-12-hostel-mess-complaints-and-maintenance).

**User roles.** Warden: report, verify. Maintenance staff: execute. Resident: report. Admin: oversee.

**Pages and screens.** Hostel work orders; room inspection; inspection history.

**Database entities.** `work_orders`, `work_order_events`, `room_inspections`, `preventive_schedules`.

**API requirements**
- M037 endpoints with `context=HOSTEL`, plus `GET|POST /rooms/{id}/inspections`

**Business rules**
- A failed inspection item creates one work order per item.
- Safety-equipment checks that are overdue escalate to the Principal.

**Related module dependencies.** M030, M037, M059, M063, M066, M089.

**Notifications.** Maintenance staff: assigned. Warden: completed, awaiting verification. Principal: overdue safety check.

**Testing scenarios**
1. An inspection with three failed items creates three linked work orders.
2. A warden of another hostel cannot verify the work order.

**Acceptance criteria**
- [ ] Each hostel room shows its last inspection date and open work orders.

## M068 Hostel Warden Management

**Purpose.** Assign wardens to hostels and derive their scoped access and duty coverage.

**Complete features**
- Warden assignments with role (chief, warden, assistant) and validity dates.
- Night-duty coverage through M058.
- Warden contact card for guardians (school-issued number only).
- Handover notes between shifts.
- Coverage-gap detection.

**Workflow.** HR or Admin assigns employee as warden → `hostel` scope is granted by assignment validity → duty roster covers nights → ending the assignment removes access.

**User roles.** Admin, HR: assign. Principal: approve chief wardens. Warden: own handover notes. Parents, students: contact card.

**Pages and screens.** Warden assignments; coverage view; handover notes; contact card.

**Database entities.** `warden_assignments`, `hostels`, `employees`, `duty_rosters`.

**API requirements**
- `GET|POST /hostels/{id}/wardens`, `POST /warden-assignments/{id}/end`, `GET /hostels/{id}/coverage`

**Business rules**
- Each active hostel has exactly one chief warden on any date.
- `hostel` permission scope is computed only from valid assignments.

**Related module dependencies.** M010, M051, M058, M059, M062.

**Notifications.** Employee: assigned or relieved. Admin: hostel without night cover tomorrow.

**Testing scenarios**
1. An assignment ending today removes roll-call access tomorrow without any manual permission change.
2. Ending the only chief-warden assignment without a successor is rejected.

**Acceptance criteria**
- [ ] For any night, the system can name the adult responsible for each hostel.
