# 09. Complete Database Schema

PostgreSQL 18, one database, one application schema. This is the canonical list of tables; module specifications refer to these names. Diagrams are in [10](10-entity-relationship-diagrams.md), constraints and indexes in [11](11-database-relationships-and-constraints.md).

## Conventions

- Every table has `id uuid` (UUIDv7, primary key) unless it is a pure join table, plus `created_at timestamptz` and `updated_at timestamptz`. These are **not** repeated below.
- Tables marked **A** also have `created_by uuid → users` and `updated_by uuid → users`.
- `→ t` means foreign key to `t.id`. `?` means nullable. `₹` means `bigint` paise. `enum(...)` values are upper snake case.
- Names are plural snake case. No `tenant_id` or `school_id` anywhere.
- Soft deletion (`archived_at timestamptz?`) is used only for master data. Transactional and financial rows are never deleted.

## Platform

| Table | Columns | Notes |
|---|---|---|
| `school_profile` A | name, legal_name, board, affiliation_no?, udise_code?, address jsonb, phone, email, website?, logo_file_id? → files, timezone, currency, locale | Singleton, enforced by constraint |
| `settings` A | key text unique, value jsonb, category, is_secret bool | Secrets hold only a Secrets Manager reference |
| `number_sequences` | key text unique, prefix_pattern, next_value bigint, reset_policy enum(NEVER,ACADEMIC_YEAR,FINANCIAL_YEAR), period_key | Admission no., receipt no., certificate no. |
| `feature_flags` A | key text unique, enabled bool, description | |
| `integrations` A | provider enum, enabled bool, config jsonb, secret_ref text, health_status enum(OK,DEGRADED,DOWN,UNKNOWN), last_checked_at? | |
| `api_clients` A | name, key_hash, scopes text[], ip_allowlist cidr[], expires_at, revoked_at? | Devices and server-to-server |
| `webhook_events` | provider enum, external_id text, payload jsonb, signature_valid bool, status enum(RECEIVED,PROCESSED,FAILED,IGNORED), error?, processed_at? | unique(provider, external_id) |
| `outbox_events` | type text, aggregate_type, aggregate_id uuid, payload jsonb, published_at?, attempts int | Transactional outbox |
| `idempotency_keys` | user_id → users, key text, request_hash, response_status int, response_body jsonb, expires_at | unique(user_id, key) |
| `import_jobs` A | kind enum, file_id → files, status enum(UPLOADED,VALIDATING,READY,COMMITTING,DONE,FAILED), stats jsonb, error_file_id? → files | Bulk imports |
| `backup_runs` | kind enum(SNAPSHOT,LOGICAL,FILES,RESTORE_DRILL), status enum(RUNNING,SUCCESS,FAILED), started_at, finished_at?, location, size_bytes?, checksum?, notes? | Reported by infrastructure jobs |

## Identity and access

| Table | Columns | Notes |
|---|---|---|
| `persons` A | first_name, middle_name?, last_name?, date_of_birth date?, gender enum, photo_file_id? → files, primary_phone?, email citext?, address jsonb?, blood_group? | One row per human |
| `users` | person_id → persons unique, login_identifier citext unique, password_hash?, status enum(INVITED,ACTIVE,LOCKED,DISABLED), mfa_required bool, must_change_password bool, last_login_at?, failed_attempts int, locked_until? | A person has at most one login |
| `user_mfa_factors` | user_id → users, type enum(TOTP), secret_encrypted bytea, confirmed_at?, last_used_step bigint?, recovery_codes_hash text[] | `last_used_step` rejects a replayed TOTP code |
| `sessions` | user_id → users, token_hash unique, kind enum(WEB,MOBILE,DEVICE), device_id? → devices, ip inet, user_agent, expires_at, idle_expires_at, mfa_verified_at?, revoked_at?, revoke_reason? | Opaque tokens, stored hashed |
| `auth_tokens` | user_id → users, purpose enum(INVITE,PASSWORD_RESET,MFA_CHALLENGE), token_hash unique, expires_at, attempts int, consumed_at? | Single-use links and short-lived MFA challenges, stored hashed |
| `devices` A | label, kind enum(PERSONAL,GATE,BUS,KIOSK), owner_user_id? → users, device_token_hash, push_token?, platform, last_seen_at?, revoked_at? | |
| `otp_challenges` | destination text, purpose enum(LOGIN,RESET,VERIFY_PHONE,VERIFY_EMAIL), code_hash, expires_at, attempts int, consumed_at? | |
| `roles` A | key text unique, name, description, is_system bool, mfa_required bool | |
| `permissions` | key text unique, description, is_sensitive bool | Seeded from code |
| `role_permissions` | role_id → roles, permission_id → permissions, scope enum(OWN,LINKED,ASSIGNED,CLASS,DEPARTMENT,HOSTEL,TRIP,ALL) | PK(role_id, permission_id, scope) |
| `user_roles` A | user_id → users, role_id → roles, valid_from date, valid_until date?, status enum(PENDING,ACTIVE), approved_by? → users | `PENDING` is a `SCHOOL_ADMIN` grant awaiting its second approver; it grants nothing |
| `login_events` | user_id? → users, identifier_hash, outcome enum, ip inet, user_agent, occurred_at | Partitioned by month; primary key `(id, occurred_at)` |

## Audit

| Table | Columns | Notes |
|---|---|---|
| `audit_events` | seq bigint, occurred_at, actor_user_id? → users, actor_kind enum(USER,SYSTEM,DEVICE,WEBHOOK), action text, entity_type, entity_id uuid, before jsonb?, after jsonb?, reason?, ip inet?, request_id, prev_hash bytea?, row_hash bytea | Append-only, partitioned by month (primary key `(id, occurred_at)`, as PostgreSQL requires the partition key in it). `seq`, `prev_hash` and `row_hash` are set by an insert trigger |

## Files and documents

