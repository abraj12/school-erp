# Module specifications H: Website and events (M069–M077)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`.

## M069 School Website

**Purpose.** Serve the school's public website, editable by authorised staff, from the same Next.js application.

**Complete features**
- Pages built from a fixed set of content blocks (hero, text, image, gallery, staff list, downloads, contact).
- Draft, preview, publish, archive; SEO fields, sitemap, structured data.
- Dynamic sections fed by published announcements, events, achievements, gallery and job openings.
- Mandatory public disclosures area for board requirements.
- Enquiry form, admission application entry, certificate verification page.

**Workflow.** Editor drafts → previews → publisher publishes → cache tags revalidate → page is live within a minute.

**User roles.** Admin, VP: edit and publish. Principal: approve. Teachers: propose content. Public: read.

**Pages and screens.** Public site; CMS page list; block editor; preview; menu settings.

**Database entities.** `site_pages`, `files`, `school_profile`; reads published rows from other contexts.

**API requirements**
- `CRUD /site/pages`, `POST /site/pages/{id}/publish`, `GET /public/site/pages/{slug}`, `GET /public/site/feed`

**Business rules**
- Public endpoints read only rows explicitly published for the public; portal-only content can never appear.
- Only files classified `PUBLIC` are served from the CDN.
- Block content is sanitised; no arbitrary script injection from the CMS.

**Related module dependencies.** M002, M048, M054, M070, M071, M073, M074, M076, M098.

**Notifications.** Publisher: content awaiting review.

**Testing scenarios**
1. A draft page URL returns 404 to an anonymous visitor.
2. Unpublishing an achievement removes it from the website within one minute.

**Acceptance criteria**
- [ ] Core public pages score ≥ 90 on Lighthouse performance and accessibility on mobile.

## M070 Online Enquiry Management

**Purpose.** Capture admission enquiries from all sources and follow each to an outcome.

**Complete features**
- Public enquiry form with bot protection; front-desk entry for walk-in and phone.
- Assignment to officers; follow-up tasks with due dates; notes.
- Duplicate detection by phone.
- Conversion to an application with data carried over; lost reasons.
- Source and conversion reporting.

