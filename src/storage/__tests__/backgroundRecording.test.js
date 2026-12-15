import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// End to end with real SQLite: the background location task stores fixes in the recording
// session, and an interrupted session is saved with every fix that reached storage.
let directory;
let mockPath;
let mockConnection;
function mockAdapter(connection) {
  return {
    execAsync: async (sql) => connection.exec(sql),
    runAsync: async (sql, ...args) => connection.prepare(sql).run(...args.flat()),
    getFirstAsync: async (sql, ...args) => connection.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql, ...args) => connection.prepare(sql).all(...args),
  };
}
async function mockOpenDatabase() {
  mockConnection = new DatabaseSync(mockPath);
  return {
    ...mockAdapter(mockConnection),
    withExclusiveTransactionAsync: async (work) => {
      const tx = new DatabaseSync(mockPath, { enableForeignKeyConstraints: false });
      try {
        tx.exec('BEGIN');
        await work(mockAdapter(tx));
        tx.exec('COMMIT');
      } catch (error) {
        tx.exec('ROLLBACK');
        throw error;
      } finally {
        tx.close();
      }
    },
  };
}
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: mockOpenDatabase }));
jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  startLocationUpdatesAsync: jest.fn(),
  stopLocationUpdatesAsync: jest.fn(),
  hasStartedLocationUpdatesAsync: jest.fn(),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));

const startTime = new Date('2026-12-15T10:00:00Z');
const fix = (seconds, latitude) => ({
  timestamp: startTime.getTime() + seconds * 1000,
  coords: { latitude, longitude: -8.6, altitude: null, accuracy: 3, altitudeAccuracy: null, heading: null, speed: null },
});
let sessions;
let task;
let location;
let executor;
let running;
const deliver = (...locations) => executor({ data: { locations }, error: null, executionInfo: {} });

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'trailos-background-'));
  mockPath = join(directory, 'trailos.db');
  jest.resetModules();
  require('react-native').Platform.OS = 'android';
  location = require('expo-location');
  running = false;
  location.startLocationUpdatesAsync.mockImplementation(async () => { running = true; });
  location.stopLocationUpdatesAsync.mockImplementation(async () => { running = false; });
  location.hasStartedLocationUpdatesAsync.mockImplementation(async () => running);
  sessions = require('../recordingSessions');
  task = require('../../features/recorder/backgroundLocation');
  [[, executor]] = require('expo-task-manager').defineTask.mock.calls;
});
afterEach(() => {
  mockConnection?.close();
  rmSync(directory, { recursive: true, force: true });
});

test('fixes stored before a task error are kept and saved in the partial activity', async () => {
  const session = await sessions.beginRecordingSession('hiking', startTime);
  await task.startLocationTask(session);
  await deliver(fix(-3, 40.9), fix(1, 41), fix(2, 41.0001)); // The cached fix predates Start.
  await deliver(fix(2, 41.0001), fix(3, 41.0002)); // A replayed fix is stored once.
  await executor({ data: {}, error: { code: 1, message: 'GPS unavailable' }, executionInfo: {} });
  expect(running).toBe(false);
  await deliver(fix(4, 41.0003)); // After the interruption: not collected.

  expect(await sessions.getRecordingPoints(session.id)).toHaveLength(3);
  await task.abandonLocationTask();
  await task.flushLocationTask(session.id);
  await sessions.finishRecordingSession(session.id);
  const activity = await require('../activities').getActivity(session.id);
  expect(activity.trackPoints.map((point) => point.latitude)).toEqual([41, 41.0001, 41.0002]);
  expect(activity.duration).toBe(3);
  expect(activity.distance).toBeGreaterThan(0);
});

test('Stop stores a batch delivered during the grace period before the activity is created', async () => {
  jest.useFakeTimers({ now: startTime.getTime() + 10_000, doNotFake: ['setImmediate', 'nextTick'] });
  try {
    const session = await sessions.beginRecordingSession('running', startTime);
    await task.startLocationTask(session);
    await deliver(fix(1, 41));
    const stopping = task.stopLocationTask(new Date(startTime.getTime() + 5000));
    await jest.advanceTimersByTimeAsync(500);
    await deliver(fix(4, 41.0001), fix(9, 41.0002)); // Scheduled before Stop; 9 s is after it.
    await jest.advanceTimersByTimeAsync(6000);
    await stopping;
    await task.flushLocationTask(session.id);
    await sessions.finishRecordingSession(session.id, new Date(startTime.getTime() + 5000));
    const activity = await require('../activities').getActivity(session.id);
    expect(activity.trackPoints.map((point) => point.latitude)).toEqual([41, 41.0001]);
    expect(activity.duration).toBe(5);
  } finally {
    jest.useRealTimers();
  }
});
