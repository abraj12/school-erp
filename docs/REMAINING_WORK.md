# Remaining coding work

Everything still to be coded, from all phases, in the order it is being done. An item is ticked only when it is built, tested and committed. Detail for each module is in [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md).

## Batch 1: students, classes and staff records
- [x] Class teacher for a section
- [x] Edit a class or section from the screen
- [x] Edit a staff member's details
- [x] End a teaching assignment from the screen
- [x] Roll numbers
- [x] Export the student list
- [x] Edit and archive subjects
- [x] Department heads

## Batch 2: admissions and front office
- [x] Public admission application form, with a tracking link
- [x] Document uploads on an application
- [x] Offer letters
- [x] Assessment screen for applicants
- [x] Enquiry follow-up screen and officer assignment
- [x] Admissions funnel report

## Batch 3: fees and accounts
- [x] Screen for late-fee rules
- [x] Family fee statement
- [x] Ageing report
- [x] Bill attachments on expenses
- [x] Mess fees from meal plans
- [x] Unlock an accounting period, with approval
- [x] Ledger drill-down
- [x] Tally export
- [x] Invoice runs as a background job. Approving answers at once; the worker invoices the students in batches of 100, each batch in its own transaction, so a crash loses at most one batch and a restart carries on without invoicing anyone twice. The screen follows the progress; a run that stops part-way shows as failed and can be tried again.

## Batch 4: academics
- [x] File attachments on homework
- [x] File uploads for study material
- [x] Marks moderation screen
- [x] Exam seating and admit cards
- [x] Rank lists
- [x] Attachments on circulars and announcements
- [x] Edit an event; per-class audience on screen
- [x] Monthly attendance register and low-attendance report

## Batch 5: parents, students and communication
- [x] Student sign-in (own attendance, timetable, homework, study material and report cards only)
- [x] OTP sign-in screen for parents
- [x] Leave requests by parents
- [x] Parents changing their own email or mobile, with verification
- [x] Attachments on messages (replies in the screen; starting a thread with a file works through the API)
- [x] Parent-teacher meeting slots (reminders the day before are not built)
- [x] Notification preferences and quiet hours
- [x] Scheduled announcements and acknowledgements

## Batch 6: staff operations
- [x] Payslip PDF
- [x] PF, ESI, professional tax and TDS as configurable rules (the school supplies the rates; no rates are built in)
- [x] Leave accrual, carry-forward and cancelling approved leave (HR cancels through the API; no HR screen to pick a request yet)
- [x] Staff see their own documents; document expiry reminders
- [x] Staff photos on ID cards
- [x] Resume uploads and interview scoring screen (CV on the application, restricted to hiring staff; interviews set up at the interview stage, scored once held, corrections audited)
- [x] Library reservations, lost-book charge, fine waiver
- [x] Automatic escalation of overdue complaints
- [x] Purchase orders with several lines; stock count; asset disposal
- [x] QR scanning at the gate; material passes (the guard types or scans a pass number and gets the pass; goods passes are asked for, approved by someone else and recorded at the gate; QR codes drawn for printing. A phone-camera scanner is not built: USB scanners type the number like a keyboard)

