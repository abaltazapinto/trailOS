# Background GPS recording (Android)

On **Android**, trailOS records phone GPS activities with `expo-location` background location
updates and `expo-task-manager` (Expo SDK 57). Native configuration changed, so this needs a **new
native build** (EAS Preview APK or development build); it does not work in Expo Go.

Screen-locked recording is **Android only** (#12). On other platforms the Recorder keeps the previous
foreground-only behaviour: fixes come from `watchPositionAsync` while trailOS is open and go through
the same storage pipeline. Those platforms show no screen-locked or "Allow all the time" messaging.

## How it works

- **One ingestion path.** `Start` registers the `trailos-recording-location` task
  (`src/features/recorder/backgroundLocation.ts`) with an Android **location foreground service**.
  While it runs, Android shows a "trailOS is recording" notification.
- The task is defined at module top level and imported from the app entry (`index.ts`), so it exists
  even when Android starts JavaScript without the Recorder screen.
- Each batch of fixes is written straight to the existing `recording_points` table of the active
  `recording_sessions` row (#11). Writes are serialized and idempotent: a replayed fix is stored once.
  Fixes timestamped before the session start (e.g. a cached last-known location) are rejected.
  Fixes are not deferred natively: Android delivers each one, so none is held back in a native buffer
  that would be lost when updates stop.
- The Recorder never writes points. It mirrors fixes the task stored, and reloads them from SQLite when
  it reopens or returns to the foreground.
- **Stop** ends location updates and confirms the service is no longer registered. If that cannot be
  confirmed, nothing is finalized: collection continues, and Stop can be retried from the interrupted
  recording. After a confirmed stop, batches Android had already scheduled are still accepted for a
  grace period **measured from Stop** (at least 1.5 s, longer while batches keep arriving, at most 5 s),
  keeping only fixes up to the stop time. Every accepted fix is stored before the activity is created.
- **Save and Discard are serialized.** Finalizing is not cut short by a timeout (a timeout would not
  cancel the SQLite transaction), so Discard cannot race a save that still commits. After 15 s the
  Recorder shows "Still saving on this device…".
- Reopening trailOS in the same process resumes the recording without registering the task again.
  After a process restart, a still-registered service is **registered again** (restarting the
  foreground service) instead of being assumed healthy, and the Recorder says points may be missing.
  If that fails, the session becomes an interrupted recording. A service registered without a session
  is stopped.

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
- A task error or storage failure **while the Recorder is closed** stops the service in the task
  itself, so the notification does not keep claiming a recording. The next launch opens the session as
  an interrupted recording and, if the process is still the same, shows the reason.
- Storage writes are retried three times. Fixes that still could not be written are kept **in memory
  only** and written before the partial activity is saved. They are lost if Android ends the trailOS
  process first; every fix that reached SQLite is always kept.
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
