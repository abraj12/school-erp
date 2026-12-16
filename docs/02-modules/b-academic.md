# Module specifications B: Academic (M011–M020)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`.

## M011 Examination Management

**Purpose.** Plan and run examinations: definition, schedule, seating, invigilation and marks collection.

**Complete features**
- Exams per term with kind and weight towards the term or annual result.
- Exam papers per class-subject with date, time, maximum and pass marks.
- Clash detection across a class's papers and across invigilator duties.
- Seating plans by room capacity with mixed-class option; printable admit cards with QR.
- Invigilator assignment feeding the duty roster.
- Marks entry windows with deadlines and completion tracking per teacher.
- Absent, exempt and malpractice marking.

**Workflow.** `DRAFT → SCHEDULED → IN_PROGRESS → MARKS_ENTRY → MODERATION → APPROVED → PUBLISHED`; `PUBLISHED → REVOKED` for corrections. Full steps: [WF-06](../32-mandatory-workflows.md#wf-06-examination-creation-to-final-report-card).

**User roles.** Exam Coordinator, VP: manage. Principal: approve. Teacher: enter marks for assigned papers. Students/parents: schedule and admit card.

**Pages and screens.** Exams list; exam builder; date sheet; seating planner; invigilation; marks entry grid; completion tracker; moderation view.

**Database entities.** `exams`, `exam_papers`, `exam_seating`, `marks`, `terms`, `class_subjects`, `duty_rosters`.

**API requirements**
- `CRUD /exams`, `CRUD /exams/{id}/papers`, `POST /exams/{id}/transitions`
- `POST /exam-papers/{id}/seating`, `GET /exams/{id}/admit-cards`
- `GET|PUT /exam-papers/{id}/marks`, `GET /exams/{id}/completion`

**Business rules**
- Marks cannot exceed the paper's maximum; blank is not zero.
- Marks can be edited by the teacher only in `MARKS_ENTRY`; in `MODERATION` only by the coordinator with a note.
- An exam cannot move to `APPROVED` while any enrolled candidate has no marks row (marks, absent or exempt).
- Weights of exams contributing to one result must total 100%.

**Related module dependencies.** M004, M006, M012, M013, M058, M072, M084, M089, M093.

**Notifications.** Guardian/student: date sheet published, admit card ready. Teacher: marks window opened, deadline approaching. Coordinator: all papers complete.

**Testing scenarios**
1. Two papers for Class X scheduled at overlapping times are flagged before saving.
2. Entering 82 in an 80-mark paper is rejected on client and server.
3. A teacher not assigned to the section cannot open its marks grid.

**Acceptance criteria**
- [ ] The completion tracker shows exactly which teacher owes which marks.
- [ ] No marks are visible to students or parents before `PUBLISHED`.

## M012 Result & Report Card Management

**Purpose.** Turn approved marks into graded results and versioned, publishable report cards.

**Complete features**
- Result computation: weighted aggregation, grade bands, grade points, pass/fail rules, optional rank.
- Co-scholastic grades and class-teacher remarks.
- Attendance summary for the term, pulled from M007.
- Report-card templates (HTML) rendered to PDF; bulk generation per section.
- Versioned publication and revocation with reason.
- Tabulation sheet and topper lists for staff.
- QR verification code on each card.

**Workflow.** Marks approved → compute draft results → class teacher adds remarks → Principal approves (snapshot frozen) → publish → PDFs generated → guardians notified. Correction: revoke → fix → new version. See [WF-06](../32-mandatory-workflows.md#wf-06-examination-creation-to-final-report-card).

**User roles.** Exam Coordinator: compute. Class teacher: remarks. Principal: approve and publish. Student: own. Parent: linked.

**Pages and screens.** Result workbench; remarks entry; report-card preview; publish console; student results; version history.

**Database entities.** `report_cards`, `marks`, `grading_schemes`, `grade_bands`, `enrollments`, `files`, `qr_tokens`.

**API requirements**
- `POST /results/compute`, `PUT /report-cards/{id}/remarks`, `POST /report-cards/{id}/approve`
- `POST /report-cards/publish` (bulk), `POST /report-cards/{id}/revoke`
- `GET /students/{id}/report-cards`, `GET /report-cards/{id}/pdf`

**Business rules**
- An approved report card renders from its `snapshot`; later changes to grade bands do not alter it.
- A correction creates `version + 1`; earlier versions stay readable to staff.
- Rank display is a school setting, off by default.
- Withholding a published result for unpaid fees is **not** supported by default (see OD-12 in [29](../29-technical-risks-and-decisions.md)).

**Related module dependencies.** M007, M011, M020, M047, M076, M084, M093.

**Notifications.** Guardian/student: result published, result revised. Class teacher: cards awaiting remarks. Principal: cards awaiting approval.

**Testing scenarios**
1. Golden tests: fixed marks and scheme produce byte-identical computed snapshots.
2. Student absent in one paper shows "AB" and follows the configured aggregate rule.
3. PDF generation failure for one student does not block the rest of the section and is retryable.

**Acceptance criteria**
- [ ] 2,500 report cards generate within 30 minutes in the worker.
- [ ] Every published PDF can be verified through its QR code.

## M013 Timetable Management

**Purpose.** Build conflict-free weekly timetables and handle daily teacher substitution.

**Complete features**
- Bell schedules (period templates), including different schedules for junior and senior classes.
- Drag-and-drop timetable editor with live conflict detection for teacher, room and section.
- Assisted auto-fill that proposes slots from periods-per-week requirements; a human reviews and publishes.
- Effective-dated versions.
- Substitution board: absent teachers from leave and staff attendance, ranked suggestions (free period, same subject, lowest load), assign and notify.
- Views by section, teacher, room; print and calendar feed.

**Workflow.** Draft → validate → publish with effective date → daily substitutions overlay it. Full steps: [WF-07](../32-mandatory-workflows.md#wf-07-timetable-creation-and-teacher-substitution).

**User roles.** VP: manage. Principal: approve publication. Teacher: own timetable, accept/decline substitution. Students/parents: section timetable.

**Pages and screens.** Period templates; timetable editor; conflicts panel; substitution board; my timetable.

**Database entities.** `period_templates`, `periods`, `timetables`, `timetable_slots`, `substitutions`, `teaching_assignments`.

**API requirements**
- `CRUD /period-templates`, `CRUD /timetables`, `POST /timetables/{id}/validate`, `POST /timetables/{id}/publish`, `POST /timetables/{id}/autofill`
- `GET /substitutions?date=`, `GET /substitutions/{id}/suggestions`, `POST /substitutions/{id}/assign`, `POST /substitutions/{id}/respond`

**Business rules**
- No teacher or room is booked twice in the same weekday and period across published timetables.
- Publishing supersedes the previous version from the effective date; past versions are kept.
- A substitution grants `assigned` scope for that section on that date only.
- Teachers on approved leave are never suggested as substitutes.

**Related module dependencies.** M005, M006, M008, M052, M053, M058, M072, M089.

**Notifications.** Teacher: timetable published, substitution assigned. VP: substitution declined, uncovered period at start of day. Students: period change today.

**Testing scenarios**
1. Publishing two sections that use the same teacher in period 3 on Monday fails with both slots named.
2. A leave approved at 07:30 creates open substitutions for that day's remaining periods.
3. Cancelling the leave cancels unassigned substitutions and notifies assigned substitutes.

**Acceptance criteria**
- [ ] A published timetable has zero hard conflicts.
- [ ] Office can cover an absent teacher's full day in under two minutes from the board.

## M014 Homework & Assignment Management

**Purpose.** Let teachers set work, students submit it, and teachers evaluate it with a visible trail.

**Complete features**
- Homework with instructions, attachments, due date, optional marks, late policy.
- Student submission of text and files; multiple attempts when returned.
- Evaluation with marks and feedback; return for rework.
- Completion matrix per section; missing-work list.
- "No online submission" mode for notebook work, where the teacher ticks completion.

**Workflow.** `DRAFT → PUBLISHED → CLOSED`; submission `SUBMITTED → EVALUATED` or `RETURNED → SUBMITTED`. Full steps: [WF-08](../32-mandatory-workflows.md#wf-08-homework-creation-to-submission-and-evaluation).

**User roles.** Teacher: assigned sections. Student: own submissions. Parent: view for linked children. VP/Principal: read.

**Pages and screens.** Homework list; composer; submission inbox; evaluation view; student to-do; parent view.

**Database entities.** `homework`, `homework_attachments`, `homework_submissions`, `submission_files`, `files`.

**API requirements**
- `CRUD /homework`, `POST /homework/{id}/publish`
- `POST /homework/{id}/submissions`, `POST /submissions/{id}/evaluate`, `POST /submissions/{id}/return`
- `GET /sections/{id}/homework-matrix`

**Business rules**
- Submissions after `due_at` are accepted only if `allow_late` and are flagged late, using server time.
- Uploaded files are downloadable only after a clean malware scan.
- Editing the due date of published homework notifies the section.

**Related module dependencies.** M005, M006, M008, M041, M047, M098.

**Notifications.** Student/parent: new homework, due tomorrow, evaluated, returned. Teacher: submissions closed summary.

**Testing scenarios**
1. Submission at 23:59:59 IST for a midnight deadline is on time; 00:00:01 is late.
2. A student cannot read a classmate's submission.
3. Infected attachment is quarantined and the student is asked to re-upload.

**Acceptance criteria**
- [ ] A parent can see all pending homework for each child on one screen.
- [ ] Evaluation feedback is visible to the student immediately after saving.

## M015 Learning Management System

**Purpose.** Organise self-paced course content per class and subject and track student progress through it.

**Complete features**
- Courses with units and lessons; rich text, embedded files, links and video links.
- Scheduled lesson release.
- Links from lessons to study materials, homework and digital assessments.
- Per-student completion tracking and per-section progress view.
- Course cloning into a new academic year.

**Workflow.** Teacher drafts course → HOD optionally reviews → publish → lessons release on schedule → students mark lessons complete → teacher monitors progress.

**User roles.** Teacher: author for assigned subjects. HOD: review. Student: learn. Parent: view progress.

**Pages and screens.** Course list; course builder; lesson editor; student course player; progress dashboard.

**Database entities.** `courses`, `course_units`, `lessons`, `lesson_progress`, `study_materials`.

**API requirements**
- `CRUD /courses`, `CRUD /courses/{id}/units`, `CRUD /units/{id}/lessons`
- `POST /lessons/{id}/complete`, `GET /courses/{id}/progress`, `POST /courses/{id}/clone`

**Business rules**
- Students see only published courses for their enrolled class and selected subjects.
- Lessons with `release_at` in the future are absent from student API responses, not merely hidden in the UI.
- Lesson HTML is sanitised server-side.

**Related module dependencies.** M006, M014, M017, M019, M098.

**Notifications.** Student: new lesson released (daily digest).

**Testing scenarios**
1. A script tag pasted into a lesson body is stripped.
2. Unreleased lesson requested by id as a student returns 404.

**Acceptance criteria**
- [ ] A teacher can clone last year's course and publish it to this year without re-uploading files.

## M016 Online Classes

**Purpose.** Schedule live online classes on the school's chosen meeting provider and record participation. The ERP does not stream video itself.

**Complete features**
- Schedule single or recurring sessions per section and subject.
- Provider link entry, or automatic link creation when a provider integration is configured.
- Join from portal or app; join log.
- Recording link attachment after the session.
- Cancellation and rescheduling with notices.

**Workflow.** `SCHEDULED → LIVE → ENDED` or `CANCELLED`. Join button activates 10 minutes before start.

**User roles.** Teacher: manage own sessions. Student: join. Parent: see schedule. VP: read all.

**Pages and screens.** Session scheduler; upcoming classes; join screen; participation report; recordings.

**Database entities.** `online_sessions`, `online_session_joins`, `integrations`.

**API requirements**
- `CRUD /online-sessions`, `POST /online-sessions/{id}/cancel`
- `POST /online-sessions/{id}/join` (logs and returns the provider URL), `GET /online-sessions/{id}/participants`

**Business rules**
- The provider URL is returned only to enrolled students of the section and authorised staff, and only inside the join window.
- A join log is evidence of opening the link; it does not mark attendance automatically.

**Related module dependencies.** M005, M007, M013, M047, M096.

**Notifications.** Student/parent: scheduled, starting in 15 minutes, cancelled, recording available.

**Testing scenarios**
1. A student of another section cannot obtain the join URL.
2. Rescheduling replaces the pending 15-minute reminder.

**Acceptance criteria**
- [ ] No meeting link appears in any push notification or SMS body.

## M017 Study Material Management

**Purpose.** Publish notes, worksheets, reference links and videos to the right classes.

**Complete features**
- Materials as file, link or video link, tagged by class, subject, optional section and chapter.
- Publish now or later; unpublish.
- Search and filter for students; offline download in the mobile app for files.
- Reuse across years without duplicating the stored file.

**Workflow.** Teacher uploads → file is scanned → teacher publishes to class or section → students see it in their subject view.

**User roles.** Teacher: assigned subjects. Student: read. Parent: read for linked children.

**Pages and screens.** Materials library; upload dialog; student subject materials.

**Database entities.** `study_materials`, `files`, `lessons`.

**API requirements**
- `CRUD /study-materials`, `POST /study-materials/{id}/publish`, `GET /me/study-materials`

**Business rules**
- File size and type limits come from system settings.
- Deleting a material does not delete a file still referenced by another row.

**Related module dependencies.** M006, M015, M043, M098.

**Notifications.** Student: new material (daily digest).

**Testing scenarios**
1. A material for VII-A only is invisible to VII-B.
2. An executable renamed to `.pdf` is rejected by content sniffing.

**Acceptance criteria**
- [ ] Every downloadable material has `scan_status = CLEAN`.

## M018 Question Bank

**Purpose.** Maintain a reviewed, reusable pool of questions for assessments and paper setting.

**Complete features**
- Question types: single and multiple choice, true/false, numeric, short, long.
- Tags: class, subject, chapter, difficulty, marks.
- Draft and approval states; versioning; retirement.
- Bulk import from a spreadsheet template.
- Paper builder: select by blueprint (chapter × difficulty × marks) and export a printable paper with a separate answer key.

**Workflow.** Teacher drafts → HOD approves → available to assessments → edits create a new version → retired when obsolete.

**User roles.** Teacher: author, use approved questions. HOD: approve. Students and parents: no access.

**Pages and screens.** Question browser; question editor; review queue; import wizard; paper builder.

**Database entities.** `questions`, `assessment_questions`, `subjects`, `classes`.

**API requirements**
- `CRUD /questions`, `POST /questions/{id}/approve`, `POST /questions/{id}/retire`
- `POST /questions/imports`, `POST /question-papers/render`

**Business rules**
- Only `APPROVED` questions can be added to a published assessment.
- `answer_key` is never included in any response to a student session before results are released.

**Related module dependencies.** M006, M009, M019, M098.

**Notifications.** HOD: questions awaiting review. Teacher: question approved or sent back.

**Testing scenarios**
1. Student-token call to the question endpoint returns 403.
2. Editing a question used in a past assessment leaves that assessment's snapshot unchanged.

**Acceptance criteria**
- [ ] A 40-mark paper can be assembled from a blueprint and exported with its key.

## M019 Digital Assessment

**Purpose.** Deliver timed online quizzes and tests with automatic grading of objective questions and manual grading of the rest.

**Complete features**
- Assessment builder from the question bank, with shuffle, duration, window and attempt limit.
- Server-timed attempts with autosave of each answer and resume after disconnection.
- Auto-submit at the deadline.
- Automatic grading for objective types; grading queue for subjective types.
- Result release: immediately, after close, or manually.
- Item analysis: per-question success rate.

**Workflow.** `DRAFT → PUBLISHED → CLOSED → RESULTS_RELEASED`; attempt `IN_PROGRESS → SUBMITTED | AUTO_SUBMITTED → GRADED`.

**User roles.** Teacher: build, grade. Student: attempt. Parent: released scores. VP/HOD: read.

**Pages and screens.** Assessment builder; student attempt screen; grading queue; results; item analysis.

**Database entities.** `assessments`, `assessment_questions`, `assessment_attempts`, `assessment_answers`, `questions`.

**API requirements**
- `CRUD /assessments`, `POST /assessments/{id}/publish`
- `POST /assessments/{id}/attempts`, `PUT /attempts/{id}/answers/{questionId}`, `POST /attempts/{id}/submit`
- `POST /attempts/{id}/grades`, `POST /assessments/{id}/release`, `GET /assessments/{id}/analysis`

**Business rules**
- `deadline_at = min(started_at + duration, closes_at)` and is enforced by the server.
- Answers received after `deadline_at` plus a 15-second network grace are rejected.
- Marks from a digital assessment enter a report card only when a teacher explicitly maps it to an internal exam paper.

**Related module dependencies.** M011, M012, M015, M018, M020.

**Notifications.** Student: assessment published, closing soon, result released. Teacher: grading pending.

**Testing scenarios**
1. Browser closed mid-attempt and reopened restores saved answers and the same deadline.
2. Client clock set back one hour does not extend the attempt.
3. 300 students start the same assessment within one minute (k6).

**Acceptance criteria**
- [ ] No acknowledged answer is lost on disconnection.

## M020 Student Performance Analytics

**Purpose.** Provide deterministic, explainable academic and engagement metrics per student, section, class and subject.

**Complete features**
- Trend of marks across exams and years; subject strengths and weaknesses.
- Section and class distributions; pass rates; subject-wise comparison.
- Attendance-versus-marks view; homework completion rate.
- Early-attention list from configurable rules (e.g. attendance < 75% and two failing subjects).
- Precomputed snapshots refreshed nightly and on result publication.

**Workflow.** Results or attendance change → nightly job recomputes affected `metric_snapshots` → dashboards read snapshots → teacher opens a flagged student and records an intervention note as an admin task.

**User roles.** Teacher: assigned/class. VP, Principal: all. Student: own trends. Parent: linked trends, without peer comparison.

**Pages and screens.** Student progress; section analytics; class comparison; early-attention list.

**Database entities.** `metric_snapshots`, `marks`, `report_cards`, `attendance_records`, `homework_submissions`, `admin_tasks`.

**API requirements**
- `GET /analytics/students/{id}`, `GET /analytics/sections/{id}`, `GET /analytics/classes/{id}`, `GET /analytics/attention-list`

**Business rules**
- Only published results feed student- and parent-facing analytics.
- Every flag displays the rule and the values that triggered it.

**Related module dependencies.** M007, M012, M014, M019, M079, M099.

**Notifications.** Class teacher: weekly digest of newly flagged students.

**Testing scenarios**
1. Revoking a report card removes its marks from parent-facing trends.
2. A student with no exams yet shows an empty state, not zero.

**Acceptance criteria**
- [ ] Analytics pages load in < 1 s from snapshots at design load.
