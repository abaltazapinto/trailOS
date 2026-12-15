import { act, createRef, useImperativeHandle } from 'react';
import { AppState, Platform } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import * as storage from '../../../storage/recordingSessions';
import { clearLocationTaskBuffer, LOCATION_TASK, takeLocationTaskInterruption } from '../backgroundLocation';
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
  watchPositionAsync: jest.fn(),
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
const session: storage.RecordingSession = { id: 'phone', startTime: new Date('2026-12-15T10:00:00Z'), sport: 'hiking' };
const granted = { status: 'granted', granted: true, expires: 'never', canAskAgain: true } as const;
const recorder = createRef<ReturnType<typeof useActivityRecorder>>();
const platform = Platform as { OS: string };
let screen: ReactTestRenderer | undefined;
let serviceRunning = false;

function Recorder() {
  const state = useActivityRecorder();
  useImperativeHandle(recorder, () => state, [state]);
  return null;
}
async function mount() {
  await act(async () => { screen = create(<Recorder />); });
}
async function unmount() {
  await act(async () => screen?.unmount());
  screen = undefined;
}
async function start() {
  await mount();
  await act(async () => { await recorder.current!.start(); });
}
/** Lets timers (retries, the Stop grace period) and the promises behind them run. */
async function wait(ms: number) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}
const sample: Location.LocationObject = {
  timestamp: session.startTime.getTime() + 1000,
  coords: { latitude: 41, longitude: -8.6, altitude: 20, accuracy: 3, altitudeAccuracy: 5, heading: null, speed: null },
};
const at = (offset: number, longitude = -8.6): Location.LocationObject =>
  ({ ...sample, timestamp: sample.timestamp + offset, coords: { ...sample.coords, longitude } });
/** Android delivering a batch to the task, possibly with the Recorder in the background or closed. */
function deliver(...locations: Location.LocationObject[]) {
  return executor({ data: { locations }, error: null, executionInfo: { eventId: '1', taskName, appState: 'background' } });
}
function failTask(message: string) {
  return executor({ data: {}, error: { code: 1, message }, executionInfo: { eventId: '2', taskName, appState: 'background' } });
}
const stored = (fix: Location.LocationObject): storage.RecordingPoint => ({
  latitude: fix.coords.latitude, longitude: fix.coords.longitude,
  elevation: fix.coords.altitude ?? undefined, timestamp: new Date(fix.timestamp),
});
const storedPoints = () => store.appendRecordingPoints.mock.calls.flatMap(([, batch]) => batch);
function appState() {
  const events = jest.spyOn(AppState, 'addEventListener');
  return async (state: 'active' | 'background') => {
    for (const [event, listener] of events.mock.calls) if (event === 'change') listener(state);
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: session.startTime.getTime() + 60_000 });
  jest.clearAllMocks();
  platform.OS = 'android';
  serviceRunning = false;
  takeLocationTaskInterruption();
  clearLocationTaskBuffer(session.id);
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
  await unmount();
  jest.restoreAllMocks();
  jest.useRealTimers();
  platform.OS = 'ios';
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
  // Fixes held back natively would be lost when updates stop.
  expect(options).not.toHaveProperty('deferredUpdatesInterval');
  expect(location.watchPositionAsync).not.toHaveBeenCalled();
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

test('Stop ends the service, writes an in-flight batch once and finalizes only after it', async () => {
  let complete!: () => void;
  store.appendRecordingPoints.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  await start();
  let firstBatch!: Promise<unknown>;
  await act(async () => {
    firstBatch = deliver(at(0));
    recorder.current!.stop();
    recorder.current!.stop();
  });
  await wait(6000);
  expect(location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  expect(store.finishRecordingSession).not.toHaveBeenCalled();
  await act(async () => {
    complete();
    await firstBatch;
  });
  await wait(0);
  await act(async () => { await deliver(at(9000)); }); // After Stop: not part of the activity.
  expect(store.appendRecordingPoints).toHaveBeenCalledTimes(1);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, expect.any(Date));
  expect(recorder.current!.isRecording).toBe(false);
  expect(recorder.current!.canStart).toBe(true);
  expect(serviceRunning).toBe(false);
});

test('the Stop grace period is measured from Stop, so a late batch is kept even after a quiet spell', async () => {
  await start();
  await act(async () => { await deliver(at(0)); });
  await wait(10_000); // No delivery for 10 s before Stop: the last delivery is stale.
  await act(async () => { recorder.current!.stop(); });
  await wait(1000);
  expect(store.finishRecordingSession).not.toHaveBeenCalled();
  // A job Android scheduled before Stop: fixes up to the stop time are kept, later ones are not.
  await act(async () => { await deliver(at(5000), at(600_000)); });
  await wait(6000);
  expect(storedPoints()).toEqual([stored(at(0)), stored(at(5000))]);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
  await act(async () => { await deliver(at(6000)); }); // After the grace period.
  expect(storedPoints()).toHaveLength(2);
});

test('the Stop grace period is bounded while batches keep arriving', async () => {
  await start();
  await act(async () => { recorder.current!.stop(); });
  for (let i = 0; i < 10; i++) {
    await act(async () => { await deliver(at(i * 100)); });
    await wait(500);
  }
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
});

