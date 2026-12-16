# Module specifications E: Communication (M041–M050)

[Back to the module index](../02-complete-module-functional-specification.md). API paths are relative to `/api/v1`. The shared delivery engine is specified in [18](../18-resend-email-and-notifications.md).

## M041 Parent & Student Portal

**Purpose.** One web portal where a guardian or student sees and does everything relevant to them. A presentation module: it owns screens, not data.

**Complete features**
- Child switcher for guardians with several children.
- Home: today's attendance, pending homework, dues, unread notices, upcoming events.
- Sections: attendance, timetable, homework, materials, courses, assessments, results, fees and payment, transport tracking, hostel, library, canteen wallet, certificates, complaints, messages.
- Self-service requests: leave, gate pass, certificate, profile change.
- Data rights: view consents, download own data, raise a correction request.

**Workflow.** Sign in (parent OTP, student password) → home aggregates from owning modules → actions call the owning module's API with `linked` or `own` scope.

**User roles.** Parent, Student.

**Pages and screens.** Portal home; child switcher; one page per section listed above; requests centre; account and privacy.

**Database entities.** None owned. Reads through other contexts.

**API requirements**
- `GET /me`, `GET /me/children`, `GET /me/home?student=`; all other calls use the owning modules' endpoints.

**Business rules**
- Every request carrying a student id is checked against `student_guardians` on the server.
- Modules the school has disabled do not appear.
- Students below the configured minimum class have no student login (OD-10).

**Related module dependencies.** M001, M003, M007, M012, M013, M014, M021, M022, M031, M032, M033, M049, M050, M076, M095.

**Notifications.** Displays in-app notifications; sends none itself.

**Testing scenarios**
1. Guardian of student A requests every portal endpoint with student B's id; all return 404.
2. Guardian with two children pays both children's dues in one checkout.

**Acceptance criteria**
- [ ] Home renders in < 2 s on a mid-range Android phone over 4G.
- [ ] All portal pages pass WCAG 2.2 AA automated checks.

## M042 Teacher Portal

**Purpose.** A focused workspace for a teacher's day. A presentation module.

**Complete features**
- Today: periods, substitutions, registers to mark, homework to evaluate, marks due, messages.
- Class view for assigned sections: students, attendance, performance, emergency summaries.
- Self-service: leave, payslips, duty roster, documents, expense claims, item requests.

**Workflow.** Teacher signs in → today list is assembled from timetable, assignments and pending items → each item opens the owning module's screen.

**User roles.** Teacher (including class teachers and HODs, whose extra items appear by scope).

**Pages and screens.** Today; my classes; section workspace; to-do; self-service.

**Database entities.** None owned; `dashboard_preferences` for layout.

**API requirements**
- `GET /me/teaching/today`, `GET /me/teaching/sections`, `GET /me/teaching/todo`

**Business rules**
- Lists are computed from assignments valid today plus accepted substitutions for today.
- Fee amounts never appear in the teacher portal.

**Related module dependencies.** M007, M008, M011, M013, M014, M025, M049, M053, M058.

**Notifications.** Displays in-app notifications; sends none itself.

**Testing scenarios**
1. A substitute sees the covered section in today's list on that date and not the next day.
2. A class teacher sees the class-wide view; a subject teacher of the same section does not.

**Acceptance criteria**
- [ ] A teacher can reach "mark attendance for my first period" in one tap from sign-in.

## M043 School Mobile Application

**Purpose.** One Android and iOS app for parents, students, teachers, wardens, drivers, attendants and gate staff. A presentation module with an offline layer.

**Complete features**
- Role-based home screens after a single login; role switcher for people with two roles (teacher who is also a parent).
- Push notifications with deep links.
- Offline: student attendance, hostel roll call, bus boarding, gate pass scans, cached timetable and rosters, downloaded study files.
- Biometric device unlock; remote sign-out; forced-upgrade screen for unsupported versions.

**Workflow.** Sign in → register device and push token → sync role data → work online or queue offline operations → outbox drains on reconnect. Architecture: [15](../15-mobile-application-architecture.md).

**User roles.** Parent, Student, Teacher, Hostel Warden, Driver, Bus Attendant, Security, Principal/VP (approvals and dashboards).

