import { act, createRef, useImperativeHandle } from 'react';
import { AppState } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import * as storage from '../../../storage/recordingSessions';
import { LOCATION_TASK } from '../backgroundLocation';
import { useActivityRecorder } from '../useActivityRecorder';

jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  getBackgroundPermissionsAsync: jest.fn(),
  requestBackgroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
  startLocationUpdatesAsync: jest.fn(),
  stopLocationUpdatesAsync: jest.fn(),
  hasStartedLocationUpdatesAsync: jest.fn(),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('../../../storage/recordingSessions', () => ({
  getRecordingSession: jest.fn(), beginRecordingSession: jest.fn(), appendRecordingPoints: jest.fn(),
  getRecordingPoints: jest.fn(), finishRecordingSession: jest.fn(), discardRecordingSession: jest.fn(),
}));

const location = jest.mocked(Location);
const store = jest.mocked(storage);
// The task is defined once, when the module is first evaluated (as at app launch).
const [[taskName, executor]] = jest.mocked(TaskManager.defineTask).mock.calls;
const session: storage.RecordingSession = { id: 'phone', startTime: new Date(), sport: 'hiking' };
const granted = { status: 'granted', granted: true, expires: 'never', canAskAgain: true } as const;
const recorder = createRef<ReturnType<typeof useActivityRecorder>>();
let screen: ReactTestRenderer;
let serviceRunning = false;

function Recorder() {
  const state = useActivityRecorder();
  useImperativeHandle(recorder, () => state, [state]);
  return null;
}
async function mount() {
  await act(async () => { screen = create(<Recorder />); });
}
async function start() {
  await mount();
  await act(async () => { await recorder.current!.start(); });
}
const sample: Location.LocationObject = {
  timestamp: session.startTime.getTime() + 1000,
  coords: { latitude: 41, longitude: -8.6, altitude: 20, accuracy: 3, altitudeAccuracy: 5, heading: null, speed: null },
};
const at = (offset: number, longitude = -8.6): Location.LocationObject =>
  ({ ...sample, timestamp: sample.timestamp + offset, coords: { ...sample.coords, longitude } });
/** Android delivering a batch to the task, possibly with the Recorder in the background. */
function deliver(...locations: Location.LocationObject[]) {
  return executor({ data: { locations }, error: null, executionInfo: { eventId: '1', taskName, appState: 'background' } });
}
const stored = (location: Location.LocationObject): storage.RecordingPoint => ({
  latitude: location.coords.latitude, longitude: location.coords.longitude,
  elevation: location.coords.altitude ?? undefined, timestamp: new Date(location.timestamp),
});
function appState() {
  const events = jest.spyOn(AppState, 'addEventListener');
  return async (state: 'active' | 'background') => {
    for (const [event, listener] of events.mock.calls) if (event === 'change') listener(state);
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: session.startTime.getTime() + 60_000 });
  jest.clearAllMocks();
  serviceRunning = false;
  location.getForegroundPermissionsAsync.mockResolvedValue(granted as Location.LocationPermissionResponse);
  location.getBackgroundPermissionsAsync.mockResolvedValue(
    { ...granted, status: 'denied', granted: false } as Location.LocationPermissionResponse);
  location.hasServicesEnabledAsync.mockResolvedValue(true);
  location.startLocationUpdatesAsync.mockImplementation(async () => { serviceRunning = true; });
  location.stopLocationUpdatesAsync.mockImplementation(async () => { serviceRunning = false; });
  location.hasStartedLocationUpdatesAsync.mockImplementation(async () => serviceRunning);
  store.getRecordingSession.mockResolvedValue(null);
  store.getRecordingPoints.mockResolvedValue([]);
  store.beginRecordingSession.mockResolvedValue(session);
  store.appendRecordingPoints.mockResolvedValue(undefined);
  store.finishRecordingSession.mockResolvedValue(undefined);
  store.discardRecordingSession.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => screen.unmount());
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('Start registers one foreground-service location task and no foreground watcher', async () => {
  await start();
  expect(taskName).toBe(LOCATION_TASK);
  expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  const [name, options] = location.startLocationUpdatesAsync.mock.calls[0];
  expect(name).toBe(LOCATION_TASK);
  expect(options).toMatchObject({
    accuracy: Location.Accuracy.High,
    foregroundService: { notificationTitle: expect.any(String), notificationBody: expect.any(String), killServiceOnDestroy: false },
  });
  expect(recorder.current!.isRecording).toBe(true);
  await act(async () => { await recorder.current!.start(); });
  expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
});

