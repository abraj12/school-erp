# 10. Entity Relationship Diagrams

Diagrams show keys and the relationships that matter for understanding. Full column lists are in [09](09-database-schema.md). One diagram per area, because a single diagram of the whole database is unreadable.

## 1. The spine: people, years, enrolment

```mermaid
erDiagram
  persons ||--o| users : "may log in as"
  persons ||--o| students : "may be"
  persons ||--o| guardians : "may be"
  persons ||--o| employees : "may be"
  persons ||--o| alumni : "may become"
  students ||--o{ student_guardians : has
  guardians ||--o{ student_guardians : has
  students ||--o{ enrollments : "one per year"
  academic_years ||--o{ enrollments : contains
  academic_years ||--o{ sections : contains
  academic_years ||--o{ terms : contains
  classes ||--o{ sections : "divided into"
  sections ||--o{ enrollments : holds
  employees |o--o{ sections : "class teacher of"
  departments ||--o{ employees : employs
```

## 2. Identity and access

```mermaid
erDiagram
  users ||--o{ sessions : owns
  users ||--o{ user_mfa_factors : owns
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : "assigned through"
  roles ||--o{ role_permissions : grants
  permissions ||--o{ role_permissions : "granted through"
  devices |o--o{ sessions : "used by"
  users |o--o{ devices : owns
  users |o--o{ audit_events : "acts in"
  users |o--o{ login_events : produces
```

## 3. Admissions

```mermaid
erDiagram
  academic_years ||--o{ admission_cycles : has
  admission_cycles ||--o{ admission_seats : offers
  classes ||--o{ admission_seats : "seats for"
  admission_cycles ||--o{ applications : receives
  enquiries |o--o{ applications : "converts to"
  enquiries ||--o{ enquiry_followups : has
  applications ||--o{ application_documents : has
  applications ||--o{ application_assessments : has
  applications |o--o| students : "registers as"
  applications |o--o{ payments : "application fee"
  files ||--o{ application_documents : stores
```

## 4. Academic structure and timetable

```mermaid
erDiagram
  academic_years ||--|| session_configs : configured_by
  academic_years ||--o{ class_subjects : defines
  classes ||--o{ class_subjects : takes
  subjects ||--o{ class_subjects : "taught as"
  enrollments ||--o{ student_subjects : elects
  class_subjects ||--o{ student_subjects : "elected in"
  employees ||--o{ teaching_assignments : holds
  sections ||--o{ teaching_assignments : needs
  subjects ||--o{ teaching_assignments : for
  academic_years ||--o{ period_templates : has
  period_templates ||--o{ periods : contains
  sections ||--o{ timetables : has
  timetables ||--o{ timetable_slots : contains
  periods ||--o{ timetable_slots : at
  employees ||--o{ timetable_slots : teaches
  rooms |o--o{ timetable_slots : in
  timetable_slots ||--o{ substitutions : "covered by"
```

## 5. Attendance and devices

```mermaid
erDiagram
  sections ||--o{ attendance_registers : has
  periods |o--o{ attendance_registers : "optional period"
  attendance_registers ||--o{ attendance_records : contains
  enrollments ||--o{ attendance_records : "marked in"
  students ||--o{ student_leave_requests : submits
  persons ||--o{ credentials : holds
  devices ||--o{ device_punches : reports
  persons |o--o{ device_punches : "matched to"
  employees ||--o{ staff_attendance : has
```

## 6. Learning

```mermaid
erDiagram
  sections ||--o{ homework : receives
  subjects ||--o{ homework : for
  homework ||--o{ homework_attachments : has
  homework ||--o{ homework_submissions : collects
  enrollments ||--o{ homework_submissions : makes
  homework_submissions ||--o{ submission_files : has
  courses ||--o{ course_units : contains
  course_units ||--o{ lessons : contains
  lessons ||--o{ lesson_progress : tracked_by
  lessons |o--o{ study_materials : references
  sections ||--o{ online_sessions : schedules
  online_sessions ||--o{ online_session_joins : records
  subjects ||--o{ questions : has
  assessments ||--o{ assessment_questions : uses
  questions ||--o{ assessment_questions : "snapshotted in"
  assessments ||--o{ assessment_attempts : has
  enrollments ||--o{ assessment_attempts : takes
  assessment_attempts ||--o{ assessment_answers : contains
  labs ||--o{ lab_bookings : has
  labs ||--o{ lab_incidents : logs
```