| Table | Columns | Notes |
|---|---|---|
| `files` A | bucket, object_key unique, original_name, mime_type, size_bytes bigint, sha256, classification enum(PUBLIC,INTERNAL,CONFIDENTIAL,RESTRICTED), scan_status enum(PENDING,CLEAN,INFECTED,ERROR), retention_class, owner_type text?, owner_id uuid?, linked_at?, delete_after date? | The only table that knows about S3. `owner_*` names the record whose access rules govern the file; unlinked after 24 h means orphan |
| `document_types` A | key unique, name, applies_to enum(STUDENT,EMPLOYEE,SCHOOL,VEHICLE,VENDOR), required bool, has_expiry bool, classification | |
| `person_documents` A | person_id → persons, document_type_id → document_types, file_id → files, number_masked?, issued_on?, expires_on?, verification enum(PENDING,VERIFIED,REJECTED), verified_by? → users | Student and staff documents (M056) |
| `school_documents` A | doc_number unique, title, category enum(CIRCULAR,POLICY,FORM,MINUTES,OTHER), status enum(DRAFT,IN_REVIEW,APPROVED,ARCHIVED), current_version_id? → school_document_versions | M077 |
| `school_document_versions` A | school_document_id → school_documents, version int, file_id → files, change_note | unique(school_document_id, version) |
| `file_access_logs` | file_id → files, user_id → users, action enum(VIEW,DOWNLOAD), ip inet | For CONFIDENTIAL and RESTRICTED |

## Academic structure

| Table | Columns | Notes |
|---|---|---|
| `academic_years` A | name unique, starts_on, ends_on, status enum(PLANNED,ACTIVE,CLOSING,CLOSED) | At most one ACTIVE |
| `terms` A | academic_year_id → academic_years, name, starts_on, ends_on, sequence int | No overlap within a year |
| `session_configs` A | academic_year_id → academic_years unique, weekly_off int[], grading_scheme_id? → grading_schemes, attendance_mode enum(DAILY,SESSION,PERIOD), min_attendance_pct numeric | |
| `departments` A | name unique, kind enum(ACADEMIC,ADMINISTRATIVE,SUPPORT), head_employee_id? → employees, archived_at? | |
| `classes` A | name unique, level int, stage enum(PRE_PRIMARY,PRIMARY,MIDDLE,SECONDARY,SENIOR), archived_at? | Grade levels |
| `streams` A | name unique, archived_at? | Science, Commerce, etc. |
| `sections` A | academic_year_id → academic_years, class_id → classes, stream_id? → streams, name, capacity int, class_teacher_id? → employees, room_id? → rooms | unique(year, class, stream, name) |
| `subjects` A | code unique, name, kind enum(THEORY,PRACTICAL,CO_SCHOLASTIC), department_id? → departments, archived_at? | |
| `class_subjects` A | academic_year_id → academic_years, class_id → classes, stream_id? → streams, subject_id → subjects, is_elective bool, elective_group?, periods_per_week int | |
| `student_subjects` A | enrollment_id → enrollments, class_subject_id → class_subjects | Elective choices |
| `teaching_assignments` A | employee_id → employees, section_id → sections, subject_id → subjects, valid_from, valid_until? | M008 |
| `period_templates` A | academic_year_id → academic_years, name, days int[] | Bell schedule |
| `periods` | period_template_id → period_templates, sequence int, starts_at time, ends_at time, is_break bool | |
| `timetables` A | academic_year_id → academic_years, section_id → sections, effective_from, effective_to?, status enum(DRAFT,PUBLISHED,SUPERSEDED) | |
| `timetable_slots` | timetable_id → timetables, weekday int, period_id → periods, subject_id → subjects, employee_id → employees, room_id? → rooms | |
| `substitutions` A | date, timetable_slot_id → timetable_slots, absent_employee_id → employees, substitute_employee_id? → employees, status enum(OPEN,ASSIGNED,ACCEPTED,DECLINED,COMPLETED,CANCELLED), reason | |

## People and admissions

| Table | Columns | Notes |
|---|---|---|
| `students` A | person_id → persons unique, admission_no unique, admitted_on, status enum(ACTIVE,SUSPENDED,TRANSFERRED,WITHDRAWN,GRADUATED,DECEASED), house_id? → houses, category?, national_id_encrypted? bytea, apaar_id? | |
| `houses` A | name unique, color | |
| `enrollments` A | student_id → students, academic_year_id → academic_years, section_id → sections, roll_no int?, status enum(ACTIVE,TRANSFERRED_SECTION,PROMOTED,DETAINED,LEFT,COMPLETED), joined_on, left_on? | One ACTIVE per student per year |
| `student_status_events` A | student_id → students, from_status, to_status, effective_on, reason | History |
| `guardians` A | person_id → persons unique, occupation? | |
| `student_guardians` A | student_id → students, guardian_id → guardians, relation enum(FATHER,MOTHER,LEGAL_GUARDIAN,OTHER), is_primary bool, portal_access bool, pickup_allowed bool, is_fee_payer bool, custody_note_restricted? | unique(student_id, guardian_id) |
| `consents` A | person_id → persons, given_by_guardian_id? → guardians, purpose text, notice_version, method enum, granted_at, withdrawn_at? | DPDP consent record |
| `enquiries` A | source enum(WEBSITE,WALK_IN,PHONE,REFERRAL,EVENT), child_name, class_id → classes, academic_year_id → academic_years, contact_name, contact_phone, contact_email?, status enum(NEW,CONTACTED,VISIT_SCHEDULED,APPLIED,CLOSED_LOST), assigned_to? → users, lost_reason? | M070 |
| `enquiry_followups` A | enquiry_id → enquiries, due_on, done_at?, note | |
| `admission_cycles` A | academic_year_id → academic_years, name, opens_on, closes_on, application_fee ₹ | |
| `admission_seats` A | admission_cycle_id → admission_cycles, class_id → classes, stream_id? → streams, seats int | |
| `applications` A | application_no unique, admission_cycle_id → admission_cycles, enquiry_id? → enquiries, class_id → classes, stream_id? → streams, applicant jsonb, guardians jsonb, status enum(DRAFT,SUBMITTED,UNDER_REVIEW,TEST_SCHEDULED,WAITLISTED,OFFERED,ACCEPTED,REJECTED,WITHDRAWN,REGISTERED,EXPIRED), offer_expires_on?, student_id? → students, decision_by? → users, decision_reason? | Applicant data is jsonb until registration creates `persons` |
| `application_documents` A | application_id → applications, document_type_id → document_types, file_id → files, verification enum | |
| `application_assessments` A | application_id → applications, kind enum(TEST,INTERVIEW), scheduled_at, score?, remarks? | |
| `alumni` A | person_id → persons unique, student_id → students unique, leaving_year, last_class_id → classes, current_occupation?, current_city?, directory_opt_in bool | M075 |