test('if the service cannot be confirmed stopped, Stop does not finalize and can be retried', async () => {
  location.stopLocationUpdatesAsync.mockRejectedValueOnce(new Error('service busy'));
  await start();
  await act(async () => { await deliver(at(0)); });
  await act(async () => { recorder.current!.stop(); });
  await wait(6000);
  expect(serviceRunning).toBe(true);
  expect(store.finishRecordingSession).not.toHaveBeenCalled();
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.recordingError).toContain('Could not stop GPS');
  // Still registered, so fixes up to the stop time are still stored rather than dropped.
  await act(async () => { await deliver(at(2000)); });
  expect(storedPoints()).toEqual([stored(at(0)), stored(at(2000))]);

  await act(async () => { void recorder.current!.savePartial(); });
  await wait(6000);
  expect(serviceRunning).toBe(false);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
  expect(recorder.current!.recovery).toBeNull();
});

test('a task error keeps stored fixes, stops the service and saves them as a partial activity', async () => {
  await start();
  await act(async () => { await deliver(at(0)); });
  expect(storedPoints()).toEqual([stored(at(0))]);
  await act(async () => { await failTask('GPS unavailable'); });
  expect(recorder.current!.recordingError).toContain('GPS unavailable');
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.canStart).toBe(false);
  expect(serviceRunning).toBe(false);
  await act(async () => { await deliver(at(1000)); }); // Late callbacks after the interruption.
  await act(async () => recorder.current!.savePartial());
  expect(storedPoints()).toEqual([stored(at(0))]);
  expect(store.discardRecordingSession).not.toHaveBeenCalled();
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, undefined);
  expect(store.appendRecordingPoints.mock.invocationCallOrder[0])
    .toBeLessThan(store.finishRecordingSession.mock.invocationCallOrder[0]);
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
  expect(serviceRunning).toBe(false);
  store.appendRecordingPoints.mockResolvedValue(undefined);
  await act(async () => recorder.current!.savePartial());
  expect(store.appendRecordingPoints).toHaveBeenLastCalledWith(session.id, [stored(at(0))]);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
});

test('a slow finalization keeps Save and Discard serialized until the transaction settles', async () => {
  let finish!: () => void;
  store.getRecordingSession.mockResolvedValue(session);
  store.finishRecordingSession.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await mount();
  await act(async () => { void recorder.current!.savePartial(); });
  await wait(20_000); // Longer than the storage timeout.
  expect(recorder.current!.saving).toBe(true);
  expect(recorder.current!.saveMessage).toContain('Still saving');
  await act(async () => { await recorder.current!.discard(); });
  await act(async () => { await recorder.current!.savePartial(); });
  expect(store.discardRecordingSession).not.toHaveBeenCalled();
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(recorder.current!.saving).toBe(false);
  expect(recorder.current!.recovery).toBeNull();
  expect(recorder.current!.saveMessage).toBe('Activity saved on this device.');
  expect(store.discardRecordingSession).not.toHaveBeenCalled();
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
  expect(recorder.current!.recordingError).toContain('device storage');
  await act(async () => recorder.current!.discard());
  expect(store.discardRecordingSession).toHaveBeenCalledWith(session.id);
  expect(recorder.current!.canStart).toBe(true);
});

test('reopening the Recorder in the same process resumes without registering the task again', async () => {
  await start();
  await act(async () => { await deliver(at(0)); });
  await unmount();
  store.getRecordingSession.mockResolvedValue(session);
  store.getRecordingPoints.mockResolvedValue([stored(at(0))]);
  await mount();
  expect(recorder.current!.isRecording).toBe(true);
  expect(recorder.current!.notice).toBeNull();
  expect(recorder.current!.trackPoints).toHaveLength(1);
  expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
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

test('live track skips replayed fixes, follows GPS time and rejects every fix from before Start', async () => {
  await start();
  const early = at(-500);
  const cached = { ...sample, timestamp: session.startTime.getTime() - 5000 };
  const stale = { ...sample, timestamp: session.startTime.getTime() - 10 * 60_000 };
  await act(async () => { await deliver(sample, early, cached, stale); await deliver(sample); });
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

test('other platforms keep foreground-only recording through the same storage pipeline', async () => {
  platform.OS = 'ios';
  const remove = jest.fn();
  location.watchPositionAsync.mockResolvedValue({ remove });
  await start();
  expect(location.startLocationUpdatesAsync).not.toHaveBeenCalled();
  expect(recorder.current!.backgroundAccess).toBe('unavailable');
  expect(location.getBackgroundPermissionsAsync).not.toHaveBeenCalled();
  const [, onFix] = location.watchPositionAsync.mock.calls[0];
  await act(async () => { onFix(at(0)); onFix(at(1000, -8.601)); });
  expect(storedPoints()).toEqual([stored(at(0)), stored(at(1000, -8.601))]);
  expect(recorder.current!.trackPoints).toHaveLength(2);
  await act(async () => { recorder.current!.stop(); });
  await wait(0);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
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
