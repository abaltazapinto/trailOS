import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';

import type { Sport } from '../../domain/activity';
import {
  calculateAverageSpeed,
  calculateDuration,
  calculateElevationGain,
  calculateTrackDistance,
} from '../../domain/activityMetrics';
import {
  appendRecordingPoints, beginRecordingSession, discardRecordingSession, finishRecordingSession,
  getRecordingSession, type RecordingPoint, type RecordingSession,
} from '../../storage/recordingSessions';

/** Foreground location permission, reduced to what the Recorder UI needs. */
export type PermissionStatus =
  | 'checking'
  | 'unavailable'
  | 'granted'
  | 'denied'
  | 'blocked'
  | 'undetermined';

export interface RecorderPermission {
  status: PermissionStatus;
  /** Last known grant; stays true while a granted permission is re-checked. */
  granted: boolean;
  /** Whether asking again can show the system prompt. */
  canRequest: boolean;
  /** Message shown when the permission check itself failed. */
  error: string | null;
}

// Allow only one SQLite write at a time. Stop accepting fixes if storage falls behind.
const MAX_PENDING_FIXES = 32;
const STORAGE_TIMEOUT_MS = 15_000;

function withStorageTimeout<T>(operation: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Device storage operation timed out.')), STORAGE_TIMEOUT_MS);
    operation.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

// Fixes normally arrive in order; delayed samples are inserted at their GPS time.
function insertFix(track: RecordingPoint[], point: RecordingPoint) {
  const last = track.at(-1);
  if (!last || last.timestamp < point.timestamp) return [...track, point];
  let index = track.length;
  while (index > 0 && track[index - 1].timestamp > point.timestamp) index--;
  for (let i = index - 1; i >= 0 && track[i].timestamp.getTime() === point.timestamp.getTime(); i--) {
    if (track[i].latitude === point.latitude && track[i].longitude === point.longitude) return track;
  }
  return [...track.slice(0, index), point, ...track.slice(index)];
}

function createPointWriter(id: string) {
  const pending: RecordingPoint[] = [];
  let writing: Promise<void> | undefined;
  async function drain() {
    try {
      while (pending.length) {
        const batch = pending.slice();
        await appendRecordingPoints(id, batch);
        pending.splice(0, batch.length);
      }
    } finally {
      writing = undefined;
    }
  }
  function flush() {
    if (pending.length) writing ??= drain();
    return withStorageTimeout(writing ?? Promise.resolve());
  }
  return {
    pending,
    flush,
    settle: () => withStorageTimeout(writing?.catch(() => undefined) ?? Promise.resolve()),
  };
}

export function useActivityRecorder() {
  const [sport, setSport] = useState<Sport>('hiking');
  const [recording, setRecording] = useState<RecordingSession | null>(null);
  const [recovery, setRecovery] = useState<RecordingSession | null>(null);
  const [lookup, setLookup] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [trackPoints, setTrackPoints] = useState<RecordingPoint[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const busy = useRef(false);
  const active = useRef<RecordingSession | null>(null);
  const writer = useRef<ReturnType<typeof createPointWriter> | null>(null);
  const stoppedAt = useRef<Date | undefined>(undefined);
  const [duration, setDuration] = useState(0);
  const stopWatching = useRef<(() => void) | null>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [permission, setPermission] = useState<Location.LocationPermissionResponse | null>(null);
  const [permissionPending, setPermissionPending] = useState(true);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const permissionBusy = useRef(false);
  const permissionCheck = useRef<Promise<boolean> | null>(null);
  const isRecording = recording !== null;
  const canStart = permission?.granted === true && !permissionPending && !permissionError
    && lookup === 'ready' && !recovery && !saving && !isRecording;
  const distance = useMemo(() => calculateTrackDistance(trackPoints), [trackPoints]);
  const elevationGain = useMemo(() => calculateElevationGain(trackPoints), [trackPoints]);
  const averageSpeed = calculateAverageSpeed(distance, duration);

  useEffect(() => {
    let current = true;
    withStorageTimeout(getRecordingSession()).then((session) => {
      if (!current) return;
      setRecovery(session);
      setLookup('ready');
    }).catch(() => {
      if (current) setLookup('failed');
    });
    return () => { current = false; };
  }, [lookupAttempt]);

  const interrupt = useCallback((message: string) => {
    if (!active.current) return;
    setRecovery(active.current);
    active.current = null;
    stopWatching.current?.();
    setRecording(null);
    setRecordingError(message);
  }, []);

  const checkPermission = useCallback((request = false) => {
    if (permissionCheck.current) return permissionCheck.current;
    permissionBusy.current = true;
    setPermissionPending(true);
    const check = (request
      ? Location.requestForegroundPermissionsAsync()
      : Location.getForegroundPermissionsAsync()).then((result) => {
      setPermission(result);
      setPermissionError(null);
      if (!result.granted) interrupt('Recording interrupted: location permission was lost.');
      return result.granted;
    }).catch(() => {
      setPermission(null);
      setPermissionError('Location permission is unavailable. Please try again.');
      interrupt('Recording interrupted: could not check location permission.');
      return false;
    }).finally(() => {
      permissionBusy.current = false;
      permissionCheck.current = null;
      setPermissionPending(false);
    });
    permissionCheck.current = check;
    return check;
  }, [interrupt]);

  useEffect(() => {
    void checkPermission();
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') void checkPermission();
    });
    return () => subscription.remove();
  }, [checkPermission]);

  const start = async () => {
    if (busy.current || active.current || lookup !== 'ready' || recovery || saving || isRecording) return;
    busy.current = true;
    setSaving(true);
    setRecordingError(null);
    setSaveMessage(null);
    try {
      if (!await checkPermission()) return;
      const session = await withStorageTimeout(beginRecordingSession(sport, new Date()));
      writer.current = createPointWriter(session.id);
      stoppedAt.current = undefined;
      active.current = session;
      setTrackPoints([]);
      setDuration(0);
      setRecording(session);
    } catch {
      setRecordingError('Could not start recording. Check device storage and try again.');
      setLookup('loading');
      setLookupAttempt((attempt) => attempt + 1);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const resolveSession = async (session: RecordingSession, action: 'save' | 'discard') => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    if (active.current) {
      stoppedAt.current = new Date();
      active.current = null;
      stopWatching.current?.();
      setRecording(null);
    }
    try {
      if (action === 'discard') {
        await writer.current?.settle();
        await withStorageTimeout(discardRecordingSession(session.id));
      } else {
        await withStorageTimeout(writer.current?.flush() ?? Promise.resolve());
        await withStorageTimeout(finishRecordingSession(session.id, stoppedAt.current));
      }
      writer.current = null;
      setTrackPoints([]);
      stoppedAt.current = undefined;
      setRecovery(null);
      setRecordingError(null);
      setSaveMessage(action === 'discard' ? 'Recording discarded.' : 'Activity saved on this device.');
    } catch {
      setRecovery(session);
      setRecordingError('Could not update the recording. Check device storage and try again.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setDuration(calculateDuration(recording.startTime, new Date())), 1000);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    const buffer = writer.current;
    if (!recording || !buffer) return;
    let watching = true;
    let track: RecordingPoint[] = [];
    let subscription: Location.LocationSubscription | undefined;
    const cleanup = () => {
      watching = false;
      subscription?.remove();
      subscription = undefined;
      if (stopWatching.current === cleanup) stopWatching.current = null;
    };
    stopWatching.current = cleanup;
    const gpsError = (reason: unknown) => {
      if (!watching) return;
      const detail = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
      interrupt(`GPS recording stopped. ${detail || 'Check location services.'}`);
    };

    void Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 1 },
      (location) => {
        if (!watching || active.current !== recording) return;
        const point: RecordingPoint = {
          latitude: location.coords.latitude,
          longitude: location.coords.longitude,
          timestamp: new Date(location.timestamp),
          elevation: location.coords.altitude ?? undefined,
        };
        const next = insertFix(track, point);
        if (next === track) return;
        track = next;
        setTrackPoints(track);
        buffer.pending.push(point);
        void buffer.flush().catch(() => {
          if (watching) interrupt('Recording interrupted: could not store GPS points. Check device storage.');
        });
        if (buffer.pending.length >= MAX_PENDING_FIXES) {
          interrupt('Recording interrupted: device storage could not keep up with GPS.');
        }
      },
      gpsError,
    ).then((watcher) => {
      if (watching) subscription = watcher;
      else watcher.remove();
    }).catch(gpsError);
    return cleanup;
  }, [recording, interrupt]);

  const permissionStatus: PermissionStatus = permissionPending
    ? 'checking'
    : permissionError
      ? 'unavailable'
      : permission?.granted
        ? 'granted'
        : permission?.status === 'denied'
          ? permission.canAskAgain ? 'denied' : 'blocked'
          : 'undetermined';

  return {
    sport,
    /** Ignored while recording: the sport is locked for the activity. */
    selectSport: (next: Sport) => {
      if (!isRecording && !busy.current) setSport(next);
    },
    isRecording,
    canStart,
    start,
    stop: () => {
      if (active.current) void resolveSession(active.current, 'save');
    },
    permission: {
      status: permissionStatus,
      granted: permission?.granted === true,
      canRequest: !permissionPending && permission?.canAskAgain !== false,
      error: permissionError,
    } satisfies RecorderPermission,
    requestPermission: () => {
      setPermissionPending(true);
      void checkPermission(true);
    },
    trackPoints,
    /** True once points arrive from the GPS watcher during a recording. */
    hasGpsFix: trackPoints.length > 0,
    duration,
    distance,
    averageSpeed,
    elevationGain,
    saving,
    saveMessage,
    recovery,
    savePartial: () => recovery ? resolveSession(recovery, 'save') : Promise.resolve(),
    discard: () => recovery ? resolveSession(recovery, 'discard') : Promise.resolve(),
    lookupFailed: lookup === 'failed',
    retryLookup: () => setLookupAttempt((attempt) => attempt + 1),
    recordingError,
  };
}
