# 02. Complete 100-Module Functional Specification

The specification is split into ten files, one per module group. Every module in every file has the same sections: **Purpose, Complete features, Workflow, User roles, Pages and screens, Database entities, API requirements, Business rules, Related module dependencies, Notifications, Testing scenarios, Acceptance criteria.**

Read [07 §6](07-system-architecture.md#6-resolving-overlapping-modules) first: several requested modules overlap by name, and that section states which one owns the data.

## Index

| Group | File | Modules |
|---|---|---|
| A. Core | [a-core.md](02-modules/a-core.md) | M001 Student, M002 Admission, M003 Parent, M004 Academic Year, M005 Class & Section, M006 Subject, M007 Attendance, M008 Teacher & Staff, M009 Department, M010 Role & Permission |
| B. Academic | [b-academic.md](02-modules/b-academic.md) | M011 Examination, M012 Result & Report Card, M013 Timetable, M014 Homework & Assignment, M015 Learning Management System, M016 Online Classes, M017 Study Material, M018 Question Bank, M019 Digital Assessment, M020 Student Performance Analytics |
| C. Finance and administration | [c-finance-admin.md](02-modules/c-finance-admin.md) | M021 Fees, M022 Payment, M023 Accounts, M024 Expense, M025 Payroll & Salary, M026 Scholarship & Concession, M027 Vendor, M028 Purchase, M029 Inventory, M030 Asset |
| D. Operations | [d-operations.md](02-modules/d-operations.md) | M031 Transport, M032 Hostel, M033 Library, M034 Mess & Canteen, M035 Visitor, M036 Gate Pass, M037 Maintenance, M038 School Security, M039 Medical & Health, M040 Laboratory |
| E. Communication | [e-communication.md](02-modules/e-communication.md) | M041 Parent & Student Portal, M042 Teacher Portal, M043 School Mobile Application, M044 SMS, M045 WhatsApp, M046 Email (Resend), M047 Push Notifications, M048 Announcement & Circular, M049 Parent-Teacher Communication, M050 Complaint & Grievance |
| F. HR and staff | [f-hr.md](02-modules/f-hr.md) | M051 Employee, M052 Staff Attendance, M053 Staff Leave, M054 Staff Recruitment, M055 Staff Performance, M056 Staff Document, M057 Staff ID Card, M058 Staff Duty Roster |
| G. Hostel and residential | [g-hostel.md](02-modules/g-hostel.md) | M059 Hostel Building & Room, M060 Bed Allocation, M061 Hostel Admission, M062 Hostel Attendance, M063 Hostel Fee, M064 Hostel Mess, M065 Hostel Visitor, M066 Hostel Complaint, M067 Hostel Maintenance, M068 Hostel Warden |
| H. Website and events | [h-website-events.md](02-modules/h-website-events.md) | M069 School Website, M070 Online Enquiry, M071 Events & Calendar, M072 Holiday, M073 Gallery, M074 Achievement & Awards, M075 Alumni, M076 Certificate, M077 Document & Circular |
| I. Advanced | [i-advanced.md](02-modules/i-advanced.md) | M078 AI-Powered Analytics, M079 AI Student Performance Analysis, M080 AI Attendance Analytics, M081 AI Fee Collection Forecasting, M082 Biometric, M083 RFID, M084 QR Code, M085 GPS & Live Vehicle Tracking, M086 Automated Report Generation, M087 Automated Reminder |
| J. System | [j-system.md](02-modules/j-system.md) | M088 School Administration, M089 Building & Facility, M090 Fee Configuration, M091 School Admin Dashboard, M092 School Configuration, M093 Academic Session Configuration, M094 Audit Log, M095 Authentication & Security, M096 API & Third-Party Integration, M097 Database Backup & Recovery, M098 Document Storage, M099 Dashboard & Reporting, M100 System Settings |

## Rules that apply to every module

These are not repeated in each module:

1. Every endpoint is authenticated (except paths under `/public` and `/webhooks`), declares a permission, and applies scope server-side. See [04](04-user-roles-and-permission-matrix.md).
2. Every write is validated against a Zod schema from `packages/contracts` and audited per [M094](02-modules/j-system.md#m094-audit-log).
3. A record outside the caller's scope is reported as `404`, not `403`, so ids cannot be probed.
4. List endpoints use cursor pagination and the conventions in [12](12-api-architecture-and-endpoints.md).
5. Every screen has loading, empty, error and no-permission states as defined in [13](13-ui-ux-design-system.md).
6. "Delete" in a UI means archive for master data and cancel or reverse for transactional data, unless the module says otherwise.
7. Acceptance criteria are in addition to the definition of done in [23](23-testing-strategy.md).