## Attendance

| Table | Columns | Notes |
|---|---|---|
| `attendance_registers` A | section_id → sections, date, session enum(FULL_DAY,MORNING,AFTERNOON,PERIOD), period_id? → periods, status enum(OPEN,SUBMITTED,LOCKED), submitted_at? | unique(section, date, session, period) |
| `attendance_records` A | register_id → attendance_registers, enrollment_id → enrollments, status enum(PRESENT,ABSENT,LATE,HALF_DAY,ON_LEAVE,EXCUSED), source enum(MANUAL,BIOMETRIC,RFID,QR,OFFLINE), remark?, client_uuid? uuid unique | unique(register, enrollment). Partitioned by academic year |
| `student_leave_requests` A | student_id → students, from_date, to_date, reason, status enum(PENDING,APPROVED,REJECTED,CANCELLED), decided_by? → users | |
| `device_punches` | device_id → devices, source enum(BIOMETRIC,RFID,QR), credential_ref text, person_id? → persons, punched_at, received_at, external_id text, processed_at?, result enum(MATCHED,UNKNOWN,DUPLICATE,IGNORED) | unique(device_id, external_id) |
| `credentials` A | person_id → persons, kind enum(BIOMETRIC_ID,RFID_CARD,QR), ref_hash text, issued_at, revoked_at? | No biometric templates are stored |

## Learning

| Table | Columns | Notes |
|---|---|---|
| `homework` A | section_id → sections, subject_id → subjects, title, instructions, assigned_on, due_at, max_marks?, allow_late bool, status enum(DRAFT,PUBLISHED,CLOSED,CANCELLED) | |
| `homework_attachments` | homework_id → homework, file_id → files | |
| `homework_submissions` | homework_id → homework, enrollment_id → enrollments, attempt int, text?, submitted_at, is_late bool, status enum(SUBMITTED,RETURNED,EVALUATED), marks?, feedback?, evaluated_by? → users, evaluated_at? | unique(homework, enrollment, attempt) |
| `submission_files` | submission_id → homework_submissions, file_id → files | |
| `courses` A | academic_year_id → academic_years, class_id → classes, subject_id → subjects, title, status enum(DRAFT,PUBLISHED,ARCHIVED) | LMS |
| `course_units` | course_id → courses, sequence int, title | |
| `lessons` A | unit_id → course_units, sequence int, title, body jsonb, release_at? | |
| `lesson_progress` | lesson_id → lessons, enrollment_id → enrollments, completed_at? | unique(lesson, enrollment) |
| `study_materials` A | class_id → classes, subject_id → subjects, section_id? → sections, lesson_id? → lessons, title, kind enum(FILE,LINK,VIDEO), file_id? → files, url?, published_at? | |
| `online_sessions` A | section_id → sections, subject_id → subjects, employee_id → employees, provider enum(GOOGLE_MEET,ZOOM,TEAMS,OTHER), join_url, starts_at, ends_at, status enum(SCHEDULED,LIVE,ENDED,CANCELLED), recording_url? | |
| `online_session_joins` | online_session_id → online_sessions, enrollment_id → enrollments, joined_at | |
| `questions` A | subject_id → subjects, class_id → classes, chapter, kind enum(MCQ,MULTI,TRUE_FALSE,NUMERIC,SHORT,LONG), body jsonb, answer_key jsonb, marks numeric, difficulty enum(EASY,MEDIUM,HARD), status enum(DRAFT,APPROVED,RETIRED), version int | |
| `assessments` A | section_id → sections, subject_id → subjects, title, opens_at, closes_at, duration_min int, shuffle bool, max_attempts int, result_release enum(IMMEDIATE,AFTER_CLOSE,MANUAL), status enum(DRAFT,PUBLISHED,CLOSED,RESULTS_RELEASED) | |
| `assessment_questions` | assessment_id → assessments, question_id → questions, sequence int, marks numeric, snapshot jsonb | Snapshot freezes the question as used |
| `assessment_attempts` | assessment_id → assessments, enrollment_id → enrollments, attempt int, started_at, deadline_at, submitted_at?, status enum(IN_PROGRESS,SUBMITTED,AUTO_SUBMITTED,GRADED), score numeric? | |
| `assessment_answers` | attempt_id → assessment_attempts, assessment_question_id → assessment_questions, answer jsonb, awarded numeric?, graded_by? → users | unique(attempt, assessment_question) |
| `labs` A | name, room_id → rooms, in_charge_id? → employees, safety_notes | |
| `lab_bookings` A | lab_id → labs, section_id → sections, employee_id → employees, during tstzrange, experiment, status enum(BOOKED,COMPLETED,CANCELLED) | Exclusion constraint on (lab, during) |
| `lab_incidents` A | lab_id → labs, occurred_at, description, severity enum(LOW,MEDIUM,HIGH), action_taken? | |

## Examinations, results, achievements, certificates

