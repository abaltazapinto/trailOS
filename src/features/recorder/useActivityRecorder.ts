import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import * as Location from 'expo-location';

import type { Sport } from '../../domain/activity';
import {
  calculateAverageSpeed,
  calculateDuration,
  calculateElevationGain,
  calculateTrackDistance,
} from '../../domain/activityMetrics';
import {
  beginRecordingSession, discardRecordingSession, finishRecordingSession,
  getRecordingPoints, getRecordingSession, type RecordingPoint, type RecordingSession,
} from '../../storage/recordingSessions';
import {
  abandonLocationTask, clearLocationTaskBuffer, flushLocationTask, isLocationTaskRunning,
  resumeLocationTask, startLocationTask, stopLocationTask, subscribeToLocationTask,
  supportsBackgroundRecording, takeLocationTaskInterruption,
} from './backgroundLocation';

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

const STORAGE_TIMEOUT_MS = 15_000;

/** For reads only: a timeout does not cancel the underlying operation. */
function withStorageTimeout<T>(operation: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Device storage operation timed out.')), STORAGE_TIMEOUT_MS);
    operation.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

const fixKey = (point: RecordingPoint) => `${point.timestamp.getTime()}:${point.latitude}:${point.longitude}`;

/**
 * Merges stored or delivered fixes into the live track in GPS time order, keeping one copy of a
 * replayed fix. Returns the same array when nothing changed.
 */
export function mergeFixes(track: RecordingPoint[], points: readonly RecordingPoint[]): RecordingPoint[] {
  const known = new Set(track.map(fixKey));
  const added = points.filter((point) => {
    const key = fixKey(point);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  if (!added.length) return track;
  // Stable sort keeps arrival order for equal timestamps, like the stored rowid order.
  return [...track, ...added].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
}

/** Asks for the Android 13+ notification permission that makes the recording notification visible. */
async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android' || !(Number(Platform.Version) >= 33)) return true;
  try {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (await PermissionsAndroid.check(permission)) return true;
    return await PermissionsAndroid.request(permission) === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/** Android "Allow all the time" location access: optional, the foreground service works without it. */
export type BackgroundAccess = 'checking' | 'granted' | 'not-granted' | 'blocked' | 'unavailable';

export function useActivityRecorder() {
  const [sport, setSport] = useState<Sport>('hiking');
  const [recording, setRecording] = useState<RecordingSession | null>(null);
  const [recovery, setRecovery] = useState<RecordingSession | null>(null);
  const [lookup, setLookup] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [trackPoints, setTrackPoints] = useState<RecordingPoint[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = useRef(false);
  const active = useRef<RecordingSession | null>(null);
  const stoppedAt = useRef<Date | undefined>(undefined);
  const [duration, setDuration] = useState(0);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [permission, setPermission] = useState<Location.LocationPermissionResponse | null>(null);
  const [permissionPending, setPermissionPending] = useState(true);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [background, setBackground] = useState<BackgroundAccess>('checking');
  const permissionCheck = useRef<Promise<boolean> | null>(null);
  const isRecording = recording !== null;
  const canStart = permission?.granted === true && !permissionPending && !permissionError
    && lookup === 'ready' && !recovery && !saving && !isRecording;
  const distance = useMemo(() => calculateTrackDistance(trackPoints), [trackPoints]);
  const elevationGain = useMemo(() => calculateElevationGain(trackPoints), [trackPoints]);
  const averageSpeed = calculateAverageSpeed(distance, duration);

  /** Ends a live recording but keeps it, and its fixes, for an explicit save or discard. */
  const interrupt = useCallback((message: string) => {
    if (!active.current) return;
    setRecovery(active.current);
    active.current = null;
    setRecording(null);
    setRecordingError(message);
    void abandonLocationTask().catch(() => {
      setRecordingError(`${message} GPS could not be stopped yet: choose Save or Discard to retry.`);
    });
  }, []);

  const checkPermission = useCallback((request = false) => {
    if (permissionCheck.current) return permissionCheck.current;
    setPermissionPending(true);
    const check = (request
      ? Location.requestForegroundPermissionsAsync()
      : Location.getForegroundPermissionsAsync()).then((result) => {
      setPermission(result);
      setPermissionError(null);
      if (!result.granted) interrupt('Recording interrupted: location permission was lost. Recorded points are kept.');
      return result.granted;
    }).catch(() => {
      setPermission(null);
      setPermissionError('Location permission is unavailable. Please try again.');
      interrupt('Recording interrupted: could not check location permission. Recorded points are kept.');
      return false;
    }).finally(() => {
      permissionCheck.current = null;
      setPermissionPending(false);
    });
    permissionCheck.current = check;
    return check;
  }, [interrupt]);

  const checkBackground = useCallback((request = false) => {
    // Background access only matters for the Android foreground service.
    if (!supportsBackgroundRecording()) return Promise.resolve().then(() => setBackground('unavailable'));
    return (request
      ? Location.requestBackgroundPermissionsAsync()
      : Location.getBackgroundPermissionsAsync()).then(
      (result) => setBackground(result.granted ? 'granted' : result.canAskAgain ? 'not-granted' : 'blocked'),
      () => setBackground('unavailable'),
    );
  }, []);

  // A session found on launch either still has its service running (resume) or was interrupted.
  useEffect(() => {
    let current = true;
    (async () => {
      const session = await withStorageTimeout(getRecordingSession());
      const running = await isLocationTaskRunning();
      if (!current) return;
      if (session && running && !active.current) {
        // After a cold start the service is registered again instead of assumed healthy.
        let attached: boolean;
        try {
          attached = await resumeLocationTask(session);
        } catch {
          if (!current) return;
          setRecovery(session);
          setRecordingError('Recording interrupted: GPS collection could not be resumed. Recorded points are kept.');
          setLookup('ready');
          return;
        }
        if (!current) return;
        if (!attached) {
          setNotice('trailOS restarted during this recording. GPS points may be missing for the time it was closed.');
        }
        active.current = session;
        setSport(session.sport);
        setTrackPoints([]);
        setRecording(session);
        setRecovery(null);
        void checkPermission();
      } else {
        // An orphaned service, or a session whose collection already ended.
        if (running && !active.current) await abandonLocationTask();
        if (!current) return;
        setRecovery(session);
        // A task or storage failure that happened while the Recorder was closed.
        const reason = takeLocationTaskInterruption();
        if (session && reason) setRecordingError(reason);
      }
      setLookup('ready');
    })().catch(() => {
      if (current) setLookup('failed');
    });
    return () => { current = false; };
  }, [lookupAttempt, checkPermission]);

  useEffect(() => {
    void checkPermission();
    void checkBackground();
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      void checkPermission();
      void checkBackground();
    });
    return () => subscription.remove();
  }, [checkPermission, checkBackground]);

  const start = async () => {
    if (busy.current || active.current || lookup !== 'ready' || recovery || saving || isRecording) return;
    busy.current = true;
    setSaving(true);
    setRecordingError(null);
    setSaveMessage(null);
    setNotice(null);
    try {
      if (!await checkPermission()) return;
      if (!await Location.hasServicesEnabledAsync().catch(() => true)) {
        setRecordingError('Location services are off. Turn on location in your device settings to record.');
        return;
      }
      const notifications = await requestNotificationPermission();
      let session: RecordingSession;
      try {
        session = await withStorageTimeout(beginRecordingSession(sport, new Date()));
      } catch {
        setRecordingError('Could not start recording. Check device storage and try again.');
        setLookup('loading');
        setLookupAttempt((attempt) => attempt + 1);
        return;
      }
      try {
        await startLocationTask(session);
      } catch {
        // Nothing was recorded: remove the empty session so it is not offered as interrupted.
        await withStorageTimeout(discardRecordingSession(session.id)).catch(() => {
          setLookupAttempt((attempt) => attempt + 1);
        });
        setRecordingError('Could not start GPS recording. Keep trailOS open and try again.');
        return;
      }
      stoppedAt.current = undefined;
      active.current = session;
      setTrackPoints([]);
      setDuration(0);
      setRecording(session);
      if (!notifications) {
        setNotice('Notifications are off, so the recording notification may be hidden. GPS keeps recording.');
      }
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
      setRecording(null);
    }
    // No timeout here: it would not cancel the SQLite transaction, and releasing `busy` early
    // would let Discard race a finalization that still commits. Save and Discard stay serialized.
    const slow = setTimeout(() => setSaveMessage('Still saving on this device…'), STORAGE_TIMEOUT_MS);
    let stage: 'stop' | 'storage' = 'stop';
    try {
      if (action === 'discard') {
        await abandonLocationTask();
        stage = 'storage';
        clearLocationTaskBuffer(session.id);
        await discardRecordingSession(session.id);
      } else {
        // Collection is confirmed stopped, and every delivered fix stored, before the activity is created.
        await (stoppedAt.current ? stopLocationTask(stoppedAt.current) : abandonLocationTask());
        stage = 'storage';
        await flushLocationTask(session.id);
        await finishRecordingSession(session.id, stoppedAt.current);
      }
      setTrackPoints([]);
      stoppedAt.current = undefined;
      setRecovery(null);
      setRecordingError(null);
      setNotice(null);
      setSaveMessage(action === 'discard' ? 'Recording discarded.' : 'Activity saved on this device.');
    } catch {
      setRecovery(session);
      setSaveMessage(null);
      setRecordingError(stage === 'stop'
        ? 'Could not stop GPS recording. Your points are kept; try again.'
        : 'Could not update the recording. Check device storage and try again.');
    } finally {
      clearTimeout(slow);
      busy.current = false;
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!recording) return;
    const tick = () => setDuration(calculateDuration(recording.startTime, new Date()));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [recording]);

  // The live track mirrors fixes stored by the location task; this never writes points.
  useEffect(() => {
    if (!recording) return;
    let current = true;
    let track: RecordingPoint[] = [];
    const merge = (points: readonly RecordingPoint[]) => {
      if (!current || active.current !== recording) return;
      const next = mergeFixes(track, points);
      if (next === track) return;
      track = next;
      setTrackPoints(next);
    };
    const unsubscribe = subscribeToLocationTask((event) => {
      if (!current || active.current !== recording) return;
      if (event.type === 'error') interrupt(event.message);
      else if (event.sessionId === recording.id) merge(event.points);
    });
    const reconcile = () => {
      void withStorageTimeout(getRecordingPoints(recording.id)).then(merge, () => undefined);
    };
    const verify = async () => {
      const running = await isLocationTaskRunning().catch(() => true);
      if (!running && current && active.current === recording) {
        interrupt('Recording interrupted: Android stopped GPS collection. Recorded points are kept.');
      }
    };
    reconcile();
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      reconcile();
      void verify();
    });
    return () => {
      current = false;
      unsubscribe();
      subscription.remove();
    };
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
    backgroundAccess: background,
    /** On Android 11+ this opens the app's location settings; the user decides there. */
    requestBackgroundAccess: () => checkBackground(true),
    trackPoints,
    /** True once stored GPS fixes exist for the recording. */
    hasGpsFix: trackPoints.length > 0,
    duration,
    distance,
    averageSpeed,
    elevationGain,
    saving,
    saveMessage,
    notice,
    recovery,
    savePartial: () => recovery ? resolveSession(recovery, 'save') : Promise.resolve(),
    discard: () => recovery ? resolveSession(recovery, 'discard') : Promise.resolve(),
    lookupFailed: lookup === 'failed',
    retryLookup: () => setLookupAttempt((attempt) => attempt + 1),
    recordingError,
  };
}
