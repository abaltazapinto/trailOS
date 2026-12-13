import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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

const startTime = new Date('2026-10-01T10:00:00Z');
const fix = (seconds, latitude) => ({
  latitude, longitude: -8.6, timestamp: new Date(startTime.getTime() + seconds * 1000),
});
let sessions;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'trailos-recording-'));
  mockPath = join(directory, 'trailos.db');
  jest.resetModules();
  sessions = require('../recordingSessions');
});
afterEach(() => {
  mockConnection?.close();
  rmSync(directory, { recursive: true, force: true });
});

test('reopens durable progress and finalizes an ordered partial track only once', async () => {
  const session = await sessions.beginRecordingSession('running', startTime);
  const early = fix(1, 41);
  const late = fix(8, 41.0001);
  await sessions.appendRecordingPoints(session.id, [late, early]);
  await sessions.appendRecordingPoints(session.id, [early]);
  await expect(sessions.beginRecordingSession('hiking', startTime)).rejects.toThrow();
  expect(await require('../activities').listActivitySummaries()).toEqual([]);

  mockConnection.close();
  jest.resetModules();
  sessions = require('../recordingSessions');
  expect(await sessions.getRecordingSession()).toEqual(session);
  await sessions.finishRecordingSession(session.id);
  await sessions.finishRecordingSession(session.id);
  const { getActivity, listActivitySummaries } = require('../activities');
  expect(await listActivitySummaries()).toHaveLength(1);
  const result = await getActivity(session.id);
  expect(result).toMatchObject({
    source: 'phone-gps', sport: 'running', startTime, endTime: late.timestamp,
    duration: 8, trackPoints: [early, late],
  });
  expect(result.distance).toBeGreaterThan(0);
  expect(result.averageSpeed).toBeCloseTo(result.distance / 8);
  expect(await sessions.getRecordingSession()).toBeNull();
  expect(mockConnection.prepare('SELECT * FROM recording_points').all()).toEqual([]);
});

test('normal Stop uses stop time, including for a session without a fix', async () => {
  const { id } = await sessions.beginRecordingSession('cycling', startTime);
  const endTime = fix(5, 41).timestamp;
  await sessions.finishRecordingSession(id, endTime);
  expect(await require('../activities').getActivity(id)).toMatchObject({
    endTime, duration: 5, distance: 0, averageSpeed: 0, trackPoints: [],
  });
});

test('discard removes only the chosen session and rejects late fixes', async () => {
  const { id } = await sessions.beginRecordingSession('hiking', startTime);
  await sessions.appendRecordingPoints(id, [fix(1, 41)]);
  await sessions.discardRecordingSession(id);
  const next = await sessions.beginRecordingSession('running', startTime);
  await sessions.discardRecordingSession(id);
  await expect(sessions.appendRecordingPoints(id, [fix(2, 42)])).rejects.toThrow();
  expect(await sessions.getRecordingSession()).toEqual(next);
  expect(mockConnection.prepare('SELECT * FROM recording_points').all()).toEqual([]);
  expect(await require('../activities').listActivitySummaries()).toEqual([]);
});

test('rejects unsupported persisted sports during recovery', async () => {
  const { id } = await sessions.beginRecordingSession('running', startTime);
  mockConnection.exec("PRAGMA ignore_check_constraints = ON");
  mockConnection.prepare('UPDATE recording_sessions SET sport = ? WHERE id = ?').run('swimming', id);
  mockConnection.exec("PRAGMA ignore_check_constraints = OFF");
  await expect(sessions.getRecordingSession()).rejects.toThrow('unsupported sport');
});

test('failed writes and failed finalization preserve the session for retry', async () => {
  const { id } = await sessions.beginRecordingSession('cycling', startTime);
  await sessions.appendRecordingPoints(id, [fix(1, 41)]);
  mockConnection.exec(`CREATE TRIGGER fail_write BEFORE INSERT ON recording_points
    WHEN NEW.latitude = 43 BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  const batch = [fix(2, 42), fix(3, 43)];
  await expect(sessions.appendRecordingPoints(id, batch)).rejects.toThrow('disk full');
  expect(mockConnection.prepare('SELECT * FROM recording_points').all()).toHaveLength(1);
  mockConnection.exec('DROP TRIGGER fail_write');
  await sessions.appendRecordingPoints(id, batch);

  mockConnection.exec(`CREATE TRIGGER fail_finish BEFORE INSERT ON track_points
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  await expect(sessions.finishRecordingSession(id)).rejects.toThrow('disk full');
  expect(await require('../activities').listActivitySummaries()).toEqual([]);
  expect((await sessions.getRecordingSession()).id).toBe(id);
  mockConnection.exec('DROP TRIGGER fail_finish');
  await sessions.finishRecordingSession(id, fix(5, 41).timestamp);
  expect(await require('../activities').getActivity(id)).toMatchObject({
    duration: 5, trackPoints: [fix(1, 41), ...batch],
  });
});
