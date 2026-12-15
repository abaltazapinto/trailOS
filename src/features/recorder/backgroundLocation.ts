import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import {
  appendRecordingPoints, getRecordingSession, type RecordingPoint, type RecordingSession,
} from '../../storage/recordingSessions';
import { colors } from '../../ui/theme';

/**
 * The single GPS ingestion path for phone recordings.
 *
 * Android delivers fixes to this task through a location foreground service, also while the screen
 * is locked or the Recorder is not mounted. Every batch is written straight to the recording
 * session in SQLite; the Recorder UI only mirrors stored fixes and never writes points itself.
 *
 * The task is defined when this module is evaluated, so it is imported from the app entry
 * (/index.ts) and exists when Android starts the JS runtime without UI.
 */
export const LOCATION_TASK = 'trailos-recording-location';

// Fixes older than the session start (e.g. a cached last-known location) are not part of the route.
const START_TOLERANCE_MS = 10_000;
const WRITE_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;
// Android hands batches to JS through scheduled jobs, so one can still arrive after updates stop.
const STOP_QUIET_MS = 1000;
const STOP_GRACE_MS = 3000;

export type LocationTaskEvent =
  | { type: 'points'; sessionId: string; points: RecordingPoint[] }
  | { type: 'error'; message: string };
type Listener = (event: LocationTaskEvent) => void;
type Target = { session: RecordingSession; until?: number } | 'unknown' | 'stopped';

const listeners = new Set<Listener>();
/** 'unknown' after a cold start, when the active session is read from SQLite. */
let target: Target = 'unknown';
let writes: Promise<void> = Promise.resolve();
let lastDelivery = 0;
/** Fixes that could not be stored yet; they are retried before anything else. */
let unsaved: { sessionId: string; points: RecordingPoint[] } | null = null;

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

export function toRecordingPoint(location: Location.LocationObject): RecordingPoint | null {
  const { latitude, longitude, altitude } = location.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(location.timestamp)) return null;
  return { latitude, longitude, timestamp: new Date(location.timestamp), elevation: altitude ?? undefined };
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
    await stopUpdates();
    return;
  }
  const earliest = session.startTime.getTime() - START_TOLERANCE_MS;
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

TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
  lastDelivery = Date.now();
  if (error) {
    emit({ type: 'error', message: `GPS recording stopped. ${error.message || 'Check location services.'}` });
    return;
  }
  // The session is fixed on delivery, so a batch delivered before Stop is still written.
  const owner = target;
  const locations = data?.locations;
  if (owner === 'stopped' || !locations?.length) return;
  await enqueue(() => persist(owner, locations)).catch(() => {
    emit({ type: 'error', message: 'Recording interrupted: could not store GPS points. Check device storage.' });
  });
});

async function stopUpdates() {
  try {
    if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
      await Location.stopLocationUpdatesAsync(LOCATION_TASK);
    }
  } catch {
    // Nothing is registered, so there is nothing to stop.
  }
}

/** Starts the foreground service for a session. Must be called while the app is visible. */
export async function startLocationTask(session: RecordingSession) {
  target = { session };
  try {
    // Re-registering the same task name replaces its options; it never adds a second consumer.
    await Location.startLocationUpdatesAsync(LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 1000,
      distanceInterval: 1,
      // In the background Android batches fixes to limit wake-ups; each batch keeps every fix.
      deferredUpdatesInterval: 5000,
      foregroundService: {
        notificationTitle: 'trailOS is recording',
        notificationBody: 'GPS is recording your activity. Open trailOS to stop.',
        notificationColor: colors.accent,
        // Swiping trailOS away from Recents keeps recording; only Stop ends the service.
        killServiceOnDestroy: false,
      },
    });
  } catch (error) {
    target = 'stopped';
    throw error;
  }
}

/**
 * Re-attaches to a session whose service kept running while the Recorder was closed. Returns
 * false after a cold start, when trailOS itself was restarted and fixes may be missing.
 */
export function resumeLocationTask(session: RecordingSession) {
  const attached = target !== 'unknown' && target !== 'stopped' && target.session.id === session.id;
  target = { session };
  return attached;
}

/**
 * Stops collection, waits briefly for batches Android already scheduled, then until every
 * delivered fix up to `stoppedAt` is stored. Rejects if fixes could not be stored; they stay
 * buffered for `flushLocationTask`.
 */
export async function stopLocationTask(stoppedAt = new Date()) {
  if (target !== 'stopped' && target !== 'unknown') target = { session: target.session, until: stoppedAt.getTime() };
  await stopUpdates();
  if (target !== 'stopped') {
    const deadline = Date.now() + STOP_GRACE_MS;
    while (Date.now() < deadline && Date.now() - lastDelivery < STOP_QUIET_MS) await delay(100);
  }
  target = 'stopped';
  await flushLocationTask();
}

/** Ends collection without keeping anything, e.g. before a discard or after an interruption. */
export async function abandonLocationTask() {
  target = 'stopped';
  await stopUpdates();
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

export async function isLocationTaskRunning() {
  try {
    return await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK);
  } catch {
    return false;
  }
}
