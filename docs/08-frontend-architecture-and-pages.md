# 08. Frontend Architecture and Page Structure

Web application: Next.js 16 App Router, React 19.3, TypeScript 6, Tailwind CSS 4, shadcn/ui. Visual rules are in [13](13-ui-ux-design-system.md); the mobile app is in [15](15-mobile-application-architecture.md).

## 1. One application, four surfaces

```mermaid
flowchart TD
  R[apps/web] --> P["(public)<br/>school website, enquiry, admissions, verify"]
  R --> S["(staff)/app<br/>ERP for all employee roles"]
  R --> T["(portal)/portal<br/>parents and students"]
  R --> X["(auth)<br/>sign-in, OTP, MFA, reset"]
  S --> S1[Shared shell: sidebar from permissions,<br/>search, year switcher, notifications]
  T --> T1[Portal shell: child switcher, bottom nav on mobile]
```

The teacher portal (M042) is the staff surface with a teacher home page, not a fifth app.

## 2. Rendering strategy

| Surface | Strategy |
|---|---|
| Public website | Server Components, statically cached with tag revalidation on publish |
| Sign-in pages | Server Components with client form islands |
| Staff app and portals | Server Components for the shell and first paint; client components with TanStack Query for interactive data |
| PDFs | Never rendered in the browser app; produced by the worker |

## 3. Data access

- The web app has **no database access and no business logic**. It calls the NestJS API.
- Browser → API traffic goes through same-origin `/api/*` rewritten to the API service, so the session cookie stays first-party and `HttpOnly`.
- Request and response types come from `packages/contracts`.
- Server Components forward the incoming session cookie to the API; responses containing personal data are fetched with `cache: 'no-store'`.
- `proxy.ts` (the Next.js 16 replacement for `middleware.ts`) only redirects unauthenticated visitors to sign-in. It is **not** an authorisation layer; the API decides.

## 4. State

| State | Where |
|---|---|
| Server data | TanStack Query, keys namespaced by resource |
| List filters, sort, page cursor, selected tab | URL search params, so views are linkable |
| Form state | React Hook Form + Zod resolver using the shared contract schema |
| Selected academic year | URL param with the active year as default |
| Selected child (portal) | URL segment `/portal/children/{studentId}/...` |
| Ephemeral UI | Local component state. No global client store is introduced |

## 5. Route map

### Public `(public)`

```text
/                         home (CMS)
/{slug}                   CMS pages
/admissions               admission information
/admissions/apply         application form
/admissions/track/{token} application tracker
/enquire                  enquiry form
/events, /gallery, /achievements, /careers
/verify/{code}            certificate and report-card verification
```

### Portal `(portal)/portal`

```text
/portal                                  home
/portal/children/{id}/attendance
/portal/children/{id}/timetable
/portal/children/{id}/homework[/{hwId}]
/portal/children/{id}/learning           courses, materials, assessments
/portal/children/{id}/results
/portal/children/{id}/fees               statement, pay, receipts
/portal/children/{id}/transport          allocation, live view
/portal/children/{id}/hostel             residency, passes, visitors
/portal/children/{id}/library
/portal/children/{id}/canteen
/portal/children/{id}/requests           leave, gate pass, certificates
/portal/messages[/{conversationId}]
/portal/complaints[/{ticketId}]
/portal/notices, /portal/calendar
/portal/account                          profile, preferences, consents, sessions
```

Students use the same routes with themselves as the only child and a reduced menu.

### Staff `(staff)/app`

```text
/app                              role home (dashboard)
/app/approvals                    unified approval inbox
/app/students[/{id}]              /import
/app/admissions                   /enquiries /applications[/{id}] /cycles
/app/guardians[/{id}]
/app/academics                    /years /classes /sections /subjects /promotion
/app/attendance                   /mark /registers /leave /reports
/app/timetable                    /editor /substitutions /mine
/app/homework[/{id}]
/app/learning                     /courses /materials /online /questions /assessments /labs
/app/exams[/{id}]                 /marks /moderation
/app/results                      /report-cards /publish
/app/fees                         /invoices /runs /structures /heads /concessions /defaulters
/app/payments                     /collect /receipts /refunds /reconciliation /closings
/app/accounts                     /chart /journal /statements /locks
/app/expenses                     /budgets
/app/procurement                  /vendors /requisitions /orders /inventory /assets
/app/staff                        /employees[/{id}] /attendance /leave /roster /recruitment
                                  /appraisals /documents /id-cards /assignments
/app/payroll                      /runs[/{id}] /structures /my-payslips
/app/transport                    /vehicles /routes /allocations /trips /live
/app/hostel                       /today /rooms /beds /admissions /roll-call /visitors /wardens
/app/library                      /desk /catalogue /overdue
/app/canteen                      /menus /pos /headcount
/app/campus                       /visitors /gate-passes /maintenance /security /facilities
/app/health                       infirmary and records
/app/communication                /announcements /messages /complaints /ptm /documents
/app/calendar                     events and holidays
/app/community                    /gallery /achievements /alumni /certificates
/app/website                      CMS
/app/insights                     /reports /schedules /analytics /ai
/app/admin                        /users /roles /school /session /settings
                                  /integrations /devices /reminders /audit /backups
```

## 6. Code organisation

```text
apps/web/src/
  app/               routes only: compose feature components
  features/<name>/   components, hooks, queries for one domain (mirrors API contexts)
  components/        app-wide composites: DataTable, PageHeader, EntityPicker, StatusBadge
  lib/               api client, formatting (money, dates), permissions helper
packages/ui/         shadcn-based primitives with school tokens applied
```

A feature folder does not import from another feature folder; shared pieces move to `components/`.

## 7. Standard screen patterns

Nearly every staff screen is one of five patterns. They are built once in Phase 0 and reused.

| Pattern | Used for | Contains |
|---|---|---|
| List | Students, invoices, employees | Server-side search, filters in URL, cursor pagination, column visibility, permitted bulk actions, export |
| Detail | Student 360°, application, invoice | Header with status and primary action, tabs, history tab from the audit log |
| Form | Create and edit | Shared schema validation, field errors from the API mapped to fields, unsaved-changes guard |
| Workbench | Promotion, reconciliation, allocation | Queue on the left, decision area on the right, keyboard navigation |
| Grid entry | Marks, attendance, roll call | Keyboard-first cells, per-row save state, submit with completeness check |

## 8. Permissions in the UI

`GET /me` returns the user's effective permission keys. A `can(permission)` helper hides navigation and actions the user cannot use. This is for clarity only; every API call is authorised again on the server.

## 9. Errors, loading, internationalisation

- Every route segment has `loading.tsx` and `error.tsx`; API errors render the `code` mapped to a human message, with the `requestId` for support.
- All user-facing strings go through `next-intl` message catalogues from the first screen (launch locale: `en-IN`).
- Money renders with `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`; dates render in the school timezone.

## 10. Performance budgets

| Metric | Budget |
|---|---|
| LCP, public pages, 4G mobile | < 2.5 s |
| INP, staff app | < 200 ms |
| Initial JS per staff route, gzipped | < 250 KB |
| Charts, maps, rich-text editor, QR scanner | Loaded dynamically, only on routes that use them |
