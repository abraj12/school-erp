# School app (Android and iOS)

Expo SDK 58, React Native 0.88, Expo Router. One app; what a person sees depends on what the school has given them.

## What it does today

- Sign in (with the authenticator code if the role needs one), forced-upgrade screen, optional fingerprint/face/code lock.
- Works with no signal, then sends the work when there is one: **student attendance, hostel roll call, bus boarding, meals served, gate passes.**
- A Sync tab that always shows how many items are waiting and lists anything the school refused, with the reason.
- Signing out removes everything from the phone, and warns first if work has not been sent.

## What it does not do yet

- Parent, student and principal screens (fees, results, messages, approvals). Use the website for these.
- Scanning a pass with the camera: the guard types the pass number.
- Opening a notification to the right screen.
- Driver location while a trip is live.
- Cached timetable and downloaded study files.

## Honest status

Written and checked here by type-checking and by building the Android bundle. It has **not been run on a phone or emulator**. Encryption of the offline database (SQLCipher) and push notifications need a real development build; the Expo Go app cannot run it. The app refuses to store school data if encryption is missing.

## Running it

The app installs on its own with npm (React Native does not mix with the website and server install).

```
cd apps/mobile
npm install
EXPO_PUBLIC_API_URL=http://<this computer's address>:4000 npx expo run:android   # a development build
```

On an Android emulator the computer is `10.0.2.2` (the default). The package name `com.example.schoolerp` is a placeholder: the school's own id is needed before any store listing.

## How the pieces fit

- `packages/mobile-sync` holds the queue and sync logic, with its own tests. The app plugs an encrypted SQLite store into it.
- The server side is `GET /mobile/bootstrap` and `POST /sync/operations`.