| Table | Columns | Notes |
|---|---|---|
| `grading_schemes` A | name unique, kind enum(MARKS,GRADES,MIXED), archived_at? | |
| `grade_bands` | grading_scheme_id → grading_schemes, grade, min_pct numeric, max_pct numeric, grade_point numeric? | No overlap |
| `exams` A | academic_year_id → academic_years, term_id → terms, name, kind enum(UNIT,MIDTERM,FINAL,PRACTICAL,INTERNAL), weight_pct numeric, status enum(DRAFT,SCHEDULED,IN_PROGRESS,MARKS_ENTRY,MODERATION,APPROVED,PUBLISHED,REVOKED) | |
| `exam_papers` A | exam_id → exams, class_subject_id → class_subjects, date, starts_at time, duration_min int, max_marks numeric, pass_marks numeric | |
| `exam_seating` | exam_paper_id → exam_papers, enrollment_id → enrollments, room_id → rooms, seat_no, invigilator_id? → employees | |
| `marks` A | exam_paper_id → exam_papers, enrollment_id → enrollments, marks numeric?, status enum(PRESENT,ABSENT,EXEMPT,MALPRACTICE), moderation_note?, client_uuid? uuid unique | unique(paper, enrollment) |
| `report_cards` A | enrollment_id → enrollments, term_id? → terms, kind enum(TERM,ANNUAL), version int, snapshot jsonb, remarks?, file_id? → files, status enum(DRAFT,APPROVED,PUBLISHED,REVOKED), published_at? | Snapshot is immutable after approval |
| `promotion_runs` A | from_year_id → academic_years, to_year_id → academic_years, status enum(DRAFT,REVIEW,APPROVED,EXECUTED,FAILED) | |
| `promotion_items` | promotion_run_id → promotion_runs, enrollment_id → enrollments, outcome enum(PROMOTE,DETAIN,GRADUATE,LEAVE,HOLD), target_section_id? → sections, note? | |
| `achievements` A | student_id? → students, employee_id? → employees, title, category, level enum(SCHOOL,DISTRICT,STATE,NATIONAL,INTERNATIONAL), achieved_on, certificate_file_id? → files, publish_on_website bool, status enum(SUBMITTED,APPROVED,REJECTED) | |
| `certificate_templates` A | kind enum(TRANSFER,BONAFIDE,CHARACTER,STUDY,EXPERIENCE,PARTICIPATION,CUSTOM), name, html, version int, archived_at? | |
| `certificates` A | certificate_no unique, template_id → certificate_templates, person_id → persons, data_snapshot jsonb, file_id? → files, verify_code unique, status enum(REQUESTED,APPROVED,ISSUED,REJECTED,REVOKED), issued_on? | |

## Finance

| Table | Columns | Notes |
|---|---|---|
| `fee_heads` A | code unique, name, kind enum(TUITION,ADMISSION,EXAM,TRANSPORT,HOSTEL,MESS,LIBRARY_FINE,OTHER), ledger_account_id → ledger_accounts, refundable bool, archived_at? | |
| `fee_structures` A | academic_year_id → academic_years, name, class_id? → classes, stream_id? → streams, residency enum(ANY,DAY,HOSTEL), status enum(DRAFT,APPROVED,RETIRED) | |
| `fee_structure_items` | fee_structure_id → fee_structures, fee_head_id → fee_heads, amount ₹, frequency enum(ONE_TIME,MONTHLY,QUARTERLY,TERM,ANNUAL), due_rule jsonb | |
| `late_fee_rules` A | fee_head_id? → fee_heads, grace_days int, kind enum(FLAT,PER_DAY,PERCENT), value numeric, cap ₹? | |
| `fee_assignments` A | student_id → students, fee_structure_id? → fee_structures, fee_head_id? → fee_heads, override_amount ₹?, valid_from, valid_until?, source enum(STRUCTURE,TRANSPORT,HOSTEL,MESS,MANUAL) | |
| `scholarship_schemes` A | name unique, kind enum(SCHOLARSHIP,CONCESSION,SIBLING,STAFF_WARD,RTE), calc enum(FLAT,PERCENT), value numeric, fee_head_ids uuid[], budget ₹? | |
| `scholarship_awards` A | scheme_id → scholarship_schemes, student_id → students, academic_year_id → academic_years, status enum(PROPOSED,APPROVED,REJECTED,REVOKED), approved_by? → users, reason | |
| `invoices` A | invoice_no unique, student_id → students, academic_year_id → academic_years, period_key text, issue_date, due_date, total ₹, status enum(DRAFT,ISSUED,PARTIALLY_PAID,PAID,CANCELLED), generation_run_id? → invoice_runs | |
| `invoice_lines` | invoice_id → invoices, fee_head_id → fee_heads, kind enum(CHARGE,CONCESSION,LATE_FEE,ADJUSTMENT), amount ₹, description, source_key text, voided bool | unique(student-level source_key) where not voided, prevents double billing, see doc 11 |
| `invoice_runs` A | academic_year_id → academic_years, period_key, filter jsonb, status enum(PREVIEW,APPROVED,RUNNING,DONE,FAILED), stats jsonb | |
| `payments` A | receipt_no unique?, student_id? → students, application_id? → applications, payer_guardian_id? → guardians, intended_invoice_ids uuid[], method enum(ONLINE,CASH,CHEQUE,DD,BANK_TRANSFER,UPI_COUNTER,POS), amount ₹, status enum(INITIATED,PENDING,CAPTURED,FAILED,EXPIRED,BOUNCED,REVERSED), provider_order_id? unique, provider_payment_id? unique, instrument_ref?, received_on?, collected_by? → users, receipt_file_id? → files | |
| `payment_allocations` | payment_id → payments, invoice_id → invoices, amount ₹ | |
| `advance_balances_movements` | student_id → students, payment_id? → payments, invoice_id? → invoices, amount ₹ signed, reason enum(OVERPAYMENT,APPLIED,REFUNDED) | Balance = sum |
| `refunds` A | payment_id → payments, amount ₹, reason, status enum(REQUESTED,APPROVED,REJECTED,PROCESSING,COMPLETED,FAILED), provider_refund_id? unique, approved_by? → users | |
| `settlements` | provider enum, provider_settlement_id unique, amount ₹, fees ₹, tax ₹, settled_on, utr? | Razorpay settlement reports |
| `reconciliation_items` A | settlement_id? → settlements, payment_id? → payments, bank_line jsonb?, status enum(MATCHED,UNMATCHED,MISMATCH,RESOLVED), resolution_note? | |
| `cash_closings` A | cashier_id → users, date, expected ₹, counted ₹, status enum(OPEN,SUBMITTED,VERIFIED), note? | |
| `ledger_accounts` A | code unique, name, type enum(ASSET,LIABILITY,EQUITY,INCOME,EXPENSE), parent_id? → ledger_accounts, archived_at? | |
| `journal_entries` A | entry_no unique, date, financial_year text, memo, source_type, source_id uuid, reverses_id? → journal_entries unique | Immutable |
| `journal_lines` | journal_entry_id → journal_entries, ledger_account_id → ledger_accounts, debit ₹, credit ₹, student_id? → students, vendor_id? → vendors, employee_id? → employees | Sum(debit)=sum(credit) per entry |
| `period_locks` A | through_date date, reason | Blocks posting on or before the date |
| `expense_categories` A | name unique, ledger_account_id → ledger_accounts, archived_at? | |
| `expenses` A | expense_no unique, category_id → expense_categories, vendor_id? → vendors, employee_id? → employees, department_id? → departments, amount ₹, tax ₹, incurred_on, description, status enum(DRAFT,SUBMITTED,APPROVED,REJECTED,PAID,CANCELLED), bill_file_id? → files | |
| `budgets` A | financial_year, department_id? → departments, category_id → expense_categories, amount ₹ | |