**Pages and screens.** Sign-in; role homes; attendance; roll call; trip; gate scanner; approvals; notifications; settings; sync status.

**Database entities.** `devices`, `sessions`; device-local SQLite tables.

**API requirements**
- `POST /devices`, `DELETE /devices/{id}`, `GET /mobile/bootstrap`, `POST /sync/operations`, `GET /mobile/min-version`

**Business rules**
- Offline data is encrypted at rest and wiped on logout or device revocation.
- Payments, approvals and result publication are online-only.
- Every offline operation carries a client UUID.

**Related module dependencies.** M007, M031, M036, M047, M062, M084, M085, M095.

**Notifications.** Receives all push categories.

**Testing scenarios**
1. Maestro: airplane mode → mark attendance → kill app → reopen → reconnect → records on server once.
2. Device revoked from the admin console → next launch wipes local data.

**Acceptance criteria**
- [ ] No queued operation is lost by app restart.
- [ ] The user can always see how many operations are waiting to sync.

## M044 SMS Management

**Purpose.** SMS channel adapter: registered templates, sending, delivery status and cost control.

**Complete features**
- Provider adapter behind one interface; DLT entity, header and template ids stored per template.
- Template management with variable preview.
- Delivery receipts via provider callback; per-message cost tracking.
- Monthly budget with alerts; category-level enable/disable.

**Workflow.** Notification engine selects SMS for a recipient → renders approved template → checks suppression and budget → sends → callback updates `notification_deliveries`.

**User roles.** Admin: configure, view usage. Principal/VP: view. Other modules trigger sends through the engine.

**Pages and screens.** SMS templates; delivery log; usage and cost; provider settings.

**Database entities.** `notification_templates`, `notification_deliveries`, `contact_suppressions`, `integrations`.

**API requirements**
- `CRUD /notification-templates?channel=SMS`, `GET /notification-deliveries?channel=SMS`, `POST /webhooks/sms/{provider}`

**Business rules**
- No SMS is sent without an active template carrying a provider template id.
- When the monthly budget is exhausted, only categories marked critical continue.
- OTP messages use a dedicated template and priority queue.

**Related module dependencies.** M003, M007, M021, M038, M087, M095, M096.

**Notifications.** Admin: budget at 80% and 100%, provider failure rate above threshold.

**Testing scenarios**
1. A template without a DLT id cannot be activated.
2. Duplicate delivery callbacks leave one final status.

**Acceptance criteria**
- [ ] Every sent SMS is traceable to the event, template version and cost.

## M045 WhatsApp Integration

**Purpose.** WhatsApp channel adapter using the official WhatsApp Business Platform for opted-in guardians and staff.

**Complete features**
- Opt-in capture and withdrawal per person.
- Approved message templates with variables; document messages for receipts where permitted.
- Delivery and read status via signed webhooks.
- Automatic fallback to SMS for critical categories when WhatsApp delivery fails.

**Workflow.** Guardian opts in → engine selects WhatsApp → sends approved template → webhook updates status → failure on a critical category enqueues SMS.

**User roles.** Admin: configure. Parents, staff: opt in or out.

**Pages and screens.** WhatsApp settings; template status; delivery log; opt-in management.

**Database entities.** `notification_templates`, `notification_deliveries`, `notification_preferences`, `consents`, `webhook_events`.

**API requirements**
- `GET|POST /webhooks/whatsapp`, `PUT /me/notification-preferences`, `GET /notification-deliveries?channel=WHATSAPP`

**Business rules**
- Never message a person without a recorded opt-in.
- Only unofficial-automation-free integration is allowed: no scraping of WhatsApp Web or unofficial client libraries.
- Replies are not treated as commands; inbound messages get an automated pointer to the app or office.

**Related module dependencies.** M003, M022, M044, M048, M087, M096.

**Notifications.** Admin: template rejected by provider, quality rating dropped.

**Testing scenarios**
1. Opt-out received → next send to that person is `SUPPRESSED`.
2. Webhook with an invalid signature is rejected.

**Acceptance criteria**
- [ ] Opt-in evidence (time, method, notice version) exists for every recipient.

## M046 Email Notification System using Resend

**Purpose.** Email channel adapter on Resend: transactional mail with templates, idempotent sending and bounce handling.

