# 15. Mobile Application Architecture

One app for Android and iOS on Expo SDK 58 (React Native 0.88.2, React 19.3), TypeScript, Expo Router. Module: [M043](02-modules/e-communication.md#m043-school-mobile-application).

## 1. Structure

```mermaid
flowchart TD
  subgraph App
    UI[Screens<br/>Expo Router, grouped by role]
    Q[TanStack Query<br/>online reads]
    O[Offline layer<br/>outbox + cached datasets]
    DB[(SQLite + SQLCipher)]
    SS[expo-secure-store<br/>session token, DB key]
    N[expo-notifications]
  end
  UI --> Q
  UI --> O
  O --> DB
  O --> SY[Sync engine]
  Q --> API[NestJS API]
  SY --> API
  SS --> Q
  SS --> DB
  FCM[FCM / APNs] --> N --> UI
```

## 2. What works offline

| Task | Offline read | Offline write | Conflict rule |
|---|---|---|---|
| Student attendance marking | Section rosters for today, approved leaves | Yes | Per register: first submission wins; later device receives `409` and offers "submit as correction" |
| Hostel roll call | Residents, pre-filled statuses | Yes | Same as attendance |
| Bus boarding / drop | Today's manifest | Yes | Events are additive; deduplicated by `client_uuid` |
| Gate pass scan | Signed manifest of approved passes | Yes (scan events) | Server re-validates; a scan of a pass cancelled meanwhile raises a security alert |
| Meal attendance | Today's resident list | Yes | One per student, date, meal; duplicates dropped |
| Marks drafting | Roster for assigned papers | Draft only | Submitting a paper needs connectivity |
| Timetable, downloaded study files | Yes | n/a | n/a |

Everything else is online-only, deliberately including payments, approvals, refunds, publishing results, messaging and canteen sales.

## 3. Sync protocol

```mermaid
sequenceDiagram
  participant S as Screen
  participant D as SQLite
  participant E as Sync engine
  participant A as API

  S->>D: write op {clientUuid, type, payload, occurredAt}
  S-->>S: show "saved on this phone"
  E->>D: read pending ops in order
  E->>A: POST /sync/operations [batch of ≤ 100]
  A->>A: per op: authorise now, validate, apply idempotently
  A-->>E: per op: APPLIED | DUPLICATE | REJECTED{code, message}
  E->>D: delete APPLIED and DUPLICATE
  E->>D: keep REJECTED in "needs attention"
  E->>A: GET /mobile/bootstrap?since=cursor
  A-->>E: updated cached datasets
```

Rules:

- Operations are intents ("mark enrolment X absent in register Y"), not row diffs.
- Each operation is authorised at sync time against current permissions.
- One rejected operation never blocks the others; rejected items are shown to the user with the reason and are never silently discarded.
- Triggers: app foreground, connectivity regained, manual pull-to-refresh, after each local write when online. Retry uses exponential backoff with jitter.
- `occurredAt` is device time and is stored for display; server receive time is stored separately and used for security decisions.

## 4. Device-local schema

| Table | Contents | Cleared |
|---|---|---|
| `outbox_ops` | Pending and rejected operations | When applied, or on logout after an explicit warning |
| `cached_rosters` | Name, roll number, photo thumbnail, enrolment id for assigned sections | Daily and on logout |
| `cached_timetable` | Own timetable and today's substitutions | On logout |
| `cached_trip_manifest` | Today's trip students and stops | When the trip completes |
| `cached_gate_passes` | Approved passes valid in the next 24 h | Rolling |
| `sync_state` | Cursors, last success time | On logout |

No fees, health records, staff data or guardian phone numbers are cached.

## 5. Security

- The database is opened with SQLCipher, enabled through the `expo-sqlite` config plugin (`useSQLCipher: true`, requires a development build/prebuild). At startup the app checks `PRAGMA cipher_version` and refuses to create the offline database if encryption is unavailable, because `PRAGMA key` is otherwise a silent no-op.
- The database key is random per install and kept in `expo-secure-store`.
- Logout, remote device revocation or a `401 SESSION_REVOKED` wipes the database. If unsynced operations exist at logout, the user is warned first.
- Screens showing health summaries or fee data are excluded from the app switcher preview.
- Certificate pinning is not used at launch (it risks locking out the whole school on a certificate rotation); TLS 1.2+ is required.

## 6. Navigation by role

| Role | Tabs |
|---|---|
| Parent | Home, Fees, Messages, More |
| Student | Home, Timetable, Learning, More |
| Teacher | Today, Classes, Messages, More |
| Warden | Today, Roll call, Passes, More |
| Driver / Attendant | My trip, History |
| Security (shared tablet) | Scan, On campus, Out on pass |
| Principal / VP | Overview, Approvals, More |

A user with several roles switches context from the profile menu.

## 7. Background work and location

- Driver location is collected only while a trip the driver started is `LIVE`, with a persistent OS notification. It stops on **End trip**.
- No other role's location is collected, except a single reading at staff check-in if geofenced check-in is enabled.
- Store listings and in-app disclosures must describe the driver background-location use; Android and iOS review time for this permission is a schedule risk (see [29](29-technical-risks-and-decisions.md)).

## 8. Releases

- Builds with EAS Build; channels `development`, `staging`, `production`.
- JavaScript-only fixes can ship with EAS Update; anything touching native modules ships through the stores.
- `GET /mobile/min-version` drives a blocking upgrade screen, used only when an old client would corrupt data or is insecure.
- Supported OS floor follows Expo SDK 58's minimums, confirmed in Phase 0 against the devices staff actually own.

## 9. Testing

Jest for sync-engine logic; Maestro flows on Android and iOS for attendance offline/online, roll call with a missing resident, trip boarding, gate scan and parent payment hand-off. See [23](23-testing-strategy.md).
