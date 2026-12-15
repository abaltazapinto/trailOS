# Background GPS recording (Android)

trailOS records phone GPS activities with `expo-location` background location updates and
`expo-task-manager` (Expo SDK 57). Native configuration changed, so this needs a **new native build**
(EAS Preview APK or development build); it does not work in Expo Go.

## How it works

- **One ingestion path.** `Start` registers the `trailos-recording-location` task
  (`src/features/recorder/backgroundLocation.ts`) with an Android **location foreground service**.
  While it runs, Android shows a "trailOS is recording" notification.
- The task is defined at module top level and imported from the app entry (`index.ts`), so it exists
  even when Android starts JavaScript without the Recorder screen.
- Each batch of fixes is written straight to the existing `recording_points` table of the active
  `recording_sessions` row (#11). Writes are serialized and idempotent: a replayed fix is stored once.
  Fixes older than the session start (cached last-known location) are ignored.
- The Recorder never writes points. It mirrors fixes the task stored, and reloads them from SQLite when
  it reopens or returns to the foreground.
- **Stop** ends location updates and the service. It waits briefly for batches Android had already
  scheduled, writes them (fixes up to the stop time only), and only then converts the session to an
  activity. If storage fails, the fixes stay buffered and the session is offered as an interrupted
  recording, so it can be saved later.
- Reopening trailOS while the service is still running resumes the same recording without starting a
  second task. A service still registered without a session is stopped.

## Permissions

| Permission | Why | Required |
| --- | --- | --- |
| Location while in use (fine/coarse) | GPS fixes | Yes. Start is blocked without it |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION` | Location foreground service (Android 14+) | Install-time |
| `POST_NOTIFICATIONS` (Android 13+) | Makes the recording notification visible | Asked on Start. Recording continues if denied, with a warning |
| `ACCESS_BACKGROUND_LOCATION` ("Allow all the time") | Optional extra margin when Android restricts the app | No. Offered on the Recorder with an explanation. On Android 11+ it opens the app's settings, where the user decides |

A foreground service started from the visible app may use "while in use" location, so screen-locked
recording does not depend on "Allow all the time". trailOS never changes system or battery settings
for the user.

## Failure handling

- Location permission revoked, the task reporting an error, storage failing, or Android stopping the
  service: the recording is interrupted and shown as an **Interrupted recording**. Stored points are
  kept and can be saved as a partial activity or discarded. The app does not pretend recording continues.
- Location services off: Start is refused with an explanation.
- The service cannot start (e.g. the app is not in the foreground): the empty session is removed and
  an error is shown.

## Android limits

Recording is **not guaranteed**. Android or Samsung power management ("Put unused apps to sleep",
"Deep sleeping apps", battery optimization), force-stopping trailOS, revoking permissions or poor GPS
reception can still stop or thin out collection. If trailOS is restarted while recording, the
Recorder says so and points may be missing for the time it was not running.

## Device validation (Samsung Galaxy A56)

1. Build and install a fresh Preview APK: `npx eas-cli@latest build --profile preview --platform android`.
2. Start a Hiking activity outdoors, wait for "GPS", and check the "trailOS is recording" notification.
3. Walk 15+ minutes with the screen **locked for 10+ minutes**.
4. Unlock, open trailOS: distance and track include the locked period. Hold to stop.
5. Notification disappears. History/Activity Detail show one activity, correct duration, the full route
   and no duplicates.
6. Also check: denying location, denying notifications, revoking location while recording, and
   reopening the app from Recents during a recording.
