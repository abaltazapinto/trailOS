import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, expect, jest, test } from '@jest/globals';

const mockDirectory = mkdtempSync(join(tmpdir(), 'trailos-routes-'));
let mockDatabase;
async function mockOpenDatabase(name) {
  const db = new DatabaseSync(join(mockDirectory, name));
  mockDatabase = db;
  return {
    execAsync: (sql) => db.exec(sql),
    getFirstAsync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    getAllAsync: (sql, ...args) => db.prepare(sql).all(...args),
    closeAsync: () => db.close(),
  };
}
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: mockOpenDatabase }));

afterAll(() => {
  mockDatabase?.close();
  rmSync(mockDirectory, { recursive: true, force: true });
});

test('upgrades an existing database, survives reopening and keeps planned geometry out of History', async () => {
  const activities = require('../activities');
  await activities.getDatabase();
  mockDatabase.exec(`
    DROP TABLE planned_routes;
    INSERT INTO activities(id, source, sport, startTime, endTime, duration, distance, averageSpeed)
    VALUES ('ride', 'phone-gps', 'cycling', '2026-01-01', '2026-01-02', 60, 300, 5);
  `);
  mockDatabase.close();
  jest.resetModules();
  const route = {
    name: 'Trail', fileName: 'trail.gpx', attribution: ['Author: Club'],
    segments: [[[1, 2], [3, 4]], [[5, 6], [7, 8]]],
  };
  const id = await require('../plannedRoutes').savePlannedRoute(route);
  mockDatabase.close();
  jest.resetModules();
  const { getPlannedRoute, listPlannedRoutes } = require('../plannedRoutes');
  expect(await listPlannedRoutes()).toEqual([{ id, name: 'Trail', fileName: 'trail.gpx' }]);
  expect(await getPlannedRoute(id)).toEqual({ ...route, id });
  expect(await getPlannedRoute('missing')).toBeNull();
  const history = await require('../activities').listActivitySummaries();
  expect(history.map((item) => item.id)).toEqual(['ride']);
  expect(mockDatabase.prepare('SELECT * FROM track_points').all()).toEqual([]);
});
