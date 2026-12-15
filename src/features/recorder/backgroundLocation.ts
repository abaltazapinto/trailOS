import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

import {
  appendRecordingPoints, getRecordingSession, type RecordingPoint, type RecordingSession,
} from '../../storage/recordingSessions';
import { colors } from '../../ui/theme';

/**
 * The single GPS ingestion path for phone recordings.
 *
 * On Android, fixes come from a location task running as a foreground service, also while the
 * screen is locked or the Recorder is not mounted. Other platforms (not part of #12) keep the
 * previous foreground-only behaviour: a `watchPositionAsync` subscription feeds the same pipeline.
 * Every batch is written straight to the recording session in SQLite; the Recorder UI only mirrors
 * stored fixes and never writes points itself.
 *
 * The task is defined when this module is evaluated, so it is imported from the app entry
 * (/index.ts) and exists when Android starts the JS runtime without UI.
 */
export const LOCATION_TASK = 'trailos-recording-location';

const WRITE_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;
// Android hands batches to JS through scheduled jobs, so some can still arrive after updates stop.
// After a confirmed stop, wait at least STOP_MIN_GRACE_MS, longer while batches keep arriving
// (STOP_QUIET_MS without one ends the wait), but never more than STOP_MAX_GRACE_MS.
const STOP_MIN_GRACE_MS = 1500;
const STOP_QUIET_MS = 1000;
const STOP_MAX_GRACE_MS = 5000;

export const STORAGE_FAILURE_MESSAGE =
  'Recording interrupted: could not store GPS points. Points not yet stored are kept only while trailOS stays open.';

export type LocationTaskEvent =
  | { type: 'points'; sessionId: string; points: RecordingPoint[] }
  | { type: 'error'; message: string };
type Listener = (event: LocationTaskEvent) => void;
type Target = { session: RecordingSession; until?: number } | 'unknown' | 'stopped';

/** Screen-locked recording is only provided on Android. */
export const supportsBackgroundRecording = () => Platform.OS === 'android';

const listeners = new Set<Listener>();
/** 'unknown' after a cold start, when the active session is read from SQLite. */
let target: Target = 'unknown';
let writes: Promise<void> = Promise.resolve();
let control: Promise<unknown> = Promise.resolve();
let lastDelivery = 0;
/** Foreground-only source on platforms without the background service. */
let watcher: Location.LocationSubscription | null = null;
/**
 * Fixes that could not be stored yet; they are retried before anything else. This buffer is in
 * memory only: it is lost if Android ends the trailOS process before a retry succeeds.
 */
let unsaved: { sessionId: string; points: RecordingPoint[] } | null = null;
/** Why collection was halted while no Recorder may have been listening. */
let interruption: string | null = null;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function emit(event: LocationTaskEvent) {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // A UI listener must never break persistence.
    }
  }
}

export function subscribeToLocationTask(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Returns, once, why collection stopped on its own (e.g. while the Recorder was closed). */
export function takeLocationTaskInterruption() {
  const message = interruption;
  interruption = null;
  return message;
}

export function toRecordingPoint(location: Location.LocationObject): RecordingPoint | null {
  const { latitude, longitude, altitude } = location.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(location.timestamp)) return null;
  return { latitude, longitude, timestamp: new Date(location.timestamp), elevation: altitude ?? undefined };
}

/** Starting, stopping and checking the native source never overlap. */
function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const next = control.then(operation, operation);
  control = next.catch(() => undefined);
  return next;
}

const sourceRunning = () => serialized(async () => (supportsBackgroundRecording()
  ? Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)
  : watcher !== null));

/** Rejects if the native service could not be confirmed stopped. */
const stopSource = () => serialized(async () => {
  if (!supportsBackgroundRecording()) {
    watcher?.remove();
    watcher = null;
    return;
  }
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  }
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
    throw new Error('Location updates are still registered.');
  }
});

const startSource = () => serialized(async () => {
  if (!supportsBackgroundRecording()) {
    watcher?.remove();
    watcher = null;
    const subscription = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 1 },
      (location) => { void deliver([location]); },
      (reason) => { void halt(`GPS recording stopped. ${reason || 'Check location services.'}`); },
    );
    watcher = subscription;
    return;
  }
  // Re-registering the same task name replaces its options and restarts the foreground service
  // if needed; it never adds a second consumer.
  await Location.startLocationUpdatesAsync(LOCATION_TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: 1000,
    distanceInterval: 1,
    // No deferred batching: fixes Android buffers natively would be lost when updates stop.
    foregroundService: {
      notificationTitle: 'trailOS is recording',
      notificationBody: 'GPS is recording your activity. Open trailOS to stop.',
      notificationColor: colors.accent,
      // Swiping trailOS away from Recents keeps recording; only Stop ends the service.
      killServiceOnDestroy: false,
    },
  });
});

/**
 * Ends collection after a task or storage failure, whether or not a Recorder is listening, so the
 * notification never claims a recording that is not being stored. On the next launch, the stopped
 * service makes the session an interrupted recording.
 */