test('fixes delivered while backgrounded are stored directly and mirrored in the live track', async () => {
  const change = appState();
  await start();
  await act(async () => {
    await change('background');
    await deliver(at(0), at(1000, -8.601));
    await deliver(at(2000, -8.602));
  });
  expect(store.appendRecordingPoints.mock.calls).toEqual([
    [session.id, [stored(at(0)), stored(at(1000, -8.601))]],
    [session.id, [stored(at(2000, -8.602))]],
  ]);
  expect(recorder.current!.trackPoints).toHaveLength(3);
  expect(recorder.current!.distance).toBeGreaterThan(0);
});

test('Stop ends the service, writes an in-flight batch once and finalizes after it', async () => {
  let complete!: () => void;
  store.appendRecordingPoints.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  await start();
  let firstBatch!: Promise<unknown>;
  await act(async () => {
    firstBatch = deliver(at(0));
    recorder.current!.stop();
    recorder.current!.stop();
    await jest.advanceTimersByTimeAsync(5000);
  });
  expect(location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  expect(store.finishRecordingSession).not.toHaveBeenCalled();
  await act(async () => {
    complete();
    await firstBatch;
    await jest.advanceTimersByTimeAsync(0);
  });
  await act(async () => { await deliver(at(9000)); }); // After Stop: not part of the activity.
  expect(store.appendRecordingPoints).toHaveBeenCalledTimes(1);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, expect.any(Date));
  expect(recorder.current!.isRecording).toBe(false);
  expect(recorder.current!.canStart).toBe(true);
  expect(serviceRunning).toBe(false);
});

test('a batch Android scheduled before Stop is still written, later fixes are not', async () => {
  await start();
  await act(async () => { await deliver(at(0)); });
  await act(async () => {
    recorder.current!.stop();
    await jest.advanceTimersByTimeAsync(200);
    await deliver(at(1000), at(120_000)); // Job delivered during the stop grace period.
    await jest.advanceTimersByTimeAsync(5000);
  });
  expect(store.appendRecordingPoints.mock.calls.flatMap(([, batch]) => batch)).toEqual([stored(at(0)), stored(at(1000))]);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
});

test('a task error preserves fixes, stops the service and offers a partial save', async () => {
  await start();
  await act(async () => { await deliver(at(0)); });
  await act(async () => {
    await executor({ data: {}, error: { code: 1, message: 'GPS unavailable' }, executionInfo: { eventId: '2', taskName, appState: 'active' } });
  });
  expect(recorder.current!.recordingError).toContain('GPS unavailable');
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.canStart).toBe(false);
  expect(serviceRunning).toBe(false);
  await act(async () => recorder.current!.savePartial());
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, undefined);
});

test('a failed point write stays buffered until the user retries saving', async () => {
  store.appendRecordingPoints.mockRejectedValue(new Error('database busy'));
  await start();
  await act(async () => {
    const batch = deliver(at(0));
    await jest.advanceTimersByTimeAsync(5000);
    await batch;
  });
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.recordingError).toContain('store GPS points');
  store.appendRecordingPoints.mockResolvedValue(undefined);
  await act(async () => recorder.current!.savePartial());
  expect(store.appendRecordingPoints).toHaveBeenLastCalledWith(session.id, [stored(at(0))]);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
});

test('a recovered session blocks Start until an explicit decision, including after a failed save', async () => {
  store.getRecordingSession.mockResolvedValue(session);
  store.finishRecordingSession.mockRejectedValueOnce(new Error('busy'));
  await mount();
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.canStart).toBe(false);
  expect(location.startLocationUpdatesAsync).not.toHaveBeenCalled();
  await act(async () => recorder.current!.savePartial());
  expect(recorder.current!.recovery).toEqual(session);
  await act(async () => recorder.current!.discard());
  expect(store.discardRecordingSession).toHaveBeenCalledWith(session.id);
  expect(recorder.current!.canStart).toBe(true);
});