## HR and payroll

| Table | Columns | Notes |
|---|---|---|
| `employees` A | person_id → persons unique, employee_code unique, department_id → departments, designation, category enum(TEACHING,NON_TEACHING,SUPPORT), employment enum(PERMANENT,PROBATION,CONTRACT,PART_TIME), joined_on, exited_on?, status enum(ACTIVE,ON_NOTICE,SUSPENDED,EXITED), reports_to? → employees | M051 |
| `employee_events` A | employee_id → employees, kind enum(JOINED,CONFIRMED,PROMOTED,TRANSFERRED,SUSPENDED,REINSTATED,EXITED), effective_on, details jsonb | History |
| `employee_bank_accounts` A | employee_id → employees, account_encrypted bytea, ifsc, holder_name, verified bool | |
| `staff_attendance` A | employee_id → employees, date, status enum(PRESENT,ABSENT,LATE,HALF_DAY,ON_LEAVE,ON_DUTY,HOLIDAY), in_at?, out_at?, source enum(MANUAL,BIOMETRIC,RFID,MOBILE) | unique(employee, date) |
| `leave_types` A | code unique, name, paid bool, annual_quota numeric, carry_forward_max numeric, requires_document_after_days int? | |
| `leave_balance_movements` A | employee_id → employees, leave_type_id → leave_types, year text, days numeric signed, reason enum(ACCRUAL,TAKEN,CANCELLED,CARRY_FORWARD,ADJUSTMENT), leave_request_id? → leave_requests | Balance = sum |
| `leave_requests` A | employee_id → employees, leave_type_id → leave_types, from_date, to_date, half_day enum?, days numeric, reason, status enum(PENDING,APPROVED,REJECTED,CANCELLED), decided_by? → users | |
| `job_openings` A | title, department_id → departments, positions int, description, status enum(DRAFT,OPEN,ON_HOLD,FILLED,CLOSED), publish_on_website bool | |
| `job_applications` A | job_opening_id → job_openings, candidate jsonb, resume_file_id? → files, status enum(RECEIVED,SHORTLISTED,INTERVIEW,DEMO,OFFERED,ACCEPTED,HIRED,REJECTED,WITHDRAWN), employee_id? → employees | |
| `interviews` A | job_application_id → job_applications, scheduled_at, panel uuid[], outcome?, score? | |
| `appraisal_cycles` A | name, academic_year_id → academic_years, status enum(DRAFT,SELF,REVIEW,FINAL,CLOSED), rubric jsonb | |
| `appraisals` A | cycle_id → appraisal_cycles, employee_id → employees, reviewer_id → employees, self jsonb?, review jsonb?, rating?, acknowledged_at? | unique(cycle, employee) |
| `id_cards` A | person_id → persons, kind enum(STUDENT,STAFF), card_no unique, valid_until, file_id? → files, status enum(ACTIVE,LOST,REVOKED,EXPIRED) | Used by M057 and student cards |
| `duty_rosters` A | date, employee_id → employees, duty enum(GATE,BUS,EXAM,HOSTEL,CORRIDOR,EVENT,OTHER), during tstzrange, location?, note? | Exclusion constraint per employee |
| `salary_components` A | code unique, name, kind enum(EARNING,DEDUCTION,EMPLOYER_CONTRIBUTION), calc jsonb, ledger_account_id → ledger_accounts, archived_at? | |
| `salary_structures` A | employee_id → employees, effective_from, effective_to?, components jsonb | No overlapping ranges |
| `payroll_runs` A | month date, status enum(DRAFT,PREPARED,VERIFIED,APPROVED,POSTED,PAID,CANCELLED), prepared_by? → users, verified_by? → users, approved_by? → users, journal_entry_id? → journal_entries | One non-cancelled run per month |
| `payslips` | payroll_run_id → payroll_runs, employee_id → employees, snapshot jsonb, gross ₹, deductions ₹, net ₹, lop_days numeric, file_id? → files | unique(run, employee) |

