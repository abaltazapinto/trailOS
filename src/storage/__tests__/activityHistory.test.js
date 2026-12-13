import { DatabaseSync } from 'node:sqlite';
import { afterAll, expect, jest, test } from '@jest/globals';

import { listActivitySummaries } from '../activities';

const mockDatabase = new DatabaseSync(':memory:');
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => ({
    execAsync: (sql) => mockDatabase.exec(sql),
    getAllAsync: (sql) => mockDatabase.prepare(sql).all(),
  }),
}));

afterAll(() => mockDatabase.close());

test('reads only activity summaries, newest first, and restores dates and optional elevation', async () => {
  expect(await listActivitySummaries()).toEqual([]);
  // Any attempt to read GPS samples in the history query must fail this test.
  mockDatabase.exec('DROP TABLE track_points');
  const insert = mockDatabase.prepare(
    `INSERT INTO activities
     (id, source, sport, startTime, endTime, duration, distance, averageSpeed, elevationGain)
     VALUES (?, ?, ?, ?, ?, 600, 1200, 2, ?)`,
  );
  const older = '2026-10-01T10:00:00.000Z';
  const newer = '2026-10-01T10:30:00.000Z';
  const finish = '2026-10-01T10:40:00.000Z';
  insert.run('first', 'phone-gps', 'running', older, '2026-10-01T10:10:00.000Z', null);
  insert.run('second', 'garmin-fit', 'cycling', newer, finish, 0);

  const [garmin, phone] = await listActivitySummaries();
  expect(garmin).toEqual({
    id: 'second', source: 'garmin-fit', sport: 'cycling', startTime: new Date(newer),
    endTime: new Date(finish), duration: 600, distance: 1200, averageSpeed: 2, elevationGain: 0,
  });
  expect(phone).toMatchObject({ id: 'first', source: 'phone-gps', startTime: new Date(older) });
  expect(phone.elevationGain).toBeUndefined();
  expect(phone).not.toHaveProperty('trackPoints');
});
