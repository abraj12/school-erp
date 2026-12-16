# Module specifications D: Operations (M031–M040)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`.

## M031 Transport Management

**Purpose.** Manage buses, routes, stops, staff and student seats, and run each day's trips.

**Complete features**
- Vehicle register with fitness, insurance, permit and pollution-certificate expiry.
- Routes with ordered, geolocated stops and stop-wise fares.
- Trip templates (route, direction, vehicle, driver, attendant, days) and daily trip instances.
- Student allocation with dated validity and seat-capacity check; drives the transport fee assignment.
- Daily manifest; boarding and drop-off marking on the attendant's phone, offline-capable.
- Vehicle or driver swap for a day; trip cancellation with guardian alerts.

**Workflow.** Set up fleet and routes → allocate students → nightly job creates tomorrow's trips → driver starts trip → attendant marks boarding → trip completes. See [WF-13](../32-mandatory-workflows.md#wf-13-transport-routes-vehicle-and-student-allocation) and [19](../19-transport-and-gps.md).

**User roles.** Transport Manager: manage. Driver/Attendant: own trips. Parent/Student: own allocation. Accountant: read.

**Pages and screens.** Vehicles; routes and stops map; trip templates; allocations; today's trips; driver trip screen; attendant manifest; expiry report.

**Database entities.** `vehicles`, `vehicle_documents`, `routes`, `route_stops`, `trip_templates`, `trips`, `transport_allocations`, `trip_boarding_events`, `fee_assignments`.

**API requirements**
- `CRUD /transport/vehicles`, `CRUD /transport/routes`, `CRUD /transport/trip-templates`
- `GET|POST /transport/allocations`, `POST /transport/allocations/{id}/end`
- `GET /transport/trips?date=`, `POST /transport/trips/{id}/transitions`, `GET /transport/trips/{id}/manifest`, `POST /transport/trips/{id}/boarding-events`

**Business rules**
- Allocations on a trip cannot exceed vehicle capacity.
- A vehicle with an expired fitness, insurance or permit document cannot be assigned to a new trip.
- A student has one allocation at a time (C-22).
- Ending an allocation end-dates the transport fee assignment in the same transaction.

**Related module dependencies.** M001, M021, M037, M047, M058, M085, M087, M090.

**Notifications.** Parent: trip started, boarded, dropped, no-show, trip delayed or cancelled. Manager: document expiring, trip not started by time.

**Testing scenarios**
1. Allocating the 41st student to a 40-seat trip is blocked.
2. Attendant marks 30 boardings offline; sync creates 30 events once.
3. A driver cannot read the manifest of a trip they are not rostered on.

**Acceptance criteria**
- [ ] At any moment during a run, the manager can list which children are on which bus.

## M032 Hostel Management

**Purpose.** The landing module for residential operations: occupancy, today's status and cross-module reporting. Detailed functions live in M059–M068.

**Complete features**
- Occupancy overview by hostel, floor and room.
- Today board: residents present, on leave, on outing, in sick bay, missing; open passes; overdue returns.
- Residency history per student.
- Hostel reports: occupancy trend, roll-call compliance, complaints and work-order SLAs.

**Workflow.** Warden opens the today board → resolves missing residents and overdue passes → drills into the owning module for each action.

**User roles.** Warden: own hostels. Principal, VP, Admin: read all. Parent/Student: own residency summary.

**Pages and screens.** Hostel dashboard; today board; residency history; hostel reports.

**Database entities.** Reads `hostels`, `beds`, `bed_allocations`, `hostel_admissions`, `hostel_roll_call_records`, `gate_passes`, `tickets`, `work_orders`. Owns no tables of its own beyond `hostels`.

**API requirements**
- `GET /hostels`, `GET /hostels/{id}/occupancy`, `GET /hostels/{id}/today`, `GET /students/{id}/residency`