## Procurement, inventory, assets

| Table | Columns | Notes |
|---|---|---|
| `vendors` A | code unique, name, gstin?, pan_encrypted?, contact jsonb, bank_encrypted?, status enum(ACTIVE,BLOCKED), archived_at? | |
| `purchase_requisitions` A | req_no unique, department_id → departments, requested_by → employees, items jsonb, justification, status enum(SUBMITTED,APPROVED,REJECTED,ORDERED,CANCELLED) | |
| `purchase_orders` A | po_no unique, vendor_id → vendors, requisition_id? → purchase_requisitions, total ₹, status enum(DRAFT,APPROVED,SENT,PARTIALLY_RECEIVED,RECEIVED,CLOSED,CANCELLED), approved_by? → users | |
| `purchase_order_lines` | purchase_order_id → purchase_orders, item_id? → inventory_items, description, quantity numeric, unit_price ₹, tax ₹ | |
| `goods_receipts` A | grn_no unique, purchase_order_id → purchase_orders, received_on, received_by → users, bill_file_id? → files | |
| `goods_receipt_lines` | goods_receipt_id → goods_receipts, po_line_id → purchase_order_lines, quantity_accepted numeric, quantity_rejected numeric | |
| `stores` A | name unique, room_id? → rooms, archived_at? | |
| `inventory_items` A | sku unique, name, unit, category, kind enum(CONSUMABLE,ASSET_CLASS), reorder_level numeric, archived_at? | |
| `stock_movements` A | item_id → inventory_items, store_id → stores, quantity numeric signed, reason enum(RECEIPT,ISSUE,RETURN,TRANSFER,ADJUSTMENT,WRITE_OFF,SALE), source_type, source_id uuid | On-hand = sum |
| `item_requests` A | employee_id → employees, store_id → stores, items jsonb, status enum(SUBMITTED,APPROVED,ISSUED,REJECTED) | |
| `assets` A | asset_tag unique, item_id → inventory_items, serial_no?, purchase_order_id? → purchase_orders, cost ₹, acquired_on, status enum(IN_STORE,ASSIGNED,IN_REPAIR,LOST,DISPOSED), warranty_until? | |
| `asset_assignments` A | asset_id → assets, employee_id? → employees, room_id? → rooms, assigned_on, returned_on?, condition_note? | One open assignment per asset |

## Campus operations

| Table | Columns | Notes |
|---|---|---|
| `buildings` A | code unique, name, kind enum(ACADEMIC,ADMIN,HOSTEL,SPORTS,OTHER), archived_at? | |
| `rooms` A | building_id → buildings, code, name, floor int, kind enum(CLASSROOM,LAB,OFFICE,STORE,HALL,DORMITORY,OTHER), capacity int, archived_at? | unique(building, code) |
| `facility_bookings` A | room_id → rooms, requested_by → users, purpose, during tstzrange, status enum(PENDING,APPROVED,REJECTED,CANCELLED) | Exclusion constraint on approved |
| `visitors` A | name, phone, id_type?, id_last4?, photo_file_id? → files, blocked bool, block_reason? | |
| `visits` A | visitor_id → visitors, context enum(SCHOOL,HOSTEL,EVENT), host_user_id? → users, student_id? → students, purpose, status enum(EXPECTED,PENDING_APPROVAL,APPROVED,DENIED,CHECKED_IN,CHECKED_OUT,NO_SHOW), expected_at?, checked_in_at?, checked_out_at?, badge_no? | M035 and M065 |
| `gate_passes` A | pass_no unique, subject_person_id → persons, kind enum(STUDENT_EARLY_EXIT,HOSTEL_OUTING,HOSTEL_LEAVE,STAFF_EXIT,MATERIAL), reason, escort_person_id? → persons, escort_name?, valid_from, valid_until, status enum(REQUESTED,APPROVED,REJECTED,ACTIVE,USED_OUT,RETURNED,OVERDUE,CANCELLED,EXPIRED), approved_by? → users, out_at?, in_at? | |
| `work_orders` A | wo_no unique, context enum(SCHOOL,HOSTEL,TRANSPORT), room_id? → rooms, asset_id? → assets, vehicle_id? → vehicles, category, description, priority enum(LOW,NORMAL,HIGH,EMERGENCY), status enum(OPEN,ASSIGNED,IN_PROGRESS,WAITING,DONE,VERIFIED,CANCELLED), assigned_to? → employees, due_at? | M037 and M067 |
| `work_order_events` A | work_order_id → work_orders, note, from_status?, to_status?, file_id? → files | |
| `preventive_schedules` A | name, asset_id? → assets, room_id? → rooms, rrule text, checklist jsonb, next_due_on | |
| `room_inspections` A | room_id → rooms, inspected_on, checklist jsonb, result enum(PASS,ISSUES) | |
| `security_incidents` A | incident_no unique, occurred_at, location, severity enum(LOW,MEDIUM,HIGH,CRITICAL), description, status enum(OPEN,INVESTIGATING,RESOLVED,CLOSED), persons_involved uuid[] | |
| `patrol_logs` A | checkpoint, scanned_at, device_id → devices, note? | |
| `health_profiles` A | person_id → persons unique, data_encrypted bytea, emergency_summary_encrypted bytea? | RESTRICTED |
| `health_visits` A | person_id → persons, visited_at, complaint_encrypted bytea, treatment_encrypted bytea, medicine_given_encrypted? bytea, guardian_informed_at?, outcome enum(RETURNED_TO_CLASS,SENT_HOME,REFERRED,OBSERVATION) | RESTRICTED |
| `health_screenings` A | person_id → persons, academic_year_id → academic_years, data_encrypted bytea | |
| `qr_tokens` A | purpose enum(ID_CARD,ASSET,BOOK,GATE_PASS,CERTIFICATE,EVENT), target_type, target_id uuid, token_hash unique, expires_at?, revoked_at? | |

