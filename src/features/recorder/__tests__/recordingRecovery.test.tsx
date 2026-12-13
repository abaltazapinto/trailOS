import { act, createRef, useImperativeHandle } from 'react';
import { AppState } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import * as Location from 'expo-location';

import * as storage from '../../../storage/recordingSessions';
import { useActivityRecorder } from '../useActivityRecorder';

jest.mock('expo-location', () => ({
  Accuracy: { High: 4 }, getForegroundPermissionsAsync: jest.fn(), watchPositionAsync: jest.fn(),
}));
jest.mock('../../../storage/recordingSessions', () => ({
  getRecordingSession: jest.fn(), beginRecordingSession: jest.fn(), appendRecordingPoints: jest.fn(),
  finishRecordingSession: jest.fn(), discardRecordingSession: jest.fn(),
}));

const location = jest.mocked(Location);
const store = jest.mocked(storage);
const session: storage.RecordingSession = { id: 'phone', startTime: new Date(), sport: 'hiking' };
const granted = { status: 'granted', granted: true, expires: 'never', canAskAgain: true } as const;
const remove = jest.fn();
const recorder = createRef<ReturnType<typeof useActivityRecorder>>();
let screen: ReactTestRenderer;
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
  timestamp: Date.now(),
  coords: { latitude: 41, longitude: -8.6, altitude: 20, accuracy: 3, altitudeAccuracy: 5, heading: null, speed: null },
};
beforeEach(() => {
  jest.clearAllMocks();
  location.getForegroundPermissionsAsync.mockResolvedValue(granted as Location.LocationPermissionResponse);
  location.watchPositionAsync.mockResolvedValue({ remove });
  store.getRecordingSession.mockResolvedValue(null);
  store.beginRecordingSession.mockResolvedValue(session);
  store.appendRecordingPoints.mockResolvedValue(undefined);
  store.finishRecordingSession.mockResolvedValue(undefined);
  store.discardRecordingSession.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => screen.unmount());
  jest.restoreAllMocks();
});

test('Stop drains the in-flight write once and ignores later callbacks', async () => {
  let complete!: () => void;
  store.appendRecordingPoints.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  await start();
  const [, point] = location.watchPositionAsync.mock.calls[0];
  await act(async () => {
    point(sample);
    point({ ...sample, timestamp: sample.timestamp + 1000 });
    recorder.current!.stop();
    recorder.current!.stop();
    point(sample);
  });
  expect(store.finishRecordingSession).not.toHaveBeenCalled();
  await act(async () => complete());
  expect(store.appendRecordingPoints).toHaveBeenCalledTimes(2);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, expect.any(Date));
  expect(recorder.current!.canStart).toBe(true);
});

test('watcher failure preserves fixes and offers a partial save', async () => {
  await start();
  const [, point, fail] = location.watchPositionAsync.mock.calls[0];
  await act(async () => point(sample));
  await act(async () => fail?.('GPS unavailable'));
  expect(recorder.current!.recordingError).toContain('GPS unavailable');
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.canStart).toBe(false);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(store.appendRecordingPoints).toHaveBeenCalledWith(session.id, [
    { latitude: 41, longitude: -8.6, elevation: 20, timestamp: new Date(sample.timestamp) },
  ]);
  await act(async () => recorder.current!.savePartial());
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, undefined);
});

test('a failed point write stays buffered until the user retries saving', async () => {
  store.appendRecordingPoints.mockRejectedValueOnce(new Error('database busy'));
  await start();
  await act(async () => location.watchPositionAsync.mock.calls[0][1](sample));
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.recordingError).toContain('store GPS points');
  await act(async () => recorder.current!.savePartial());
  expect(store.appendRecordingPoints.mock.calls[1]).toEqual(store.appendRecordingPoints.mock.calls[0]);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
});

test('a recovered session blocks Start until an explicit decision, including after a failed save', async () => {
  store.getRecordingSession.mockResolvedValue(session);
  store.finishRecordingSession.mockRejectedValueOnce(new Error('busy'));
  await mount();
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.canStart).toBe(false);
  expect(location.watchPositionAsync).not.toHaveBeenCalled();
  await act(async () => recorder.current!.savePartial());
  expect(recorder.current!.recovery).toEqual(session);
  await act(async () => recorder.current!.discard());
  expect(store.discardRecordingSession).toHaveBeenCalledWith(session.id);
  expect(recorder.current!.canStart).toBe(true);
});

test('losing foreground permission stops the watcher and retains the session', async () => {
  const events = jest.spyOn(AppState, 'addEventListener');
  await start();
  location.getForegroundPermissionsAsync.mockResolvedValue({ ...granted, granted: false } as Location.LocationPermissionResponse);
  const [, onChange] = events.mock.calls.find(([event]) => event === 'change')!;
  await act(async () => onChange('active'));
  expect(remove).toHaveBeenCalledTimes(1);
  expect(recorder.current!.recovery).toEqual(session);
  expect(recorder.current!.recordingError).toContain('permission');
  expect(store.discardRecordingSession).not.toHaveBeenCalled();
});

test('live metrics and queued writes skip replayed fixes and the track follows GPS time', async () => {
  await start();
  const [, point] = location.watchPositionAsync.mock.calls[0];
  const early = { ...sample, timestamp: sample.timestamp - 1000 };
  await act(async () => { point(sample); point(early); point(sample); });
  expect(recorder.current!.trackPoints.map((p) => p.timestamp?.getTime())).toEqual([early.timestamp, sample.timestamp]);
  expect(store.appendRecordingPoints.mock.calls.flatMap(([, batch]) => batch)).toHaveLength(2);
});

test('slow storage interrupts a burst with a bounded backlog and drains it before partial save', async () => {
  let complete!: () => void;
  store.appendRecordingPoints.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  await start();
  const [, point] = location.watchPositionAsync.mock.calls[0];
  await act(async () => {
    for (let i = 0; i < 100; i++) point({ ...sample, timestamp: sample.timestamp + i });
  });
  const accepted = recorder.current!.trackPoints.length;
  expect(accepted).toBeGreaterThan(1);
  expect(accepted).toBeLessThan(100);
  expect(store.appendRecordingPoints).toHaveBeenCalledTimes(1);
  expect(recorder.current!.recovery).toEqual(session);

  await act(async () => {
    recorder.current!.savePartial();
    await Promise.resolve();

    expect(store.finishRecordingSession).not.toHaveBeenCalled();

    complete();
  });
	expect(store.appendRecordingPoints.mock.calls.flatMap(([, batch]) => batch)).toHaveLength(accepted);
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, undefined);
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