**Complete features**
- React Email templates for receipts, invoices, offers, invitations, password resets, reports.
- Sending from the school's verified domain; idempotency keys per delivery.
- Signed webhooks for delivered, bounced and complained events; suppression list.
- Attachments by short-lived link for confidential documents.
- Preview and test-send for admins.

**Workflow.** Outbox event → notification job → render template → Resend send with idempotency key → webhook updates delivery and suppression.

**User roles.** Admin: configure and preview. All users: receive according to preferences.

**Pages and screens.** Email templates; delivery log; suppression list; domain health.

**Database entities.** `notification_templates`, `notification_deliveries`, `contact_suppressions`, `webhook_events`.

**API requirements**
- `POST /webhooks/resend`, `POST /notification-templates/{id}/test`, `GET|DELETE /contact-suppressions`

**Business rules**
- A retried job reuses the same idempotency key.
- Hard bounces and complaints suppress the address automatically.
- Report cards, payslips and certificates are never attached; the email links to a signed-in download.

**Related module dependencies.** M002, M012, M022, M025, M086, M087, M095, M096.

**Notifications.** Admin: bounce rate above threshold, domain verification lost.

**Testing scenarios**
1. Worker crash after provider acceptance and before DB update results in one email.
2. Bounced address receives no further mail until an admin clears it.

**Acceptance criteria**
- [ ] SPF, DKIM and DMARC pass for the sending domain before production use.

## M047 Push Notifications

**Purpose.** In-app and push channel: FCM delivery to Android and iOS (via APNs through FCM) plus the in-app notification centre.

**Complete features**
- Device token registration and cleanup of invalid tokens.
- Categories with user preferences; quiet hours; urgent override.
- Deep links into the right screen.
- In-app notification centre with unread count over Socket.IO.

**Workflow.** Domain event → engine writes `notifications` row → in-app badge updates → push job sends to the person's active devices → invalid tokens are removed.

**User roles.** All signed-in users: receive and manage preferences. Admin: view delivery health.

**Pages and screens.** Notification centre (web and mobile); preferences; delivery health.

**Database entities.** `notifications`, `notification_deliveries`, `notification_preferences`, `devices`.

**API requirements**
- `GET /me/notifications`, `POST /me/notifications/read`, `GET|PUT /me/notification-preferences`

**Business rules**
- The in-app record is written before any external delivery is attempted.
- Push payloads carry an identifier and a generic line; sensitive content is fetched after unlock.
- One logical event produces one notification per recipient (`dedupe_key`).

**Related module dependencies.** M007, M031, M036, M043, M048, M087, M096.

**Notifications.** This module is the delivery surface for in-app and push categories.

**Testing scenarios**
1. User with three devices receives push on all three and one in-app entry.
2. Reading on web clears the unread badge on mobile.

**Acceptance criteria**
- [ ] Urgent safety notifications reach the push provider within 10 seconds of the triggering commit.

## M048 Announcement & Circular Management

**Purpose.** Publish announcements and circulars to a precisely defined audience and track acknowledgement.

**Complete features**
- Audience builder: whole school, stages, classes, sections, hostellers, a route, staff groups, roles.
- Draft, schedule, publish, retract.
- Attach a numbered circular from M077.
- Channel selection; acknowledgement requests with a chase list.
- Recipient count preview before sending.