## Mess and canteen

| Table | Columns | Notes |
|---|---|---|
| `meal_venues` A | name unique, kind enum(CANTEEN,HOSTEL_MESS), archived_at? | |
| `menu_items` A | venue_id → meal_venues, name, price ₹, is_veg bool, allergens text[], inventory_item_id? → inventory_items, archived_at? | |
| `menus` A | venue_id → meal_venues, date, meal enum(BREAKFAST,LUNCH,SNACKS,DINNER), items jsonb, published bool | unique(venue, date, meal) |
| `meal_plans` A | name, venue_id → meal_venues, fee_head_id → fee_heads, meals text[] | |
| `meal_subscriptions` A | student_id → students, meal_plan_id → meal_plans, valid_from, valid_until?, diet_note? | |
| `meal_attendance` A | student_id → students, date, meal enum, source enum(MANUAL,QR,RFID,OFFLINE), client_uuid? uuid unique | unique(student, date, meal) |
| `canteen_sales` A | sale_no unique, venue_id → meal_venues, buyer_person_id? → persons, total ₹, method enum(CASH,UPI,WALLET), lines jsonb, reverses_id? → canteen_sales | |
| `canteen_wallet_movements` A | student_id → students, amount ₹ signed, reason enum(TOPUP,SALE,REFUND,ADJUSTMENT), source_id uuid | Balance = sum, never negative |

## Hostel

| Table | Columns | Notes |
|---|---|---|
| `hostels` A | building_id → buildings unique, name, gender enum(BOYS,GIRLS,MIXED_JUNIOR), curfew_time time, visiting_hours jsonb, archived_at? | Rooms are `rooms` of the building |
| `beds` A | room_id → rooms, code, status enum(AVAILABLE,OCCUPIED,RESERVED,OUT_OF_SERVICE) | unique(room, code) |
| `hostel_admissions` A | student_id → students, academic_year_id → academic_years, status enum(APPLIED,WAITLISTED,APPROVED,REJECTED,ACTIVE,CHECKED_OUT,CANCELLED), guardian_consent_id? → consents, checked_in_on?, checked_out_on? | |
| `bed_allocations` A | hostel_admission_id → hostel_admissions, bed_id → beds, during daterange, end_reason? | Exclusion constraints on bed and on admission |
| `warden_assignments` A | hostel_id → hostels, employee_id → employees, role enum(CHIEF,WARDEN,ASSISTANT), valid_from, valid_until? | |
| `hostel_roll_calls` A | hostel_id → hostels, date, slot enum(MORNING,EVENING,NIGHT), status enum(OPEN,SUBMITTED,LOCKED) | unique(hostel, date, slot) |
| `hostel_roll_call_records` A | roll_call_id → hostel_roll_calls, hostel_admission_id → hostel_admissions, status enum(PRESENT,ON_LEAVE,OUTING,SICK_BAY,MISSING), client_uuid? uuid unique | unique(roll_call, admission) |
| `hostel_visitor_allowlist` A | hostel_admission_id → hostel_admissions, person_name, relation, phone, photo_file_id? → files, guardian_approved bool | |

## Transport and library

| Table | Columns | Notes |
|---|---|---|
| `vehicles` A | registration_no unique, capacity int, make, gps_device_ref?, status enum(ACTIVE,IN_REPAIR,RETIRED) | Fitness, insurance, permit are `school` documents linked via `vehicle_documents` |
| `vehicle_documents` A | vehicle_id → vehicles, document_type_id → document_types, file_id → files, expires_on | |
| `routes` A | code unique, name, archived_at? | |
| `route_stops` A | route_id → routes, sequence int, name, lat numeric, lng numeric, fare_fee_head_id? → fee_heads, fare ₹ | unique(route, sequence) |
| `trip_templates` A | route_id → routes, direction enum(PICKUP,DROP), vehicle_id → vehicles, driver_id → employees, attendant_id? → employees, weekdays int[], starts_at time | |
| `transport_allocations` A | student_id → students, pickup_stop_id? → route_stops, drop_stop_id? → route_stops, pickup_trip_id? → trip_templates, drop_trip_id? → trip_templates, during daterange | No overlap per student |
| `trips` A | trip_template_id → trip_templates, date, vehicle_id → vehicles, driver_id → employees, attendant_id? → employees, status enum(SCHEDULED,LIVE,COMPLETED,CANCELLED), started_at?, ended_at? | unique(template, date) |
| `trip_boarding_events` A | trip_id → trips, student_id → students, kind enum(BOARDED,ALIGHTED,NO_SHOW), occurred_at, client_uuid uuid unique | |
| `vehicle_positions` | vehicle_id → vehicles, trip_id? → trips, recorded_at, lat, lng, speed_kmph, source enum(DEVICE,DRIVER_APP) | Partitioned by day, kept 90 days |
| `book_titles` A | isbn?, title, authors text[], publisher?, category, language, archived_at? | |
| `book_copies` A | title_id → book_titles, accession_no unique, status enum(AVAILABLE,ON_LOAN,RESERVED,LOST,DAMAGED,WITHDRAWN), shelf? | |
| `library_policies` A | member_kind enum(STUDENT,EMPLOYEE), max_loans int, loan_days int, max_renewals int, fine_per_day ₹, fine_cap ₹ | |
| `loans` A | copy_id → book_copies, borrower_person_id → persons, issued_at, due_on, returned_at?, renewals int, fine_invoice_id? → invoices | One open loan per copy |
| `book_reservations` A | title_id → book_titles, person_id → persons, status enum(WAITING,READY,FULFILLED,CANCELLED,EXPIRED), ready_until? | |

## Communication, calendar, website