## 7. Examinations, results, promotion, certificates

```mermaid
erDiagram
  academic_years ||--o{ exams : has
  terms ||--o{ exams : groups
  exams ||--o{ exam_papers : contains
  class_subjects ||--o{ exam_papers : "examined by"
  exam_papers ||--o{ exam_seating : seats
  exam_papers ||--o{ marks : collects
  enrollments ||--o{ marks : scores
  enrollments ||--o{ report_cards : receives
  grading_schemes ||--o{ grade_bands : defines
  grading_schemes ||--o{ session_configs : "bound by"
  promotion_runs ||--o{ promotion_items : contains
  enrollments ||--o{ promotion_items : "decided for"
  certificate_templates ||--o{ certificates : renders
  persons ||--o{ certificates : "issued to"
  students |o--o{ achievements : earns
```

## 8. Fees, payments and ledger

```mermaid
erDiagram
  fee_structures ||--o{ fee_structure_items : contains
  fee_heads ||--o{ fee_structure_items : "priced in"
  students ||--o{ fee_assignments : has
  fee_structures |o--o{ fee_assignments : "assigned as"
  scholarship_schemes ||--o{ scholarship_awards : grants
  students ||--o{ scholarship_awards : receives
  invoice_runs |o--o{ invoices : generates
  students ||--o{ invoices : owes
  invoices ||--o{ invoice_lines : contains
  fee_heads ||--o{ invoice_lines : "charged under"
  payments ||--o{ payment_allocations : split_into
  invoices ||--o{ payment_allocations : settled_by
  students ||--o{ advance_balances_movements : "credit history"
  payments ||--o{ refunds : "refunded by"
  settlements |o--o{ reconciliation_items : matched_in
  payments |o--o{ reconciliation_items : matched_in
  journal_entries ||--|{ journal_lines : contains
  ledger_accounts ||--o{ journal_lines : "posted to"
  ledger_accounts ||--o{ fee_heads : "income account"
  journal_entries |o--o| journal_entries : reverses
```

## 9. HR and payroll

```mermaid
erDiagram
  job_openings ||--o{ job_applications : receives
  job_applications ||--o{ interviews : has
  job_applications |o--o| employees : "hired as"
  employees ||--o{ employee_events : history
  employees ||--o{ employee_bank_accounts : paid_into
  employees ||--o{ leave_requests : requests
  leave_types ||--o{ leave_requests : "typed by"
  employees ||--o{ leave_balance_movements : "balance history"
  employees ||--o{ salary_structures : "paid by"
  payroll_runs ||--o{ payslips : produces
  employees ||--o{ payslips : receives
  payroll_runs |o--o| journal_entries : "posted as"
  appraisal_cycles ||--o{ appraisals : contains
  employees ||--o{ appraisals : "appraised in"
  employees ||--o{ duty_rosters : "rostered in"
```

## 10. Procurement, inventory, assets, expenses

```mermaid
erDiagram
  departments ||--o{ purchase_requisitions : raises
  purchase_requisitions |o--o{ purchase_orders : "ordered by"
  vendors ||--o{ purchase_orders : supplies
  purchase_orders ||--|{ purchase_order_lines : contains
  purchase_orders ||--o{ goods_receipts : "received by"
  goods_receipts ||--|{ goods_receipt_lines : contains
  purchase_order_lines ||--o{ goods_receipt_lines : fulfils
  inventory_items ||--o{ stock_movements : moves
  stores ||--o{ stock_movements : in
  inventory_items ||--o{ assets : "instances of"
  assets ||--o{ asset_assignments : history
  expense_categories ||--o{ expenses : classifies
  vendors |o--o{ expenses : "billed by"
  expense_categories ||--o{ budgets : "capped by"
```

## 11. Campus: buildings, visitors, gate, maintenance, health

