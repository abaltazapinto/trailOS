import { afterAll, beforeEach, expect, jest, test } from '@jest/globals';
import { DatabaseSync } from 'node:sqlite';

import { importFitFile, syncGarminActivities } from '../../integrations/garmin/importer';
import { findActivityId, getActivity, getDatabase, listActivitySummaries, saveCompletedActivity } from '../activities';

const mockDb = new DatabaseSync(':memory:');
const mockBatchSizes = [];
const mockFinalize = jest.fn();
const mockPrepare = jest.fn(async (sql) => {
  const statement = mockDb.prepare(sql);
  return {
    executeAsync: async (params) => {
      expect(params.length).toBeLessThanOrEqual(700);
      expect(sql.match(/\?/g)).toHaveLength(params.length);
      mockBatchSizes.push(params.length / 7);
      statement.run(...params);
    },
    finalizeAsync: mockFinalize,
  };
});
const mockTransaction = jest.fn(async (work) => {
  mockDb.exec('BEGIN');
  try {
    await work(mockAdapter);
    mockDb.exec('COMMIT');
  } catch (error) {
    mockDb.exec('ROLLBACK');
    throw error;
  }
});
const mockAdapter = {
  execAsync: async (sql) => mockDb.exec(sql),
  getFirstAsync: async (sql, ...args) => mockDb.prepare(sql).get(...args) ?? null,
  getAllAsync: async (sql, ...args) => mockDb.prepare(sql).all(...args),
  runAsync: async (sql, ...args) => {
    if (!sql.includes('INSERT INTO track_points')) return mockDb.prepare(sql).run(...args);
    const statement = await mockPrepare(sql);
    try { await statement.executeAsync(...args); }
    finally { await statement.finalizeAsync(); }
  },
  prepareAsync: mockPrepare,
  withExclusiveTransactionAsync: mockTransaction,
};
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: async () => mockAdapter }));
jest.mock('expo-file-system', () => ({
  File: class {
    async bytes() { return new Uint8Array([1]); }
    delete() {}
  },
}));
jest.mock('expo/fetch', () => ({}));
jest.mock('../../integrations/garmin/fitActivity', () => ({
  extractFitPayloads: (bytes) => [bytes],
  parseFitActivity: () => ({ activity: mockActivity(101), garminSport: 'running' }),
}));

function mockActivity(count) {
  const startTime = new Date('2026-01-01T10:00:00Z');
  return {
    source: 'garmin-fit', sport: 'running', startTime, endTime: new Date(+startTime + 300000),
    duration: 300, distance: 900, averageSpeed: 3, elevationGain: 0,
    trackPoints: Array.from({ length: count }, (_, i) => ({
      latitude: 41 + i / 10000, longitude: -8 - i / 10000,
      timestamp: i % 3 ? new Date(+startTime + i * 1000) : undefined,
      elevation: i % 4 === 1 ? undefined : i - 100,
      heartRate: i % 5 === 2 ? undefined : i % 100,
    })),
  };
}

beforeEach(async () => {
  await getDatabase();
  mockDb.exec('DELETE FROM activities');
  mockBatchSizes.length = 0;
  jest.clearAllMocks();
});
afterAll(() => mockDb.close());

test.each([
  [0, []], [1, [1]], [99, [99]], [100, [100]], [101, [100, 1]],
  [200, [100, 100]], [237, [100, 100, 37]],
])('saves %i ordered points in one transaction with bounded bindings', async (count, batches) => {
  const activity = mockActivity(count);
  const id = await saveCompletedActivity(activity);
  expect(mockTransaction).toHaveBeenCalledTimes(1);
  expect(mockBatchSizes).toEqual(batches);
  expect(mockPrepare).toHaveBeenCalledTimes(new Set(batches).size);
  expect(mockFinalize).toHaveBeenCalledTimes(mockPrepare.mock.calls.length);
  expect(await getActivity(id)).toEqual({ ...activity, id });
  const rows = mockDb.prepare('SELECT pointIndex FROM track_points ORDER BY pointIndex').all();
  expect(rows.map(row => row.pointIndex)).toEqual(activity.trackPoints.map((_, i) => i));
});

test.each([105, 225])('failure at point %i rolls back all batches and allows retry', async (index) => {
  const activity = mockActivity(237);
  mockDb.exec(`CREATE TRIGGER fail_write BEFORE INSERT ON track_points WHEN NEW.pointIndex = ${index}
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  try {
    await expect(saveCompletedActivity(activity)).rejects.toThrow('disk full');
    expect(mockFinalize).toHaveBeenCalledTimes(mockPrepare.mock.calls.length);
    expect(await findActivityId(activity.source, activity.startTime)).toBeNull();
    expect(mockDb.prepare('SELECT * FROM track_points').all()).toEqual([]);
  } finally {
    mockDb.exec('DROP TRIGGER fail_write');
  }
  const id = await saveCompletedActivity(activity);
  expect(await getActivity(id)).toEqual({ ...activity, id });
});

test.each(['file', 'sync'])('Garmin %s saves once and skips repeat imports across both paths', async (first) => {
  const activity = mockActivity(101);
  const api = {
    searchActivities: async () => [{ activityId: 1, beginTimestamp: +activity.startTime }],
    downloadActivityFile: jest.fn(async () => new Uint8Array([1])),
  };
  const file = () => importFitFile('file://test.fit', 'test.fit');
  const sync = async () => (await syncGarminActivities(api)).results;
  expect(await (first === 'file' ? file() : sync())).toMatchObject([{ status: 'imported', activity }]);
  expect(await file()).toMatchObject([{ status: 'skipped' }]);
  expect(await sync()).toMatchObject([{ status: 'skipped' }]);
  expect(api.downloadActivityFile).toHaveBeenCalledTimes(first === 'file' ? 0 : 1);
  expect(mockTransaction).toHaveBeenCalledTimes(1);
  expect(mockBatchSizes).toEqual([100, 1]);
  const rows = await listActivitySummaries();
  expect(rows).toHaveLength(1);
  expect(await getActivity(rows[0].id)).toEqual({ ...activity, id: rows[0].id });
});