| Table | Columns | Notes |
|---|---|---|
| `notification_templates` A | key, channel enum(IN_APP,PUSH,EMAIL,SMS,WHATSAPP), locale, subject?, body, provider_template_id?, version int, active bool | unique(key, channel, locale, version). `provider_template_id` holds DLT or WhatsApp template ids |
| `notifications` | event_key text, recipient_user_id? → users, recipient_person_id → persons, data jsonb, dedupe_key text unique, read_at? | One per recipient per event |
| `notification_deliveries` | notification_id → notifications, channel enum, status enum(QUEUED,SENT,DELIVERED,FAILED,SUPPRESSED), provider_message_id?, error?, cost_paise?, attempts int | |
| `notification_preferences` | person_id → persons, category text, channel enum, enabled bool | PK(person, category, channel) |
| `contact_suppressions` | channel enum, destination_hash text, reason enum(BOUNCE,COMPLAINT,OPT_OUT,INVALID) | PK(channel, destination_hash) |
| `announcements` A | title, body, audience jsonb, school_document_id? → school_documents, status enum(DRAFT,SCHEDULED,PUBLISHED,RETRACTED), publish_at?, requires_ack bool, urgent bool | M048 |
| `announcement_acks` | announcement_id → announcements, person_id → persons, acked_at | PK(announcement, person) |
| `conversations` A | student_id → students, subject, kind enum(PARENT_TEACHER,PARENT_WARDEN), status enum(OPEN,CLOSED) | M049 |
| `conversation_participants` | conversation_id → conversations, user_id → users, last_read_at? | PK(conversation, user) |
| `messages` | conversation_id → conversations, sender_id → users, body, file_id? → files, sent_at, hidden_at?, hidden_reason? | |
| `ptm_events` A | name, date, academic_year_id → academic_years | Parent-teacher meetings |
| `ptm_slots` A | ptm_event_id → ptm_events, employee_id → employees, during tstzrange, student_id? → students, booked_by? → users | |
| `ticket_categories` A | name, context enum(GENERAL,HOSTEL,TRANSPORT,FEES,ACADEMIC,SAFETY), default_role_id → roles, sla_hours int, confidential bool, parent_id? → ticket_categories | |
| `tickets` A | ticket_no unique, category_id → ticket_categories, raised_by → users, student_id? → students, description, status enum(OPEN,IN_PROGRESS,WAITING_ON_REPORTER,RESOLVED,CLOSED,REOPENED), assignee_id? → users, escalation_level int, due_at | M050 and M066 |
| `ticket_events` A | ticket_id → tickets, kind enum(COMMENT,STATUS,ASSIGNMENT,ESCALATION), body?, internal bool, file_id? → files | |
| `reminder_rules` A | key unique, trigger enum(DATE_OFFSET,RECURRING,STATE_AGE), config jsonb, template_key, channels text[], enabled bool | M087 |
| `reminder_dispatches` | rule_id → reminder_rules, target_type, target_id uuid, occurrence_key text, dispatched_at | unique(rule, target, occurrence_key) |
| `calendar_events` A | academic_year_id → academic_years, title, kind enum(EVENT,HOLIDAY,EXAM,MEETING,OTHER), starts_at, ends_at, all_day bool, audience jsonb, affects_attendance bool, publish_on_website bool, status enum(DRAFT,PUBLISHED,CANCELLED) | M071 and M072 (holiday = kind HOLIDAY) |
| `event_registrations` A | calendar_event_id → calendar_events, person_id → persons, status enum(REGISTERED,CANCELLED,ATTENDED) | |
| `site_pages` A | slug unique, title, blocks jsonb, seo jsonb, status enum(DRAFT,PUBLISHED,ARCHIVED) | M069 |
| `gallery_albums` A | title, calendar_event_id? → calendar_events, visibility enum(PUBLIC,PORTAL,STAFF), status enum(DRAFT,PUBLISHED) | |
| `gallery_items` A | album_id → gallery_albums, file_id → files, caption?, sequence int, consent_checked bool | |

## Administration, reporting, AI

| Table | Columns | Notes |
|---|---|---|
| `approval_chains` A | process_key unique, steps jsonb | Role and amount-limit per step |
| `approval_requests` A | process_key, entity_type, entity_id uuid, requested_by → users, current_step int, status enum(PENDING,APPROVED,REJECTED,CANCELLED) | |
| `approval_decisions` | approval_request_id → approval_requests, step int, decided_by → users, decision enum(APPROVE,REJECT), comment? | |
| `committees` A | name, kind, members jsonb, valid_from, valid_until? | M088 |
| `admin_tasks` A | title, assignee_id → users, due_on?, status enum(OPEN,DONE,CANCELLED), related_type?, related_id? uuid | |
| `report_definitions` A | key unique, name, context, params_schema jsonb, required_permission, formats text[] | M099 |
| `report_runs` A | definition_id → report_definitions, params jsonb, status enum(QUEUED,RUNNING,DONE,FAILED), file_id? → files, expires_at | |
| `report_schedules` A | definition_id → report_definitions, params jsonb, rrule text, recipients uuid[], format, enabled bool | M086 |
| `dashboard_preferences` | user_id → users unique, layout jsonb | |
| `metric_snapshots` | metric_key text, subject_type, subject_id uuid, period_key text, value jsonb, computed_at | unique(metric, subject, period). M020, M080, M081 |
| `ai_runs` A | feature_key, model, prompt_version, input_hash, output jsonb, tokens_in int, tokens_out int, cost_paise int, status enum(OK,FAILED,BLOCKED) | M078 |
| `ai_insights` A | ai_run_id → ai_runs, subject_type, subject_id uuid, kind, summary, evidence jsonb, review_status enum(PENDING,ACCEPTED,DISMISSED), reviewed_by? → users | Nothing is shown to parents or students before ACCEPTED |

## Device-local schema (mobile SQLite)

Not part of PostgreSQL; documented in [15](15-mobile-application-architecture.md): `outbox_ops`, `cached_rosters`, `cached_timetable`, `cached_trip_manifest`, `cached_gate_passes`, `sync_state`.