**Business rules**
- All figures are scoped to hostels where the warden has a valid assignment.
- Residency (day scholar or hosteller) on any date is derived from active bed allocations, not from a flag.

**Related module dependencies.** M059–M068, M036, M050, M037, M039.

**Notifications.** Warden: daily summary; escalations come from the owning modules.

**Testing scenarios**
1. Boys' hostel warden cannot see girls' hostel residents.
2. Occupancy equals the count of allocations containing today's date.

**Acceptance criteria**
- [ ] The today board accounts for every active resident in exactly one state.

## M033 Library Management

**Purpose.** Run the catalogue and circulation of library books for students and staff.

**Complete features**
- Catalogue with ISBN, authors, category, language; multiple copies with accession numbers and QR/barcode labels.
- Issue, return, renew by scanning.
- Per-member-type policies: limits, loan period, renewals, fine per day and cap.
- Reservations with a ready-for-pickup window.
- Fines raised as invoices through M021; lost and damaged handling.
- Public-terminal search (OPAC) for students and staff; overdue and popular-titles reports.

**Workflow.** Scan member → scan copy → policy checks → loan created → return computes fine. See [WF-14](../32-mandatory-workflows.md#wf-14-library-book-issue-and-return).

**User roles.** Librarian: manage. Students, employees: search, view own loans, reserve. Parents: view child's loans.

**Pages and screens.** Catalogue; title and copies; circulation desk; reservations; overdue list; my books; policies.

**Database entities.** `book_titles`, `book_copies`, `loans`, `book_reservations`, `library_policies`, `invoices`, `qr_tokens`.

**API requirements**
- `CRUD /library/titles`, `CRUD /library/copies`
- `POST /library/loans`, `POST /library/loans/{id}/return`, `POST /library/loans/{id}/renew`
- `GET|POST /library/reservations`, `GET /me/loans`, `CRUD /library/policies`

**Business rules**
- One open loan per copy (C-11).
- Renewal is refused if another member is waiting for the title.
- Fines stop accruing at the cap and at the date a copy is declared lost.
- Exit clearance blocks on open loans.

**Related module dependencies.** M001, M021, M051, M076, M084, M087.

**Notifications.** Borrower/parent: due in 2 days, overdue, reservation ready, fine raised.

**Testing scenarios**
1. Scanning an already loaned copy shows the current borrower and refuses issue.
2. Return 5 days late at ₹2/day raises a ₹10 fine invoice.
3. School holidays are excluded from fine days when the policy says so.

**Acceptance criteria**
- [ ] Issue or return takes at most two scans and one confirmation.

## M034 Mess & Canteen Management

**Purpose.** Manage food service venues: menus, meal service and canteen sales.

**Complete features**
- Venues of kind canteen or hostel mess.
- Daily/weekly menus with veg flags and allergens, published to portals.
- Canteen point of sale: cash, UPI, or prepaid student wallet.
- Parent wallet top-up through M022; per-day spend limits set by parents.
- Sales and consumption reports; ingredient issues from inventory.

**Workflow.** Manager plans menu → publishes → canteen staff record sales against it → day-end cash and UPI totals go into cashier closing.

**User roles.** Mess Manager: manage. Accountant: read, reconcile. Students/parents: menus, wallet, history. Warden: hostel mess.

**Pages and screens.** Menu planner; POS; wallet and limits; sales history; consumption report.

**Database entities.** `meal_venues`, `menus`, `menu_items`, `canteen_sales`, `canteen_wallet_movements`, `payments`, `stock_movements`.

**API requirements**
- `CRUD /meal-venues`, `CRUD /menus`, `CRUD /menu-items`
- `POST /canteen/sales`, `POST /canteen/sales/{id}/reverse`, `GET /students/{id}/wallet`, `PUT /students/{id}/wallet/limit`

**Business rules**
- Wallet balance cannot go negative (C-40).
- Wallet balance is a liability in the ledger until spent; unspent balance is refundable on exit.
- Canteen POS requires connectivity; it is not an offline function.

**Related module dependencies.** M022, M023, M029, M039, M064, M083, M084.

**Notifications.** Parent: wallet low, purchase summary (daily digest). Manager: allergen conflict at POS.

**Testing scenarios**
1. Two concurrent purchases that together exceed the balance: one is declined.
2. Selling an item with peanuts to a student whose emergency summary lists a peanut allergy shows a blocking warning.

**Acceptance criteria**
- [ ] Sum of wallet balances equals the wallet-liability ledger account.

## M035 Visitor Management

**Purpose.** Record and control who enters the campus, for whom and for how long.

**Complete features**
- Pre-registration by hosts; walk-in registration with photo and masked ID.
- Host approval in-app; printed or on-screen QR badge.
- Check-in and check-out at the gate.
- Block list with reason.
- Currently-on-campus list (also used for evacuation); visitor history.

**Workflow.** `EXPECTED` or walk-in `PENDING_APPROVAL → APPROVED → CHECKED_IN → CHECKED_OUT`; alternatives `DENIED`, `NO_SHOW`.

**User roles.** Receptionist: manage. Security: check-in/out. Staff: pre-register and approve own visitors. Principal, Admin: read.

**Pages and screens.** Front-desk queue; walk-in form; gate scan; on-campus list; block list; history.

**Database entities.** `visitors`, `visits`, `qr_tokens`, `files`.

**API requirements**
- `GET|POST /visits`, `POST /visits/{id}/transitions`, `GET /visits/on-campus`, `CRUD /visitors`, `POST /visitors/{id}/block`

**Business rules**
- A blocked visitor cannot be checked in; the attempt raises an alert.
- Only the last four characters of an ID document number are stored.
- Visitor photos are deleted after the retention period in [27](../27-privacy-and-compliance.md).

**Related module dependencies.** M036, M038, M047, M065, M084, M098.

**Notifications.** Host: visitor waiting. Security head: blocked visitor attempt, visitor not checked out by closing time.

**Testing scenarios**
1. A walk-in cannot reach `CHECKED_IN` without an approval.
2. The on-campus list is correct after 100 interleaved check-ins and check-outs.

**Acceptance criteria**
- [ ] Gate staff can check in a pre-registered visitor with one QR scan.

## M036 Gate Pass Management

**Purpose.** Control students, hostel residents, staff and material leaving campus outside normal movement.

**Complete features**
- Pass kinds: student early exit, hostel outing, hostel leave, staff exit, material.
- Request by parent, student (hostel outing), warden or staff; approval chain per kind.
- Escort verification against guardians with `pickup_allowed`.
- QR pass; gate scan out and in, offline-capable against a cached list of approved passes.
- Overdue-return detection and escalation.

**Workflow.** `REQUESTED → APPROVED → ACTIVE → USED_OUT → RETURNED`; `OVERDUE` if not back by `valid_until`; also `REJECTED`, `CANCELLED`, `EXPIRED`. See [WF-11](../32-mandatory-workflows.md#wf-11-hostel-attendance-leave-approval-and-gate-passes).

**User roles.** Parent: request for child. Class teacher, VP, Warden: approve by kind. Receptionist: create on behalf. Security: scan. Principal: read, approve.

**Pages and screens.** Request form; approval inbox; pass with QR; gate scanner; overdue board.

**Database entities.** `gate_passes`, `student_guardians`, `qr_tokens`, `approval_requests`, `devices`.

**API requirements**
- `GET|POST /gate-passes`, `POST /gate-passes/{id}/decision`, `POST /gate-passes/{id}/scan`, `GET /gate-passes/offline-manifest`

**Business rules**
- A student is never released to an escort who is not an approved guardian or explicitly named and approved on the pass.
- A pass is single-use for exit.
- A pass cancelled while a gate device is offline is flagged on that device's next sync; for this reason early-exit passes for day scholars also require the office to phone the gate.

**Related module dependencies.** M001, M003, M032, M035, M038, M047, M062, M084.

**Notifications.** Parent: child exited, child returned, pass decision. Warden and parent: overdue. Requester: decision.

**Testing scenarios**
1. Scanning the same pass QR for exit twice: the second scan is refused.
2. A resident not back by `valid_until` appears on the overdue board within 5 minutes and alerts the warden.
3. Escort with `pickup_allowed = false` cannot be selected.

**Acceptance criteria**
- [ ] Every student exit during school hours has an approver, an escort and a gate timestamp.

## M037 Maintenance Management

**Purpose.** Track repair and upkeep work for buildings, assets and vehicles from report to verified completion.

**Complete features**
- Work orders with location or asset, category, priority, photos.
- Assignment to maintenance staff or external vendor; status updates from mobile.
- SLA targets by priority with escalation.
- Preventive maintenance schedules that generate work orders.
- Verification by the reporter or supervisor; cost capture through M024.

**Workflow.** `OPEN → ASSIGNED → IN_PROGRESS ⇄ WAITING → DONE → VERIFIED`; `CANCELLED` with reason.

**User roles.** Any staff: report. Admin: assign and verify. Maintenance staff: work assigned orders. Warden: hostel context (M067). Transport Manager: vehicle context.

**Pages and screens.** Report an issue; work-order board; work-order detail; preventive schedules; SLA report.

**Database entities.** `work_orders`, `work_order_events`, `preventive_schedules`, `assets`, `rooms`, `vehicles`, `files`.

**API requirements**
- `GET|POST /work-orders`, `POST /work-orders/{id}/transitions`, `POST /work-orders/{id}/events`, `CRUD /preventive-schedules`

**Business rules**
- `EMERGENCY` work orders notify the assignee and supervisor immediately, ignoring quiet hours.
- An asset under an open repair work order is `IN_REPAIR`.
- Preventive generation is idempotent per schedule and due date.

**Related module dependencies.** M024, M030, M031, M047, M067, M087, M089.

**Notifications.** Assignee: new work order. Reporter: assigned, done. Supervisor: SLA breached.

**Testing scenarios**
1. A preventive job run twice on the same day creates one work order.
2. A reporter cannot mark their own order `DONE` unless they are the assignee.

**Acceptance criteria**
- [ ] Every open work order has an owner or appears in the unassigned queue.

## M038 School Security Management

**Purpose.** Support the security team with incident records, patrol logs and emergency communication.

**Complete features**
- Incident register with severity, location, people involved and resolution.
- Patrol checkpoints logged by QR scan.
- Emergency broadcast templates (lockdown, early closure, evacuation) sent through M048 as urgent.
- Shift handover notes.
- Combined gate view: visitors on campus and students out on passes.
- CCTV is out of scope beyond recording a camera reference on an incident.

**Workflow.** Guard reports incident → supervisor triages → `OPEN → INVESTIGATING → RESOLVED → CLOSED` → Principal reviews high and critical.

**User roles.** Security: create incidents, patrols. Principal, VP: review. Receptionist: gate view. Warden: hostel incidents.

**Pages and screens.** Gate home; incident form and register; patrol log; emergency broadcast; handover.

**Database entities.** `security_incidents`, `patrol_logs`, `visits`, `gate_passes`, `qr_tokens`, `announcements`, `duty_rosters`.

**API requirements**
- `GET|POST /security/incidents`, `POST /security/incidents/{id}/transitions`, `POST /security/patrol-scans`, `POST /security/emergency-broadcasts`

**Business rules**
- Emergency broadcasts require `security.broadcast.send` and a second confirmation step; they bypass quiet hours and opt-outs for non-marketing safety messages.
- Critical incidents notify the Principal immediately.

**Related module dependencies.** M035, M036, M044, M047, M048, M058, M094.

**Notifications.** Principal: high/critical incident. All affected guardians and staff: emergency broadcast.

**Testing scenarios**
1. A guard role cannot send an emergency broadcast without the permission.
2. A broadcast to all guardians enqueues within 10 seconds of confirmation.

**Acceptance criteria**
- [ ] During a drill, the on-campus visitor list and students-out list can be produced in under 15 seconds.

## M039 Medical & Health Management

**Purpose.** Keep confidential health records and infirmary visits for students and staff, and surface emergency information to those caring for a child.

**Complete features**
- Health profile: conditions, allergies, medications, vaccinations, emergency contacts, doctor.
- Emergency summary: the subset a guardian agrees may be shown to teachers, wardens and bus staff.
- Infirmary visit log with treatment and outcome; sick-bay status feeding hostel roll call.
- Annual health screening records.
- Medical leave linkage to attendance.

**Workflow.** Guardian submits profile at admission → nurse verifies → student visits infirmary → nurse records and informs guardian → outcome updates attendance or hostel status where relevant.

**User roles.** Nurse: manage. Teacher/Warden: emergency summary only, in scope. Parent: linked record. Student: own. Principal: incident-level information.

**Pages and screens.** Health profile; infirmary desk; visit history; screening entry; emergency summary card.

**Database entities.** `health_profiles`, `health_visits`, `health_screenings`, `consents`, `audit_events`.

**API requirements**
- `GET|PUT /persons/{id}/health-profile`, `GET|POST /persons/{id}/health-visits`, `GET /persons/{id}/emergency-summary`, `CRUD /health-screenings`

**Business rules**
- Health data is `RESTRICTED`, encrypted at the column level, and every read of a full record is audited.
- `students.read` never implies health access.
- Health details are never placed in push, SMS, WhatsApp or email bodies.

**Related module dependencies.** M001, M007, M032, M034, M047, M062, M094.

**Notifications.** Parent: infirmary visit recorded (content in app only), child sent home. Warden: resident moved to sick bay.

**Testing scenarios**
1. School Administrator without `health.records.read` receives 403 on a health profile.
2. Database dump inspection shows no plaintext health data.

**Acceptance criteria**
- [ ] A nurse can open a student's allergies within three taps from search.
- [ ] Every full-record read appears in the audit log.

## M040 Laboratory Management

**Purpose.** Schedule laboratory use and keep track of lab equipment, consumables and safety incidents.

**Complete features**
- Lab register with room, in-charge and safety notes.
- Conflict-free lab booking by teachers, shown alongside the timetable.
- Equipment tracked as assets (M030) and consumables as inventory (M029).
- Experiment log per booking; breakage and incident reporting.

**Workflow.** Teacher books slot and names the experiment → lab assistant prepares materials and issues consumables → session completes → breakages or incidents are recorded.

**User roles.** Lab Assistant: manage. Science teachers: book. VP: read. Students: see their lab schedule.

**Pages and screens.** Labs; booking calendar; preparation list; incident form.

**Database entities.** `labs`, `lab_bookings`, `lab_incidents`, `assets`, `stock_movements`, `rooms`.

**API requirements**
- `CRUD /labs`, `GET|POST /lab-bookings`, `POST /lab-bookings/{id}/cancel`, `GET|POST /labs/{id}/incidents`

**Business rules**
- Overlapping bookings of one lab are impossible (C-23).
- A high-severity lab incident also creates a security incident and notifies the Principal.

**Related module dependencies.** M013, M029, M030, M038, M089.

**Notifications.** Lab Assistant: new booking. Teacher: booking cancelled. Principal: high-severity incident.

**Testing scenarios**
1. Two teachers book Chemistry Lab for the same period simultaneously; one succeeds.
2. Consumables issued for a booking reduce store stock.

**Acceptance criteria**
- [ ] The lab calendar never shows two active bookings in one slot.