**Workflow.** `NEW → CONTACTED → VISIT_SCHEDULED → APPLIED` or `CLOSED_LOST`. See [WF-01](../32-mandatory-workflows.md#wf-01-admission-enquiry-to-student-registration).

**User roles.** Admission Officer: manage. Receptionist: create, read. Principal, VP: reports.

**Pages and screens.** Public form; enquiry inbox; enquiry detail; follow-ups due; funnel report.

**Database entities.** `enquiries`, `enquiry_followups`, `applications`.

**API requirements**
- `POST /public/enquiries`, `GET|POST /enquiries`, `PATCH /enquiries/{id}`, `POST /enquiries/{id}/followups`, `POST /enquiries/{id}/convert`

**Business rules**
- A second enquiry with the same phone, child name and year is attached to the existing open enquiry.
- Closed-lost enquiries are deleted or anonymised after the retention period.

**Related module dependencies.** M002, M035, M069, M087.

**Notifications.** Parent: enquiry received. Officer: new assignment, follow-up due.

**Testing scenarios**
1. 50 form posts in a minute from one IP are rate-limited.
2. Converting an enquiry pre-fills the application's contact and class fields.

**Acceptance criteria**
- [ ] No open enquiry is without an owner for more than one working day without appearing on the unassigned list.

## M071 Events & Calendar Management

**Purpose.** Maintain the school calendar and run events with audiences and optional registration.

**Complete features**
- Calendar events with audience targeting and public/portal visibility.
- Month, week and agenda views; personal calendar merges exams, PTMs and timetable.
- Event registration with attendance marking.
- Revocable iCal subscription link per user.

**Workflow.** `DRAFT → PUBLISHED → CANCELLED`. Publishing notifies the audience; changes to time or place notify again.

**User roles.** Admin, Principal, VP: manage. Teachers: propose. All users: view in scope, register.

**Pages and screens.** Calendar; event editor; event detail; registrations.

**Database entities.** `calendar_events`, `event_registrations`, `gallery_albums`.

**API requirements**
- `CRUD /calendar-events`, `POST /calendar-events/{id}/publish`, `GET|POST /calendar-events/{id}/registrations`, `GET /me/calendar`, `GET /public/calendar`

**Business rules**
- Staff-only events never appear in parent calendars or iCal feeds.
- Cancelling an event notifies everyone registered.

**Related module dependencies.** M011, M048, M049, M069, M072, M073, M087.

**Notifications.** Audience: published, changed, cancelled, reminder.

**Testing scenarios**
1. An event for Classes IX–X is absent from a Class V parent's calendar.
2. A revoked iCal token returns 404.

**Acceptance criteria**
- [ ] One calendar shows exams, holidays, events and PTMs without any being entered twice.

## M072 Holiday Management

**Purpose.** Define holidays and working-day exceptions that the rest of the system respects.

**Complete features**
- Holidays as calendar events of kind `HOLIDAY`, school-wide or for specific stages.
- Weekly-off pattern from session configuration; compensatory working days.
- Emergency holiday declaration with broadcast.
- A shared "is this a working day for X" service.

**Workflow.** Admin publishes the holiday list for the year → attendance, payroll, transport trip generation and fine calculation consult the working-day service. Emergency closure cancels that day's trips and suppresses absence alerts.

**User roles.** Admin, Principal, VP: manage. Everyone else: read.

**Pages and screens.** Holiday list; working-day exceptions; emergency closure dialog.

**Database entities.** `calendar_events`, `session_configs`.

**API requirements**
- `GET|POST /holidays`, `DELETE /holidays/{id}`, `GET /working-days?from=&to=&class=`, `POST /holidays/emergency-closure`

**Business rules**
- There is one working-day calculation in the codebase; modules must not reimplement it.
- Declaring a holiday on a date with submitted attendance requires explicit confirmation and voids those registers with audit.

**Related module dependencies.** M007, M013, M031, M033, M038, M052, M053, M071, M093.

**Notifications.** Affected audience: holiday declared or cancelled, emergency closure (urgent).

**Testing scenarios**
1. Trip generation skips a published holiday.
2. A compensatory Sunday accepts attendance marking.

**Acceptance criteria**
- [ ] Attendance percentages change correctly when a holiday is added retroactively.

## M073 Gallery Management

**Purpose.** Publish photo albums of school life to the right audience, respecting consent.

**Complete features**
- Albums linked to events; public, portal or staff visibility.
- Bulk upload with resizing and EXIF location stripping.
- Consent check step before publishing photos of students.
- Takedown requests.

**Workflow.** Upload → scan and process → editor confirms consent → `PUBLISHED`. A takedown request unpublishes the item pending review.

**User roles.** Admin, VP: publish. Teachers: upload drafts. Parents, students: view, request takedown. Public: public albums.

**Pages and screens.** Albums; album editor; public gallery; portal gallery; takedown queue.

**Database entities.** `gallery_albums`, `gallery_items`, `files`, `consents`.

**API requirements**
- `CRUD /gallery/albums`, `POST /gallery/albums/{id}/items`, `POST /gallery/albums/{id}/publish`, `POST /gallery/items/{id}/takedown`, `GET /public/gallery`

**Business rules**
- A public album cannot be published while any item has `consent_checked = false`.
- GPS metadata is removed from every published image.

**Related module dependencies.** M003, M069, M071, M098.

**Notifications.** Publisher: takedown requested. Audience: new album (portal).

**Testing scenarios**
1. A published JPEG contains no GPS EXIF tags.
2. Publishing a public album with one unchecked photo is blocked.

**Acceptance criteria**
- [ ] A takedown request removes the image from public view within one minute.

## M074 Achievement & Awards Management

**Purpose.** Record achievements of students and staff and optionally showcase them.

**Complete features**
- Achievement records with category, level, date and evidence.
- Submission by teachers, approval by VP/Principal.
- Display on student profile, report cards (optional) and website (optional, consent-gated).
- Honour rolls and yearly reports.

**Workflow.** `SUBMITTED → APPROVED` or `REJECTED`; approved items may be flagged for the website after consent check.

**User roles.** Teacher: submit for assigned students. VP: manage. Principal: approve. Student/Parent: view own.

**Pages and screens.** Achievements list; submission form; approval queue; honour roll.

**Database entities.** `achievements`, `students`, `employees`, `files`, `consents`.

**API requirements**
- `GET|POST /achievements`, `POST /achievements/{id}/decision`, `GET /students/{id}/achievements`, `GET /public/achievements`

**Business rules**
- Exactly one of `student_id` or `employee_id` is set.
- Website display requires `APPROVED`, `publish_on_website` and a valid publication consent.

**Related module dependencies.** M001, M012, M051, M069, M076.

**Notifications.** Parent/student: achievement recorded. Approver: pending.

**Testing scenarios**
1. Withdrawing publication consent removes the achievement from the public feed.
2. A teacher cannot submit for a student outside their scope.

**Acceptance criteria**
- [ ] A student's achievements across all years appear on one timeline.

## M075 Alumni Management

**Purpose.** Keep a consent-based record of former students for verification and school engagement.

**Complete features**
- Alumni records created from graduated or departed students, linked to the same person.
- Self-service profile update via OTP link; directory opt-in.
- Segmented announcements to opted-in alumni.
- Historical record lookup for certificate requests.

**Workflow.** Promotion outcome `GRADUATE` → alumni candidate → record created → invitation to update details and choose directory opt-in.

**User roles.** Admin: manage. Admission Officer, Receptionist: read for verification. Alumni: own record via OTP.

**Pages and screens.** Alumni list; alumni profile; public self-update page; engagement segments.

**Database entities.** `alumni`, `persons`, `students`, `consents`, `otp_challenges`.

**API requirements**
- `GET /alumni`, `PATCH /alumni/{id}`, `POST /public/alumni/otp`, `PATCH /public/alumni/me`

**Business rules**
- Directory visibility and marketing contact are off until the person opts in.
- No new person row is created for an alumnus who was a student.

**Related module dependencies.** M001, M004, M046, M048, M076.

**Notifications.** Alumni: invitation, opted-in announcements.

**Testing scenarios**
1. Graduating 180 students creates 180 alumni candidates and zero new persons.
2. Non-opted alumni are excluded from a directory export.

**Acceptance criteria**
- [ ] The office can retrieve a 10-year-old student's enrolment history from the alumni record.

## M076 Certificate Management

**Purpose.** Issue verifiable school certificates from approved templates.

**Complete features**
- Kinds: transfer, bonafide, character, study, experience, participation, custom.
- Requests from portal or office; approval; PDF issue with serial number and QR verification code.
- Public verification page showing only validity, kind, holder initials and issue date.
- Revocation and duplicate-copy issue.
- Bulk participation certificates for events.

**Workflow.** `REQUESTED → APPROVED → ISSUED`, or `REJECTED`; `ISSUED → REVOKED`. A transfer certificate requires completed exit clearance.

**User roles.** Admin, VP: prepare and issue. Principal: approve. Admission Officer: prepare. HR: staff certificates. Parent/Student: request, download own.

**Pages and screens.** Templates; request queue; certificate register; my certificates; public verify page.

**Database entities.** `certificates`, `certificate_templates`, `number_sequences`, `qr_tokens`, `files`.

**API requirements**
- `CRUD /certificate-templates`, `GET|POST /certificates`, `POST /certificates/{id}/transitions`, `GET /public/certificates/verify/{code}`

**Business rules**
- An issued certificate renders from `data_snapshot` and never changes.
- Serial numbers come from `number_sequences` and are never reused, including after revocation.
- The verification endpoint is rate-limited and reveals no personal data beyond initials.

**Related module dependencies.** M001, M012, M021, M033, M051, M071, M084, M088, M098.

**Notifications.** Requester: approved, ready, rejected. Approver: pending.

**Testing scenarios**
1. Transfer certificate request for a student with open dues shows the clearance blocker.
2. A revoked certificate's QR verifies as revoked.

**Acceptance criteria**
- [ ] A third party can verify a printed certificate in under 10 seconds without an account.

## M077 Document & Circular Management

**Purpose.** Manage the school's own official documents as numbered, versioned, approved records. Delivery to people is M048.

**Complete features**
- Document categories: circulars, policies, forms, minutes.
- Numbering, versions with change notes, review and approval, archiving.
- Full-text search on title and number.
- Link a document to an announcement for distribution.

**Workflow.** `DRAFT → IN_REVIEW → APPROVED → ARCHIVED`. A revision creates a new version and goes through review again.

**User roles.** Admin, VP: manage. Principal: approve. Staff: read staff documents. Parents/students: read documents distributed to them.

**Pages and screens.** Document register; document detail with versions; review queue.

**Database entities.** `school_documents`, `school_document_versions`, `files`, `announcements`.

**API requirements**
- `CRUD /school-documents`, `POST /school-documents/{id}/versions`, `POST /school-documents/{id}/transitions`

**Business rules**
- Document numbers are unique and immutable.
- Only an `APPROVED` document can be attached to a published announcement.
- Older versions remain retrievable.

**Related module dependencies.** M048, M069, M088, M094, M098.

**Notifications.** Approver: review requested. Author: approved or sent back.

**Testing scenarios**
1. Attaching a draft circular to an announcement is rejected at publish.
2. Version 2 approval leaves version 1 downloadable by staff.

**Acceptance criteria**
- [ ] For any circular number, staff can see who approved which version and when.