## Batch 7: transport and hostel
- [x] Trips scheduled automatically each day (school days only; a bus that is not fit is left out and the manager told; the worker repeats it every ten minutes)
- [x] Late-start and lost-signal alerts (late after ten minutes, quiet after five; once each, to the manager and the crew; the worker watches every minute)
- [x] Fleet map for the transport manager (relative plot with no map provider, plus a link per bus to a street map on request)
- [x] Hostel room transfers (same hostel; the old bed is free from the date of the move; audited)
- [x] Hostel outing and leave passes (the warden asks and the parent agrees in the portal, or the parent asks; the warden records going and returning; overdue is shown; the roll call says where a child on leave is expected)
- [x] Hostel deposits (held and posted to the books as money owed back; refunded after check-out with the Principal's approval, less a stated deduction recorded as damage recovered)
- [x] Roll-call deadline alerts (07:30, 18:30 and 21:30 are built-in deadlines, not yet a setting; sent once a day to the wardens and the Principal)
- [x] Hostel complaints routed to the warden; inspections
- [x] Mess rebates (the Principal agrees; days away come off a pro-rated meal charge; cannot reach into a month already billed)

## Batch 8: engagement, insights and admin
- [x] Achievements form (a teacher records one for a child they teach; the Vice Principal approves)
- [x] Website menu, images and news (menu order and visibility per page; one picture per page, location data removed; news posts; public menu and news pages. The photo gallery stays for signed-in families only, because it shows children)
- [x] Principal's review screen for messages (list shows who and how many, never the words; reading needs a reason and is logged; a message can be hidden)
- [x] Screen for AI drafts (works when the school has switched a provider on; otherwise it says AI summaries are off. Not exercised in the browser tests because no provider is configured)
- [x] Check-out times and late detection from card readers (first punch is the arrival and is late after the start plus grace; the latest punch at least half an hour later is the departure; the school sets the hours; HR days are never overwritten. Tested with signed test punches, not with real hardware)
- [x] Report library with Excel and PDF export (students, staff and fees outstanding; each offered only to people whose school-wide permission covers it; every run and print is in the audit log. More reports can be added to the same list)
- [x] Performance trends and class comparison (average and pass count per class and subject for an exam; a class's average from exam to exam; only exams past marks entry; teachers see their own classes. Shown on the Insights page; covered by API tests, not by a browser test)
- [x] Custom role editor (create and change custom roles from the permission list, each with its reach; built-in roles stay fixed; you can only give out what you hold yourself)
- [x] Integrations screen (read-only: which outside services are connected, never a key; email, text messages, payments, storage, virus check, AI. Settings stay on the server. No text-message provider is built yet, so that line always reads Not connected)
- [x] Logo upload and set-up wizard (logo goes through the upload and virus check, shown whole; the set-up guide ticks eight steps from what is in the system and links to each)
- [x] Nightly audit-log verification (the worker checks the chain between 2 and 3 am; a break is reported once to whoever may read the log)
- [x] Clean-up of uploads that were never attached (after two days; bytes removed, record kept; anything a photo, document or import points at is left)

## Batch 9: mobile app
- [x] The Android and iOS app (M043), first version. Built and checked here by type-checking and by building the Android bundle; **not yet run on a phone or emulator**.
  - Server: `GET /mobile/bootstrap` and `POST /sync/operations` (attendance, hostel roll call, bus boarding, meals, gate passes), tested. Replaces the older attendance-only sync route.
  - Sync engine (queue, ordered sends, retry with backoff, wipe on sign-out, forced upgrade check): `packages/mobile-sync`, 30 tests.
  - App (`apps/mobile`): sign-in with authenticator code, upgrade screen, optional biometric lock, encrypted offline store (refuses to store data if encryption is missing), the five offline jobs, a Sync tab with refused items, sign-out that wipes the phone.
  - Not built: parent, student and principal screens; camera scanning of passes (the guard types the number); opening a notification to the right screen; driver location while a trip is live; cached timetable and study files; the school's own app id and store listing; Maestro flows on a device.
  - Needs a real device or emulator and a development build to confirm: encryption, push notifications, background behaviour.

## Not coding: waiting for something from outside

These cannot be finished by writing code alone.

| Item | What is needed |
|---|---|
| Online payments, tested for real | Razorpay test keys, then live keys |
| Email, tested for real | Resend API key and a sending domain |
| SMS | An SMS provider and DLT registration |
| WhatsApp messages | A WhatsApp Business provider |
| Push notifications, tested for real | Firebase project and Apple push key |
| Card and fingerprint readers, tested for real | The actual devices |
| GPS devices on buses | The actual devices |
| AI features switched on | A choice of AI provider and a key |
| Report cards in the school's own format | A sample of the school's report card |
| Production hosting, backups, virus scanning | AWS account and ClamAV |
| Security audit before launch | An outside firm |
