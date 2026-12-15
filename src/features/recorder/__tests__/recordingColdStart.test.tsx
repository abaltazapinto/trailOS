/* eslint-disable @typescript-eslint/no-require-imports -- each test reloads modules to simulate a new process. */
import type * as LocationModule from 'expo-location';
import type * as ReactModule from 'react';
import type * as Renderer from 'react-test-renderer';

import type * as Storage from '../../../storage/recordingSessions';
import type * as Task from '../backgroundLocation';
import type * as Hook from '../useActivityRecorder';

// Every test starts from freshly evaluated modules, as when Android starts a new trailOS process:
// the task is defined by the entry import and no Recorder is attached yet.
jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: jest.fn(),
  getBackgroundPermissionsAsync: jest.fn(),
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

type Executor = (body: { data: unknown; error: { code: number; message: string } | null; executionInfo: object }) => Promise<unknown>;
const session: Storage.RecordingSession = { id: 'walk', startTime: new Date('2026-12-15T10:00:00Z'), sport: 'hiking' };
const granted = { status: 'granted', granted: true, expires: 'never', canAskAgain: true };
const fix = (offset: number) => ({
  timestamp: session.startTime.getTime() + offset,
  coords: { latitude: 41, longitude: -8.6 - offset / 1e6, altitude: 20, accuracy: 3, altitudeAccuracy: 5, heading: null, speed: null },
});
const stored = (offset: number): Storage.RecordingPoint => {
  const { coords, timestamp } = fix(offset);
  return { latitude: coords.latitude, longitude: coords.longitude, elevation: coords.altitude, timestamp: new Date(timestamp) };
};

let react: typeof ReactModule;
let renderer: typeof Renderer;
let location: jest.Mocked<typeof LocationModule>;
let store: jest.Mocked<typeof Storage>;
let task: typeof Task;
let executor: Executor;
let recorder: ReturnType<typeof Hook.useActivityRecorder>;
let screen: Renderer.ReactTestRenderer | undefined;
let serviceRunning: boolean;

const act = (work: () => Promise<unknown> | void) => react.act(async () => { await work(); });
const deliver = (...offsets: number[]) =>
  executor({ data: { locations: offsets.map(fix) }, error: null, executionInfo: { eventId: '1', taskName: task.LOCATION_TASK } });
const failTask = (message: string) =>
  executor({ data: {}, error: { code: 1, message }, executionInfo: { eventId: '2', taskName: task.LOCATION_TASK } });

async function mount() {
  const { useActivityRecorder } = require('../useActivityRecorder') as typeof Hook;
  function Recorder() {
    recorder = useActivityRecorder();
    return null;
  }
  await act(() => { screen = renderer.create(react.createElement(Recorder)); });
}

beforeEach(() => {
  jest.resetModules();
  jest.useFakeTimers({ now: session.startTime.getTime() + 60_000 });
  react = require('react');
  renderer = require('react-test-renderer');
  (require('react-native').Platform as { OS: string }).OS = 'android';
  location = require('expo-location');
  store = require('../../../storage/recordingSessions');
  task = require('../backgroundLocation'); // As imported by /index.ts at launch.
  [[, executor]] = jest.mocked(require('expo-task-manager').defineTask).mock.calls as [[string, Executor]];

  serviceRunning = true;
  location.getForegroundPermissionsAsync.mockResolvedValue(granted as LocationModule.LocationPermissionResponse);
  location.getBackgroundPermissionsAsync.mockResolvedValue(granted as LocationModule.LocationPermissionResponse);
  location.hasServicesEnabledAsync.mockResolvedValue(true);
  location.startLocationUpdatesAsync.mockImplementation(async () => { serviceRunning = true; });
  location.stopLocationUpdatesAsync.mockImplementation(async () => { serviceRunning = false; });
  location.hasStartedLocationUpdatesAsync.mockImplementation(async () => serviceRunning);
  store.getRecordingSession.mockResolvedValue(session);
  store.getRecordingPoints.mockResolvedValue([]);
  store.appendRecordingPoints.mockResolvedValue(undefined);
  store.finishRecordingSession.mockResolvedValue(undefined);
  store.discardRecordingSession.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (screen) await act(() => screen!.unmount());
  screen = undefined;
  jest.useRealTimers();
});