async function halt(message: string) {
  interruption = message;
  try {
    await stopSource();
    target = 'stopped';
  } catch {
    // Still registered: keep storing fixes; the Recorder retries stopping on Save or Discard.
  }
  emit({ type: 'error', message });
}

async function write(sessionId: string, points: RecordingPoint[]) {
  const batch = unsaved?.sessionId === sessionId ? [...unsaved.points, ...points] : points;
  if (!batch.length) return;
  for (let attempt = 1; ; attempt++) {
    try {
      // Idempotent: a replayed fix keeps the stored sample.
      await appendRecordingPoints(sessionId, batch);
      unsaved = null;
      emit({ type: 'points', sessionId, points: batch });
      return;
    } catch (error) {
      if (attempt >= WRITE_ATTEMPTS) {
        unsaved = { sessionId, points: batch };
        throw error;
      }
      await delay(RETRY_DELAY_MS * attempt);
    }
  }
}

async function persist(owner: Exclude<Target, 'stopped'>, locations: readonly Location.LocationObject[]) {
  const session = owner === 'unknown' ? await getRecordingSession() : owner.session;
  if (!session) {
    // No session to record into: an orphaned registration, so end the service.
    await stopSource().catch(() => undefined);
    return;
  }
  // Cached fixes from before Start are not part of the route.
  const earliest = session.startTime.getTime();
  const latest = owner !== 'unknown' && owner.until !== undefined ? owner.until : Infinity;
  const points = locations.map(toRecordingPoint).filter((point): point is RecordingPoint =>
    point !== null && point.timestamp.getTime() >= earliest && point.timestamp.getTime() <= latest);
  await write(session.id, points);
}

/** Batches are written one at a time, in delivery order. */
function enqueue(task: () => Promise<void>) {
  const next = writes.then(task);
  writes = next.catch(() => undefined);
  return next;
}

async function deliver(locations: readonly Location.LocationObject[]) {
  lastDelivery = Date.now();
  // The session is fixed on delivery, so a batch delivered before Stop is still written.
  const owner = target;
  if (owner === 'stopped' || !locations.length) return;
  try {
    await enqueue(() => persist(owner, locations));
  } catch {
    await halt(STORAGE_FAILURE_MESSAGE);
  }
}

if (Platform.OS !== 'web') {
  TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
    if (error) {
      lastDelivery = Date.now();
      await halt(`GPS recording stopped. ${error.message || 'Check location services.'}`);
      return;
    }
    await deliver(data?.locations ?? []);
  });
}

/** Starts collection for a session. On Android this must be called while the app is visible. */
export async function startLocationTask(session: RecordingSession) {
  target = { session };
  interruption = null;
  try {
    await startSource();
  } catch (error) {
    target = 'stopped';
    await stopSource().catch(() => undefined);
    throw error;
  }
}

/**
 * Re-attaches to a session whose service kept running while the Recorder was closed. After a cold
 * start (trailOS itself was restarted, so fixes may be missing) the service is registered again,
 * which restarts it if Android had not; this rejects if that fails. Resolves to whether the
 * session was still attached in this process.
 */
export async function resumeLocationTask(session: RecordingSession) {
  const attached = target !== 'unknown' && target !== 'stopped' && target.session.id === session.id;
  if (attached) return true;
  await startLocationTask(session);
  return false;
}

async function stopGrace(stoppedAt: number) {
  for (;;) {
    const now = Date.now();
    if (now - stoppedAt >= STOP_MAX_GRACE_MS) return;
    if (now - stoppedAt >= STOP_MIN_GRACE_MS && now - lastDelivery >= STOP_QUIET_MS) return;
    await delay(100);
  }
}

/**
 * Stops collection, keeps accepting batches Android had already scheduled for a grace period
 * measured from the confirmed stop; only fixes up to `stoppedAt` are kept. Rejects if the service
 * cannot be confirmed stopped: collection continues and Stop can be retried. Call
 * `flushLocationTask` afterwards to wait until every accepted fix is stored.
 */
export async function stopLocationTask(stoppedAt = new Date()) {
  if (target !== 'stopped' && target !== 'unknown') target = { session: target.session, until: stoppedAt.getTime() };
  await stopSource();
  if (target !== 'stopped' && supportsBackgroundRecording()) await stopGrace(Date.now());
  target = 'stopped';
}

/** Ends collection without a grace period, e.g. after an interruption or before a discard. */
export async function abandonLocationTask() {
  await stopSource();
  target = 'stopped';
  await writes;
}

/** Writes buffered fixes of a session; rejects if storage still fails. */
export function flushLocationTask(sessionId?: string) {
  return enqueue(async () => {
    if (!unsaved) return;
    if (sessionId && unsaved.sessionId !== sessionId) {
      unsaved = null;
      return;
    }
    await write(unsaved.sessionId, []);
  });
}

/** Forgets buffered fixes of a discarded session. */
export function clearLocationTaskBuffer(sessionId: string) {
  if (unsaved?.sessionId === sessionId) unsaved = null;
}

/** Whether collection is registered; rejects if that cannot be determined. */
export function isLocationTaskRunning() {
  return sourceRunning();
}