**Workflow.** `DRAFT → SCHEDULED → PUBLISHED`, `PUBLISHED → RETRACTED`. On publish the audience is resolved and handed to the notification engine. See [WF-16](../32-mandatory-workflows.md#wf-16-parent-and-teacher-communication).

**User roles.** Admin, Principal, VP: publish to any audience. Teachers: publish to assigned sections. Function heads: draft. Parents, students: read and acknowledge.

**Pages and screens.** Announcements list; composer with audience builder; acknowledgement report; portal notice board.

**Database entities.** `announcements`, `announcement_acks`, `school_documents`, `notifications`.

**API requirements**
- `CRUD /announcements`, `POST /announcements/audience-preview`, `POST /announcements/{id}/publish`, `POST /announcements/{id}/retract`, `POST /announcements/{id}/ack`, `GET /announcements/{id}/acks`

**Business rules**
- A teacher cannot target an audience outside their assigned sections.
- Retraction hides the announcement and sends a correction notice; it does not unsend messages.
- Audience membership is resolved at publish time.

**Related module dependencies.** M005, M031, M032, M038, M044–M047, M077, M087.

**Notifications.** Audience: new announcement. Publisher: acknowledgement summary.

**Testing scenarios**
1. A scheduled announcement cancelled one minute before its time is not sent.
2. A guardian with two children in the audience receives it once.

**Acceptance criteria**
- [ ] The publisher sees the exact recipient count before confirming.

## M049 Parent-Teacher Communication

**Purpose.** Provide moderated, school-owned messaging between guardians and their child's teachers or warden, and organise parent-teacher meetings.

**Complete features**
- Conversations about a specific student, with that student's teachers or warden.
- Attachments (scanned) and read state.
- Teacher availability hours and auto-reply outside them.
- Report a message; hide with reason; audited review by Principal/VP.
- PTM events with bookable slots, reminders and meeting notes.

**Workflow.** Guardian or teacher opens conversation → messages exchange → either side or staff closes it. PTM: publish slots → guardians book → reminders → notes recorded. See [WF-16](../32-mandatory-workflows.md#wf-16-parent-and-teacher-communication).

**User roles.** Parent: linked children's teachers. Teacher: assigned students' guardians. Warden: residents' guardians. Principal, VP: audited review. Students: no access.

**Pages and screens.** Inbox; conversation; new conversation; PTM set-up; slot booking; moderation review.

**Database entities.** `conversations`, `conversation_participants`, `messages`, `ptm_events`, `ptm_slots`, `audit_events`.

**API requirements**
- `GET|POST /conversations`, `GET|POST /conversations/{id}/messages`, `POST /messages/{id}/hide`, `POST /conversations/{id}/review`
- `CRUD /ptm-events`, `POST /ptm-slots/{id}/book`, `POST /ptm-slots/{id}/cancel`

**Business rules**
- Participants are restricted to people with a current relationship to the student.
- Messages are never hard-deleted by users.
- Reading a conversation as a non-participant requires a reason and writes an audit event.

**Related module dependencies.** M003, M008, M047, M068, M094, M098.

**Notifications.** Recipient: new message (no message text in push). Parent: PTM slot confirmed, reminder. Teacher: slot booked.

**Testing scenarios**
1. Two guardians book the last PTM slot simultaneously; one succeeds.
2. After a teaching assignment ends, the teacher cannot post in old conversations.

**Acceptance criteria**
- [ ] No staff personal phone number is needed or exposed for parent contact.

## M050 Complaint & Grievance Management

**Purpose.** Receive, route, resolve and measure complaints from parents, students and staff.

**Complete features**
- Category tree with default owner role, SLA and confidentiality flag.
- Raise from portal, app or front desk; attachments.
- Assignment, internal notes, public replies, resolution and reopening.
- Time-based escalation levels.
- Confidential handling for safety and harassment categories, visible only to designated committee members.
- SLA and category analytics.

**Workflow.** `OPEN → IN_PROGRESS ⇄ WAITING_ON_REPORTER → RESOLVED → CLOSED`; `RESOLVED → REOPENED` within a configured window.

**User roles.** Parent, Student, Employee: raise and track own. Assigned staff: resolve. Principal, VP: oversee. Committee members: confidential categories.

**Pages and screens.** Raise a complaint; my complaints; ticket queue; ticket detail; SLA dashboard; category settings.

**Database entities.** `tickets`, `ticket_categories`, `ticket_events`, `committees`, `files`.

**API requirements**
- `GET|POST /tickets`, `POST /tickets/{id}/events`, `POST /tickets/{id}/transitions`, `POST /tickets/{id}/assign`, `CRUD /ticket-categories`

**Business rules**
- A person named as the subject of a complaint cannot be its assignee.
- Internal notes are never returned to the reporter.
- Confidential tickets are excluded from general queues, search, exports and dashboards.

**Related module dependencies.** M010, M047, M066, M087, M088, M094.

**Notifications.** Reporter: received, reply, resolved. Assignee: assigned. Next level: escalation.

**Testing scenarios**
1. An unassigned ticket past its SLA escalates once per level, not on every job run.
2. A confidential ticket is absent from the Admin's ticket export.

**Acceptance criteria**
- [ ] Every ticket has a ticket number the reporter can quote and a visible current status.
