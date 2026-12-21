import * as SQLite from 'expo-sqlite';

import type { Activity, ActivitySource, ActivitySummary, GpsTrackPoint } from '../domain/activity';

let database: Promise<SQLite.SQLiteDatabase> | undefined;

async function openDatabase(): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync('trailos.db');
  try {
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY NOT NULL,
        source TEXT NOT NULL,
        sport TEXT NOT NULL CHECK (sport IN ('hiking', 'running', 'cycling')),
        startTime TEXT NOT NULL,
        endTime TEXT NOT NULL,
        duration REAL NOT NULL,
        distance REAL NOT NULL,
        averageSpeed REAL NOT NULL,
        elevationGain REAL
      );
      CREATE TABLE IF NOT EXISTS planned_routes (
        id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
        name TEXT NOT NULL,
        fileName TEXT NOT NULL,
        attribution TEXT NOT NULL,
        segments TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recording_sessions (
        slot INTEGER PRIMARY KEY CHECK (slot = 1),
        id TEXT UNIQUE NOT NULL DEFAULT (lower(hex(randomblob(16)))),
        sport TEXT NOT NULL CHECK (sport IN ('hiking', 'running', 'cycling')),
        startTime TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recording_points (
        sessionId TEXT NOT NULL REFERENCES recording_sessions(id) ON DELETE CASCADE,
        timestamp TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        elevation REAL,
        PRIMARY KEY (sessionId, timestamp, latitude, longitude)
      );
      CREATE TABLE IF NOT EXISTS track_points (
        activityId TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
        pointIndex INTEGER NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        timestamp TEXT,
        elevation REAL,
        heartRate REAL,
        PRIMARY KEY (activityId, pointIndex)
      );
    `);
    return db;
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}

export function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  database ??= openDatabase().catch((error) => {
    database = undefined;
    throw error;
  });
  return database;
}

// Seven parameters per point keeps a full batch at 700, below SQLite's legacy limit of 999.
const TRACK_POINT_BATCH_SIZE = 100;

function trackPointInsert(count: number): string {
  const values = Array(count).fill('(?, ?, ?, ?, ?, ?, ?)').join(', ');
  return `INSERT INTO track_points
    (activityId, pointIndex, latitude, longitude, timestamp, elevation, heartRate)
    VALUES ${values}`;
}

async function insertTrackPoints(transaction: SQLite.SQLiteDatabase, id: string, points: GpsTrackPoint[]) {
  const statement = points.length >= TRACK_POINT_BATCH_SIZE
    ? await transaction.prepareAsync(trackPointInsert(TRACK_POINT_BATCH_SIZE))
    : undefined;
  try {
    for (let start = 0; start < points.length; start += TRACK_POINT_BATCH_SIZE) {
      const end = Math.min(start + TRACK_POINT_BATCH_SIZE, points.length);
      const params: SQLite.SQLiteBindValue[] = [];
      for (let index = start; index < end; index++) {
        const point = points[index];
        params.push(
          id, index, point.latitude, point.longitude, point.timestamp?.toISOString() ?? null,
          point.elevation ?? null, point.heartRate ?? null,
        );
      }
      if (statement && end - start === TRACK_POINT_BATCH_SIZE) {
        await statement.executeAsync(params);
      } else {
        await transaction.runAsync(trackPointInsert(end - start), params);
      }
    }
  } finally {
    await statement?.finalizeAsync();
  }
}

/** Saves a completed activity atomically; dates are stored as ISO strings. */
export async function saveCompletedActivity(activity: Omit<Activity, 'id'>): Promise<string> {
  if (!activity.endTime) throw new Error('Only completed activities can be saved.');
  const endTime = activity.endTime.toISOString();
  const db = await getDatabase();
  let id = '';
  await db.withExclusiveTransactionAsync(async (transaction) => {
    const row = await transaction.getFirstAsync<{ id: string }>(
      'SELECT lower(hex(randomblob(16))) AS id',
    );
    if (!row) throw new Error('Could not create an activity ID.');
    id = row.id;
    await transaction.runAsync(
      `INSERT INTO activities
       (id, source, sport, startTime, endTime, duration, distance, averageSpeed, elevationGain)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, activity.source, activity.sport, activity.startTime.toISOString(), endTime,
      activity.duration, activity.distance, activity.averageSpeed, activity.elevationGain ?? null,
    );
    await insertTrackPoints(transaction, id, activity.trackPoints);
  });
  return id;
}

/** Finds an activity already stored from the same source and start time, e.g. a re-imported file. */
export async function findActivityId(source: ActivitySource, startTime: Date): Promise<string | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM activities WHERE source = ? AND startTime = ?',
    source, startTime.toISOString(),
  );
  return row?.id ?? null;
}

/** Start time of the most recent stored activity from a source, or null when there is none. */
export async function getLatestActivityStart(source: ActivitySource): Promise<Date | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ startTime: string | null }>(
    'SELECT MAX(startTime) AS startTime FROM activities WHERE source = ?', source,
  );
  return row?.startTime ? new Date(row.startTime) : null;
}

type ActivityRow = Omit<Activity, 'startTime' | 'endTime' | 'trackPoints' | 'elevationGain'> & {
  startTime: string;
  endTime: string;
  elevationGain: number | null;
};

function toActivitySummary(row: ActivityRow): ActivitySummary {
  return {
    ...row,
    startTime: new Date(row.startTime),
    endTime: new Date(row.endTime),
    elevationGain: row.elevationGain ?? undefined,
  };
}

export async function listActivitySummaries(): Promise<ActivitySummary[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<ActivityRow>(
    `SELECT id, source, sport, startTime, endTime, duration, distance, averageSpeed, elevationGain
     FROM activities ORDER BY startTime DESC, id ASC`,
  );
  return rows.map(toActivitySummary);
}

type TrackPointRow = Pick<GpsTrackPoint, 'latitude' | 'longitude'> & {
  timestamp: string | null;
  elevation: number | null;
  heartRate: number | null;
};

/** Reads persisted data from SQLite, preserving track order and optional values. */
export async function getActivity(id: string): Promise<Activity | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<ActivityRow>('SELECT * FROM activities WHERE id = ?', id);
  if (!row) return null;
  const points = await db.getAllAsync<TrackPointRow>(
    `SELECT latitude, longitude, timestamp, elevation, heartRate
     FROM track_points WHERE activityId = ? ORDER BY pointIndex`, id,
  );
  return {
    ...toActivitySummary(row),
    trackPoints: points.map((point) => ({
      latitude: point.latitude,
      longitude: point.longitude,
      timestamp: point.timestamp === null ? undefined : new Date(point.timestamp),
      elevation: point.elevation ?? undefined,
      heartRate: point.heartRate ?? undefined,
    })),
  };
}
