# 04. User Roles and Permission Matrix

Owner module: [M010 Role & Permission Management](02-modules/a-core.md#m010-role--permission-management). Enforcement design: [16 Authentication and Security](16-authentication-and-security.md).

## 1. Model

Access is decided by three things, all of which must pass:

1. **Permission**: `resource.action`, e.g. `attendance.mark`, `fees.refund.approve`.
2. **Scope**: which rows the permission covers.
3. **State guard**: whether the record's current state allows the action (e.g. a published report card cannot be edited by anyone; it must be revoked first).

Deny is the default. A user may hold several roles; effective access is the union of (permission, scope) pairs. There are no per-user "allow" overrides outside roles; a one-off need is met with a time-boxed role assignment (`valid_from`, `valid_until`).

### Scopes

| Scope | Code | Resolves to |
|---|---|---|
| Own | `own` | Records about the signed-in person |
| Linked children | `linked` | Students linked through an active `student_guardians` row with `portal_access = true` |
| Assigned | `assigned` | Sections and subjects in the employee's current teaching assignments, including accepted substitutions for their dates |
| Class teacher | `class` | All students of sections where the employee is class teacher this year |
| Department | `department` | Employees/subjects of departments the employee heads |
| Hostel | `hostel` | Residents and rooms of buildings where the employee is an active warden |
| Trip | `trip` | Students allocated to the trip the driver/attendant is rostered on, on that date |
| All | `all` | Every record of the resource |

Scopes are resolved **server-side per request** from current data. They are never taken from the client.

## 2. System roles

System roles are seeded and cannot be deleted. Their permission sets can be narrowed or extended by the School Administrator, except the locked invariants in section 6.

| Role key | Role | MFA | Summary |
|---|---|---|---|
| `SCHOOL_ADMIN` | School Administrator | Required | Configuration, users, roles. Sees operational data; does **not** approve money by default |
| `PRINCIPAL` | Principal | Required | Academic and operational head; final approver |
| `VICE_PRINCIPAL` | Vice Principal | Required | Academic operations; approves within delegated limits |
| `ACCOUNTANT` | Accountant | Required | Fees, payments, expenses, ledger, payroll posting |
| `ADMISSION_OFFICER` | Admission Officer | Required | Enquiry to registration |
| `TEACHER` | Teacher | Optional (school may require) | Assigned classes and subjects; extra rights as class teacher or HOD come from scope |
| `STUDENT` | Student | Not required | Own academic records |
| `PARENT` | Parent / Guardian | Not required; OTP on new device | Linked children only |
| `HR_MANAGER` | HR Manager | Required | Employee lifecycle, leave, payroll preparation |
| `LIBRARIAN` | Librarian | Optional | Library |
| `TRANSPORT_MANAGER` | Transport Manager | Optional | Fleet, routes, allocation, trips |
| `HOSTEL_WARDEN` | Hostel Warden | Optional | Assigned hostel buildings |
| `RECEPTIONIST` | Receptionist | Optional | Front desk: enquiries, visitors, lookups with masked data |
| `SECURITY_STAFF` | Security Staff | Device-bound | Gate operations only |
| `EMPLOYEE` | Other employee (base) | Optional | Self-service: own attendance, leave, payslips, roster. Granted to every employee |
| `NURSE` | School Nurse / Medical Officer | Required | Health records |
| `LAB_ASSISTANT` | Lab Assistant | Optional | Laboratory bookings and stock |
| `STORE_KEEPER` | Store Keeper | Optional | Inventory, goods receipt, asset tagging |
| `MAINTENANCE_STAFF` | Maintenance Staff | Optional | Assigned work orders |
| `MESS_MANAGER` | Mess / Canteen Manager | Optional | Menus, meal counts, canteen sales |
| `DRIVER` | Driver | Device-bound | Own trips: start/stop, location |
| `BUS_ATTENDANT` | Bus Attendant | Device-bound | Own trips: boarding and drop-off |
| `EXAM_COORDINATOR` | Examination Coordinator | Required | Exam set-up, marks moderation, result processing |

The school can create additional custom roles from the same permission catalogue (e.g. "Website Editor", "Sports In-charge").

## 3. Permission matrix

Legend: **F** = create/read/update and normal actions, **R** = read only, **A** = read + approve, **S** = own or self-service only, **L** = linked children only, **C** = assigned/class/hostel/trip scope (create/read/update in scope), **·** = no access.

Columns: AD School Admin, PR Principal, VP Vice Principal, AC Accountant, AO Admission Officer, TE Teacher, ST Student, PA Parent, HR HR Manager, LI Librarian, TM Transport Manager, HW Hostel Warden, RE Receptionist, SE Security.

| Area (modules) | AD | PR | VP | AC | AO | TE | ST | PA | HR | LI | TM | HW | RE | SE |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Student profile (1) | F | R | R | R¹ | F | C¹ | S | L | · | R¹ | R¹ | C¹ | R¹ | R² |
| Admissions (2, 70) | F | A | A | R | F | · | · | S³ | · | · | · | · | C⁴ | · |
| Guardians (3) | F | R | R | R¹ | F | C¹ | · | S | · | · | R¹ | C¹ | R¹ | R² |
| Academic structure (4–6, 93) | F | A | R | R | R | R | R | R | R | R | R | R | R | · |
| Student attendance (7) | R | R | F | · | · | C | S | L | · | · | · | R | · | · |
| Employees (8, 51) | R | R | R | R⁵ | · | S | · | · | F | S | S | S | R¹ | R² |
| Departments (9) | F | R | R | R | · | R | · | · | F | R | R | R | R | · |
| Roles & users (10) | F | R | · | · | · | · | · | · | · | · | · | · | · | · |
| Exams set-up (11) | R | A | F | · | · | R | R | R | · | · | · | · | · | · |
| Marks entry (12) | · | R | R | · | · | C | · | · | · | · | · | · | · | · |
| Result publication (12) | · | A | R | · | · | C⁶ | S | L | · | · | · | · | · | · |
| Timetable, substitution (13) | R | A | F | · | · | S | S | L | R | · | · | · | R | · |
| Homework, LMS, material (14–17) | R | R | R | · | · | C | S | L | · | · | · | · | · | · |
| Question bank, assessments (18, 19) | · | R | R | · | · | C | S | L⁷ | · | · | · | · | · | · |
| Performance analytics (20, 79) | R | R | R | · | · | C | S | L | · | · | · | · | · | · |
| Fee configuration (90) | R | A | R | F | R | · | · | · | · | · | · | · | · | · |
| Invoices, dues (21, 63) | R | R | R | F | R | R⁸ | S | L | · | · | R | R | R | · |
| Online payment (22) | · | · | · | F | · | · | S | L | · | · | · | · | · | · |
| Counter collection (22) | · | R | · | F | · | · | · | · | · | · | · | · | · | · |
| Refund request (22) | · | · | · | F | · | · | · | L⁹ | · | · | · | · | · | · |
| Refund approval (22) | · | A | · | · | · | · | · | · | · | · | · | · | · | · |
| Ledger, accounts (23) | · | R | · | F | · | · | · | · | · | · | · | · | · | · |
| Expenses (24) | S | A | A¹⁰ | F | S | S | · | · | S | S | S | S | S | S |
| Payroll run (25) | · | A | · | F¹¹ | · | S | · | · | F¹¹ | S | S | S | S | S |
| Scholarships, concessions (26) | R | A | A¹⁰ | F | R | · | S | L | · | · | · | · | · | · |
| Vendors, purchase (27, 28) | R | A | A¹⁰ | F | · | S¹² | · | · | S¹² | S¹² | S¹² | S¹² | · | · |
| Inventory, assets (29, 30) | R | R | R | R | · | S¹² | · | · | · | S¹² | S¹² | S¹² | · | · |
| Transport admin (31, 85) | R | R | R | R | R | · | · | · | · | · | F | · | R | R |
| Live bus location (85) | R | R | R | · | · | · | L¹³ | L¹³ | · | · | F | · | R | R |
| Hostel admin (32, 59–61) | R | A | R | R | R | · | S | L | · | · | · | C | · | · |
| Hostel attendance (62) | R | R | R | · | · | · | S | L | · | · | · | C | · | R |
| Hostel mess (64) | R | R | R | R | · | · | S | L | · | · | · | C | · | · |
| Hostel visitors (65) | R | R | R | · | · | · | S | L | · | · | · | C | C | C |
| Hostel wardens (68) | F | A | R | · | · | · | R | R | F | · | · | S | · | R |
| Library (33) | R | R | R | R | · | S | S | L | S | F | S | S | S | S |
| Mess & canteen (34) | R | R | R | R | · | S | S | L | S | S | S | C | S | S |
| Visitors (35) | R | R | R | · | R | S¹⁴ | · | · | · | · | · | C | F | C |
| Gate passes (36) | R | A | A | · | · | C | S | L⁹ | R | · | · | C | C | C |
| Maintenance (37, 67) | F | R | R | R | · | S | S | · | S | S | S | C | S | S |
| Security incidents (38) | R | R | R | · | · | S | · | · | · | · | R | C | C | C |
| Health records (39) | · | R¹⁵ | · | · | · | C¹⁵ | S | L | · | · | · | C¹⁵ | · | · |
| Laboratory (40) | R | R | R | · | · | C | S | · | · | · | · | · | · | · |
| SMS, WhatsApp, email, push admin (44–47) | F | R | R | · | · | · | · | · | · | · | · | · | · | · |
| Announcements, circulars (48, 77) | F | F | F | C¹⁶ | C¹⁶ | C | S | L | C¹⁶ | C¹⁶ | C¹⁶ | C | R | R |
| Parent-teacher messaging (49) | · | R¹⁷ | R¹⁷ | · | · | C | · | L | · | · | · | C | · | · |
| Complaints (50, 66) | R | F | F | C | C | S | S | L | C | C | C | C | C | S |
| Staff attendance, leave (52, 53) | R | A | A | S | S | S | · | · | F | S | S | S | S | S |
| Recruitment (54) | R | A | R | · | · | · | · | · | F | · | · | · | · | · |
| Staff performance (55) | · | F | C | · | · | S | · | · | F | S | S | S | S | S |
| Staff documents, ID cards (56, 57) | R | R | R | S | S | S | · | · | F | S | S | S | S | S |
| Duty roster (58) | R | A | F | S | S | S | · | · | F | S | S | S | S | S |
| Website, gallery (69, 73) | F | A | F | · | · | C¹⁸ | R | R | · | · | · | · | · | · |
| Events, holidays (71, 72) | F | F | F | R | R | C¹⁸ | R | R | R | R | R | R | R | R |
| Achievements (74) | R | A | F | · | · | C | S | L | · | · | · | C | · | · |
| Alumni (75) | F | R | R | · | R | · | · | · | · | · | · | · | R | · |
| Certificates (76) | F | A | F | R | C | C⁶ | S | L⁹ | C¹⁹ | · | · | · | R | · |
| AI analytics (78, 80, 81) | R | R | R | R²⁰ | · | C | · | · | · | · | · | C | · | · |
| Biometric, RFID, QR admin (82–84) | F | R | R | · | · | · | · | · | R | R | R | R | · | R |
| Report automation (86, 99) | F | F | F | C | C | C | · | · | C | C | C | C | C | · |
| Reminder rules (87) | F | R | F | C | C | · | · | · | C | C | C | C | · | · |
| School admin & config (88, 92, 100) | F | R | R | · | · | · | · | · | · | · | · | · | · | · |
| Buildings & facilities (89) | F | R | F | R | · | S²¹ | · | · | R | R | R | R | R | R |
| Admin dashboard (91) | F | F | F | · | · | · | · | · | · | · | · | · | · | · |
| Audit log (94) | R | R | · | · | · | · | · | · | · | · | · | · | · | · |
| Integrations, API keys (96) | F | · | · | · | · | · | · | · | · | · | · | · | · | · |
| Backup status (97) | R | R | · | · | · | · | · | · | · | · | · | · | · | · |
| Document storage admin (98) | F | · | · | · | · | · | · | · | · | · | · | · | · | · |

### Notes

1. Field-limited view: only fields needed for the job (name, class, photo, emergency contact as applicable). No Aadhaar, health, or financial fields.
2. Identity verification view only: name, photo, class or designation, active/inactive.
3. An applicant's guardian sees their own application through the application tracking link.
4. Receptionist can create enquiries and record walk-ins, not decide admissions.
5. Payroll-relevant fields only (bank, pay structure, statutory ids).
6. Class teacher drafts remarks / requests certificates for their class; publication or issue needs the approver.
7. Parents see completed assessment results, never question content before the window closes.
8. Class teacher sees paid/overdue flag for their class only, no amounts, and only if the school enables it (off by default).
9. Parents may **request**; a staff approver decides.
10. Within a configured amount limit; above it, Principal.
11. Separation of duties: HR prepares, Accountant verifies, Principal approves. No one approves a run they prepared.
12. Can raise a purchase requisition or item request and see its status.
13. Only while a trip carrying that child is live.
14. Host can see and pre-approve their own visitors.
15. Nurse owns health records. Teachers and wardens see only the emergency summary (allergies, conditions flagged "share with care staff"). Principal sees incidents, not the full file.
16. May draft announcements for their function; sending to all parents needs a publisher permission.
17. Only through an audited "review conversation" action with a recorded reason.
18. Propose events or photos; publishing needs a publisher.
19. Staff certificates (experience, employment letters).
20. Fee forecasting only.
21. Room / facility booking requests.

## 4. Permission catalogue convention

- Format: `<resource>.<action>` or `<resource>.<sub>.<action>`; lower snake case.
- Standard actions: `read`, `create`, `update`, `delete`, `approve`, `publish`, `export`, `import`, `override`.
- `export` is always separate from `read`.
- Sensitive field groups are separate permissions: `students.sensitive.read`, `employees.compensation.read`, `health.records.read`.
- Each module's specification lists its roles; the seeded catalogue is generated from [12 API documentation](12-api-architecture-and-endpoints.md), where every endpoint declares its required permission.

## 5. Separation of duties

| Process | Maker | Checker | Rule |
|---|---|---|---|
| Fee concession | Accountant | Principal (or VP within limit) | `created_by ≠ approved_by` |
| Refund | Accountant | Principal | `created_by ≠ approved_by` |
| Purchase order | Accountant / Store Keeper | Principal | Goods receipt by a different user than the PO approver |
| Payroll run | HR Manager | Accountant verifies, Principal approves | Three distinct users |
| Marks | Subject teacher | Exam Coordinator, then Principal publishes | Changes after moderation need a reason |
| Journal reversal | Accountant | Principal | Original entry stays |
| Role grant of `SCHOOL_ADMIN` | School Admin | Second School Admin or Principal | Cannot self-grant |

## 6. Locked invariants

These are enforced in code and cannot be changed from the UI:

1. No role can edit or delete audit log rows.
2. No role can hard-delete financial records.
3. A user cannot approve their own request where a checker is required.
4. A user cannot grant a permission they do not hold.
5. At least one active `SCHOOL_ADMIN` with MFA must exist.
6. `STUDENT` and `PARENT` roles can never be given `all` scope.
7. Health records require an explicit `health.*` permission; they are not implied by `students.read` at any scope.

## 7. Account types and logins

| Account | Identifier | Factor | Session lifetime |
|---|---|---|---|
| Administrative / finance staff | Work email | Password + TOTP | 8 h absolute, 30 min idle (web) |
| Teachers and other staff (web) | Work email or employee code | Password, TOTP if required | 12 h absolute, 60 min idle |
| Teachers and other staff (mobile) | Same | Password, then device unlock | 30 days, revocable |
| Parents | Mobile number | OTP, optional password | 90 days on a trusted device |
| Students | Admission number | Password set by guardian-approved activation | 30 days |
| Gate / bus devices | Enrolled device + staff PIN | Device token + PIN | Shift-length |