```mermaid
erDiagram
  buildings ||--o{ rooms : contains
  rooms ||--o{ facility_bookings : booked
  visitors ||--o{ visits : makes
  students |o--o{ visits : "visited in"
  persons ||--o{ gate_passes : "issued to"
  rooms |o--o{ work_orders : location
  assets |o--o{ work_orders : subject
  vehicles |o--o{ work_orders : subject
  work_orders ||--o{ work_order_events : history
  rooms ||--o{ room_inspections : inspected
  persons ||--o| health_profiles : has
  persons ||--o{ health_visits : has
```

## 12. Hostel and mess

```mermaid
erDiagram
  buildings ||--o| hostels : "operates as"
  rooms ||--o{ beds : contains
  students ||--o{ hostel_admissions : applies
  academic_years ||--o{ hostel_admissions : for
  hostel_admissions ||--o{ bed_allocations : "allocated by"
  beds ||--o{ bed_allocations : "occupied through"
  hostels ||--o{ warden_assignments : "run by"
  employees ||--o{ warden_assignments : "serves as"
  hostels ||--o{ hostel_roll_calls : holds
  hostel_roll_calls ||--o{ hostel_roll_call_records : contains
  hostel_admissions ||--o{ hostel_roll_call_records : "marked in"
  hostel_admissions ||--o{ hostel_visitor_allowlist : allows
  meal_venues ||--o{ menus : publishes
  meal_venues ||--o{ menu_items : sells
  meal_venues ||--o{ meal_plans : offers
  meal_plans ||--o{ meal_subscriptions : "subscribed by"
  students ||--o{ meal_subscriptions : has
  students ||--o{ meal_attendance : records
  students ||--o{ canteen_wallet_movements : "wallet history"
```

## 13. Transport

```mermaid
erDiagram
  routes ||--o{ route_stops : "ordered stops"
  routes ||--o{ trip_templates : runs
  vehicles ||--o{ trip_templates : "default vehicle"
  employees ||--o{ trip_templates : drives
  trip_templates ||--o{ trips : "instantiated daily"
  students ||--o{ transport_allocations : has
  route_stops ||--o{ transport_allocations : "pickup or drop"
  trip_templates ||--o{ transport_allocations : "seat on"
  trips ||--o{ trip_boarding_events : records
  students ||--o{ trip_boarding_events : "boards in"
  vehicles ||--o{ vehicle_positions : reports
  vehicles ||--o{ vehicle_documents : holds
```

## 14. Library

```mermaid
erDiagram
  book_titles ||--o{ book_copies : "physical copies"
  book_copies ||--o{ loans : "lent through"
  persons ||--o{ loans : borrows
  book_titles ||--o{ book_reservations : "reserved via"
  persons ||--o{ book_reservations : reserves
  invoices |o--o{ loans : "fine billed on"
```

## 15. Communication and notifications

```mermaid
erDiagram
  persons ||--o{ notifications : receives
  notifications ||--o{ notification_deliveries : "delivered through"
  persons ||--o{ notification_preferences : sets
  announcements ||--o{ announcement_acks : acknowledged_by
  school_documents |o--o{ announcements : "referenced by"
  school_documents ||--o{ school_document_versions : versions
  students ||--o{ conversations : about
  conversations ||--o{ conversation_participants : includes
  conversations ||--o{ messages : contains
  ptm_events ||--o{ ptm_slots : offers
  ticket_categories ||--o{ tickets : classifies
  tickets ||--o{ ticket_events : history
  reminder_rules ||--o{ reminder_dispatches : fires
  calendar_events ||--o{ event_registrations : collects
  calendar_events |o--o{ gallery_albums : "pictured in"
  gallery_albums ||--o{ gallery_items : contains
```

## 16. Administration, reporting, AI

```mermaid
erDiagram
  approval_chains ||--o{ approval_requests : governs
  approval_requests ||--o{ approval_decisions : "decided by"
  users ||--o{ approval_requests : raises
  report_definitions ||--o{ report_runs : executed_as
  report_definitions ||--o{ report_schedules : scheduled_as
  files |o--o{ report_runs : "output file"
  ai_runs ||--o{ ai_insights : produces
  users |o--o{ ai_insights : reviews
  files ||--o{ person_documents : stores
  persons ||--o{ person_documents : owns
  document_types ||--o{ person_documents : typed_by
```
