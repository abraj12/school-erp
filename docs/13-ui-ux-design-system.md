# 13. UI/UX Design System

## 1. Who it is for, and what follows from that

Three very different people use this product:

- An **accountant** who looks at dense tables for six hours. Needs density, keyboard flow and figures that line up.
- A **teacher** standing in front of 40 children with a phone in one hand. Needs big targets and almost no reading.
- A **parent** who opens the app for 40 seconds, possibly in their second or third language. Needs one clear answer per screen.

So the system has one visual language and two densities (`compact` for staff tables, `comfortable` for portals and mobile), and it spends its visual emphasis on a single question: **what needs me right now?**

## 2. The signature element: the day line

Every home screen (teacher, parent, principal, warden) opens with the same component: a horizontal line of the current school day with the user's events placed on it at their real times, and a "now" marker. For a teacher it shows periods and a substitution; for a parent, bus boarding, school hours and bus drop; for a warden, roll calls and pass returns.

```text
  07:42        08:30                    12:40         14:30      15:21
───●────────────●──────────────▲──────────●─────────────●──────────○───
  Boarded     School starts    now      Lunch        School ends   Home
```

It is the one distinctive element. Everything around it stays quiet: plain surfaces, standard controls, no decorative illustration.

## 3. Colour

| Token | Light | Use |
|---|---|---|
| `ink` | `#1C2B3A` | Text, headings, sidebar |
| `paper` | `#FFFFFF` | Surfaces |
| `ground` | `#EEF2F5` | App background |
| `board` | `#1F5C4D` | Primary actions, selected state (the deep green of a school chalkboard) |
| `bell` | `#E8A317` | "Needs you" only: pending approval, due today. Never decorative |
| `alarm` | `#B42318` | Errors, overdue, safety |

- `bell` is used as a fill behind `ink` text, never as text on white (contrast).
- Status is never communicated by colour alone: every badge has a word, and usually an icon.
- A dark theme maps the same tokens; the school's accent colour (M092) applies to PDFs and the public website, not to status colours.

## 4. Typography

| Role | Face | Notes |
|---|---|---|
| UI and body | Atkinson Hyperlegible Next (OFL) | Designed to keep similar characters distinct, which matters for names, admission numbers and marks |
| Indic scripts | Noto Sans Devanagari and the matching Noto face per language | Fallback stack; also embedded in the PDF renderer |
| Figures | Same face with `font-variant-numeric: tabular-nums` | All money, marks and counts in tables |

Scale (px): 12, 14, 16, 18, 22, 28. Staff tables use 14; portal body text uses 16 minimum. Weights: 400 and 600 only. Sentence case everywhere.

## 5. Layout

```text
Staff (desktop)                              Parent (phone)
┌──────────┬───────────────────────────┐     ┌─────────────────────┐
│ Sidebar  │ Page title      [Action]  │     │ Aarav, VII-A      ▾ │
│          │ filters ─────────────     │     ├─────────────────────┤
│ Students │ ┌───────────────────────┐ │     │  day line           │
│ Fees     │ │ table                 │ │     ├─────────────────────┤
│ Exams    │ │ figures right-aligned │ │     │ Present today       │
│ ...      │ │ text left-aligned     │ │     │ ₹12,500 due 15 Apr  │
│          │ └───────────────────────┘ │     │        [Pay fees]   │
│ 2027-28▾ │ pagination                │     │ 2 homework pending  │
└──────────┴───────────────────────────┘     ├─────────────────────┤
                                             │ Home Fees Msgs More │
                                             └─────────────────────┘
```

- Left alignment for text; right alignment for figures; no centred body text.
- Spacing scale: 4, 8, 12, 16, 24, 32, 48.
- Radius carries hierarchy: 4px controls, 8px panels, full only for avatars and status dots.
- Borders separate; shadows are reserved for things that float (menus, dialogs).

## 6. Components

Built on shadcn/ui, vendored into `packages/ui`.

| Component | Rules |
|---|---|
| Button | One primary per view. Label is the verb and object: "Record payment", "Publish results". The success toast uses the same verb: "Results published" |
| DataTable | Sticky header, row height 40 (compact), server-side sort and filter, bulk bar appears only after selection |
| StatusBadge | Maps each state-machine value to a word, icon and tone in one shared file |
| EntityPicker | Search-as-you-type for students, staff, vendors; shows photo, name, class or designation to prevent picking the wrong child |
| MoneyInput | Right-aligned, `₹` prefix, Indian digit grouping (1,25,000) |
| DateField | `DD MMM YYYY` display; native picker on mobile |
| AttendanceRow | 56px row; tapping cycles present → absent → late; long-press for other statuses |
| ConfirmDialog | Required for irreversible actions; states the consequence with numbers: "Publish results to 1,842 parents?" |
| ReasonDialog | Used by every override and correction; reason is required and stored in the audit log |

## 7. States every screen must have

| State | Requirement |
|---|---|
| Loading | Skeleton in the shape of the content; no full-page spinners after first paint |
| Empty | Says what belongs here and offers the first action: "No sections for 2027-28 yet. Create a section" |
| Error | What happened, what to do, and the request id. "Payment wasn't recorded because April is locked. Choose a date in May or ask the Principal to unlock April." |
| No permission | Names who can grant access |
| Offline (mobile) | Persistent bar with the count of items waiting to sync |
| Stale (live data) | Shows the time of the last update |

## 8. Accessibility

Target: WCAG 2.2 AA.

- Contrast ≥ 4.5:1 for text, ≥ 3:1 for controls and focus rings.
- Touch targets ≥ 44 × 44 px on mobile.
- Full keyboard operation of staff workbenches and grid entry; visible focus always.
- Charts have a table alternative.
- Motion only in response to user action or to show a live change; respects `prefers-reduced-motion`.
- Screen-reader labels on icon-only controls; live regions for sync and save status.
- Automated axe checks run in Playwright CI; keyboard and screen-reader passes are manual release checks.

## 9. Writing

- Use the school's words: "Class VII-B", "Fees", "Report card". Never table names or status enums.
- Say what a button does. Say what an error means and how to fix it.
- Messages to parents name the child and the time: "Aarav was marked absent today, 12 April."
- No jokes in financial, health or safety contexts.

## 10. Printed documents

Receipts, report cards, certificates, ID cards and payslips are HTML templates rendered by Gotenberg so that the same fonts and Indic shaping are used on every machine. A4 portrait by default, school header from M092, QR verification bottom right, serial number on every page.