test('without a Recorder, fixes go to the session stored in SQLite', async () => {
  await act(() => deliver(1000, 2000));
  expect(store.getRecordingSession).toHaveBeenCalled();
  expect(store.appendRecordingPoints).toHaveBeenCalledWith(session.id, [stored(1000), stored(2000)]);
});

test('a task error with the Recorder closed stops the service and is reported on the next launch', async () => {
  await act(() => deliver(1000));
  await act(() => failTask('Location provider lost'));
  expect(serviceRunning).toBe(false);
  await act(() => deliver(2000)); // Nothing is collected after the interruption.
  expect(store.appendRecordingPoints).toHaveBeenCalledTimes(1);
  await mount();
  expect(recorder.isRecording).toBe(false);
  expect(recorder.recovery).toEqual(session);
  expect(recorder.recordingError).toContain('Location provider lost');
  await act(() => recorder.savePartial());
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, undefined);
});

test('a storage failure with the Recorder closed stops the service; buffered fixes save on retry', async () => {
  store.appendRecordingPoints.mockRejectedValue(new Error('database busy'));
  await act(async () => {
    const batch = deliver(1000);
    await jest.advanceTimersByTimeAsync(5000);
    await batch;
  });
  expect(store.appendRecordingPoints).toHaveBeenCalledTimes(3);
  expect(serviceRunning).toBe(false);
  await mount();
  expect(recorder.recovery).toEqual(session);
  expect(recorder.recordingError).toBe(task.STORAGE_FAILURE_MESSAGE);
  store.appendRecordingPoints.mockResolvedValue(undefined);
  await act(() => recorder.savePartial());
  expect(store.appendRecordingPoints).toHaveBeenLastCalledWith(session.id, [stored(1000)]);
  expect(store.finishRecordingSession).toHaveBeenCalledTimes(1);
});

test('a registered service is registered again on reopen rather than assumed healthy', async () => {
  store.getRecordingPoints.mockResolvedValue([stored(1000), stored(2000)]);
  await mount();
  expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  expect(location.startLocationUpdatesAsync.mock.calls[0][0]).toBe(task.LOCATION_TASK);
  expect(recorder.isRecording).toBe(true);
  expect(recorder.recovery).toBeNull();
  expect(recorder.notice).toContain('restarted');
  expect(recorder.trackPoints).toHaveLength(2);
  // A fix already stored and delivered again is counted once.
  await act(() => deliver(2000, 3000));
  expect(recorder.trackPoints).toHaveLength(3);
  await act(() => { recorder.stop(); });
  await act(() => jest.advanceTimersByTimeAsync(6000));
  expect(store.finishRecordingSession).toHaveBeenCalledWith(session.id, expect.any(Date));
  expect(serviceRunning).toBe(false);
});

test('a registered service that cannot be restarted becomes an interrupted recording', async () => {
  location.startLocationUpdatesAsync.mockRejectedValueOnce(new Error('ForegroundServiceStartNotAllowed'));
  await mount();
  expect(recorder.isRecording).toBe(false);
  expect(recorder.recovery).toEqual(session);
  expect(recorder.recordingError).toContain('could not be resumed');
  expect(serviceRunning).toBe(false);
});

test('a session whose service is gone opens as an interrupted recording', async () => {
  serviceRunning = false;
  await mount();
  expect(recorder.isRecording).toBe(false);
  expect(recorder.recovery).toEqual(session);
  expect(location.startLocationUpdatesAsync).not.toHaveBeenCalled();
});

test('an orphaned service without a session is stopped on launch and by its next delivery', async () => {
  store.getRecordingSession.mockResolvedValue(null);
  await act(() => deliver(1000));
  expect(serviceRunning).toBe(false);
  expect(store.appendRecordingPoints).not.toHaveBeenCalled();
  serviceRunning = true;
  await mount();
  expect(serviceRunning).toBe(false);
  expect(recorder.canStart).toBe(true);
});