test('reopening the Recorder resumes a running service from stored fixes without a second task', async () => {
  serviceRunning = true;
  store.getRecordingSession.mockResolvedValue(session);
  store.getRecordingPoints.mockResolvedValue([stored(at(0)), stored(at(1000, -8.601))]);
  await mount();
  expect(recorder.current!.isRecording).toBe(true);
  expect(recorder.current!.recovery).toBeNull();
  expect(recorder.current!.trackPoints).toHaveLength(2);
  // A fix stored by the task and also delivered to the UI is counted once.
  await act(async () => { await deliver(at(1000, -8.601), at(2000, -8.602)); });
  expect(recorder.current!.trackPoints).toHaveLength(3);
  expect(location.startLocationUpdatesAsync).not.toHaveBeenCalled();
  await act(async () => {
    recorder.current!.stop();
    await jest.advanceTimersByTimeAsync(5000);
  });
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, expect.any(Date));
  expect(serviceRunning).toBe(false);
});

test('an orphaned service without a session is stopped on launch', async () => {
  serviceRunning = true;
  await mount();
  expect(serviceRunning).toBe(false);
  expect(recorder.current!.canStart).toBe(true);
});

test('when Android stops the service, returning to the app interrupts and keeps the session', async () => {
  const change = appState();
  await start();
  serviceRunning = false;
  await act(async () => change('active'));
  expect(recorder.current!.isRecording).toBe(false);
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.recordingError).toContain('Android stopped GPS');
  expect(store.discardRecordingSession).not.toHaveBeenCalled();
});

test('losing foreground permission stops the service and retains the session', async () => {
  const change = appState();
  await start();
  location.getForegroundPermissionsAsync.mockResolvedValue({ ...granted, granted: false } as Location.LocationPermissionResponse);
  await act(async () => change('active'));
  expect(serviceRunning).toBe(false);
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.recordingError).toContain('permission');
  expect(store.discardRecordingSession).not.toHaveBeenCalled();
});

test('a service that cannot start removes the empty session and reports it', async () => {
  location.startLocationUpdatesAsync.mockRejectedValueOnce(new Error('ForegroundServiceStartNotAllowed'));
  await start();
  expect(recorder.current!.isRecording).toBe(false);
  expect(recorder.current!.recordingError).toContain('Could not start GPS');
  expect(store.discardRecordingSession).toHaveBeenCalledWith(session.id);
  expect(recorder.current!.canStart).toBe(true);
});

test('location services turned off block Start with an explanation', async () => {
  location.hasServicesEnabledAsync.mockResolvedValueOnce(false);
  await start();
  expect(store.beginRecordingSession).not.toHaveBeenCalled();
  expect(recorder.current!.recordingError).toContain('Location services are off');
});

test('live track skips replayed fixes, follows GPS time and ignores stale cached fixes', async () => {
  await start();
  const early = at(-500);
  const stale = { ...sample, timestamp: session.startTime.getTime() - 10 * 60_000 };
  await act(async () => { await deliver(sample, early, stale); await deliver(sample); });
  expect(recorder.current!.trackPoints.map((p) => p.timestamp.getTime())).toEqual([early.timestamp, sample.timestamp]);
  expect(store.appendRecordingPoints.mock.calls[0][1]).toEqual([stored(sample), stored(early)]);
});

test('optional background access reports its state and asks only on request', async () => {
  location.requestBackgroundPermissionsAsync.mockResolvedValue(granted as Location.LocationPermissionResponse);
  await mount();
  expect(recorder.current!.backgroundAccess).toBe('not-granted');
  expect(location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
  await act(async () => recorder.current!.requestBackgroundAccess());
  expect(recorder.current!.backgroundAccess).toBe('granted');
});

test('permission taps await an in-flight foreground check', async () => {
  let resolvePermission!: (value: Location.LocationPermissionResponse) => void;
  location.getForegroundPermissionsAsync.mockImplementationOnce(() =>
    new Promise((resolve) => { resolvePermission = resolve; }));
  await mount();
  await act(async () => {
    const appStateCheck = recorder.current!.start();
    const startTap = recorder.current!.start();
    resolvePermission(granted as Location.LocationPermissionResponse);
    await Promise.all([appStateCheck, startTap]);
  });
  expect(store.beginRecordingSession).toHaveBeenCalledTimes(1);
});

test('a failed startup lookup blocks Start and can be retried', async () => {
  store.getRecordingSession.mockRejectedValueOnce(new Error('busy')).mockResolvedValue(session);
  await mount();
  expect(recorder.current!.lookupFailed).toBe(true);
  expect(recorder.current!.canStart).toBe(false);
  await act(async () => recorder.current!.retryLookup());
  expect(recorder.current!.recovery).toEqual(session);
  expect(store.beginRecordingSession).not.toHaveBeenCalled();
});
