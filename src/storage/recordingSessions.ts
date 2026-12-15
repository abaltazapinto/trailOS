import type { GpsTrackPoint, Sport } from '../domain/activity';
import {
  calculateAverageSpeed, calculateDuration, calculateElevationGain, calculateTrackDistance,
} from '../domain/activityMetrics';
import { getDatabase } from './activities';

export interface RecordingSession {
  id: string;
  sport: Sport;
  startTime: Date;
}

export type RecordingPoint = GpsTrackPoint & { timestamp: Date };
type SessionRow = Omit<RecordingSession, 'startTime'> & { startTime: string };

export async function getRecordingSession(): Promise<RecordingSession | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<Omit<SessionRow, 'sport'> & { sport: string }>(
    'SELECT id, sport, startTime FROM recording_sessions WHERE slot = 1',
  );
  if (!row) return null;

  if (!isSport(row.sport)) {
    throw new Error('Stored recording has an unsupported sport.');
  }

  return {
    id: row.id,
    sport: row.sport,
    startTime: new Date(row.startTime),
  };
}

function isSport(value: string): value is Sport {
  return value === 'hiking' || value === 'running' || value === 'cycling';
}

export async function beginRecordingSession(sport: Sport, startTime: Date): Promise<RecordingSession> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ id: string }>(
    'INSERT INTO recording_sessions (slot, sport, startTime) VALUES (1, ?, ?) RETURNING id',
    sport, startTime.toISOString(),
  );
  if (!row) throw new Error('Could not create recording session.');
  return { id: row.id, sport, startTime };
}

/** A batch is one atomic statement. Replaying a GPS fix keeps the original sample. */
export async function appendRecordingPoints(id: string, points: readonly RecordingPoint[]) {
  if (!points.length) return;
  const db = await getDatabase();
  await db.runAsync(
    `INSERT INTO recording_points (sessionId, timestamp, latitude, longitude, elevation)
     VALUES ${points.map(() => '(?, ?, ?, ?, ?)').join(', ')}
     ON CONFLICT(sessionId, timestamp, latitude, longitude) DO NOTHING`,
    points.flatMap((p) => [id, p.timestamp.toISOString(), p.latitude, p.longitude, p.elevation ?? null]),
  );
}

/** Stored fixes of an unfinished recording, in GPS time order. */
export async function getRecordingPoints(id: string): Promise<RecordingPoint[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{
    latitude: number; longitude: number; timestamp: string; elevation: number | null;
  }>('SELECT latitude, longitude, timestamp, elevation FROM recording_points WHERE sessionId = ? ORDER BY timestamp, rowid', id);
  return rows.map((row) => ({
    latitude: row.latitude,
    longitude: row.longitude,
    timestamp: new Date(row.timestamp),
    elevation: row.elevation ?? undefined,
  }));
}

export async function discardRecordingSession(id: string) {
  const db = await getDatabase();
  // Foreign keys and cascading deletes are enabled on this connection.
  await db.runAsync('DELETE FROM recording_sessions WHERE id = ?', id);
}

export async function finishRecordingSession(id: string, stoppedAt?: Date) {
  const db = await getDatabase();
  await db.withExclusiveTransactionAsync(async (tx) => {
    const session = await tx.getFirstAsync<SessionRow>(
      'SELECT id, sport, startTime FROM recording_sessions WHERE id = ?', id,
    );
    if (!session) {
      // A retry after a successful commit is already complete.
      if (await tx.getFirstAsync('SELECT id FROM activities WHERE id = ?', id)) return;
      throw new Error('Recording session no longer exists.');
    }

    const rows = await tx.getAllAsync<{
      latitude: number; longitude: number; timestamp: string; elevation: number | null;
    }>('SELECT latitude, longitude, timestamp, elevation FROM recording_points WHERE sessionId = ? ORDER BY timestamp, rowid', id);
    const points = rows.map((row) => ({ ...row, timestamp: new Date(row.timestamp), elevation: row.elevation ?? undefined }));
    const start = new Date(session.startTime);
    const lastFix = points.at(-1)?.timestamp ?? start;
    const end = new Date(Math.max(start.getTime(), lastFix.getTime(), stoppedAt?.getTime() ?? 0));
    const duration = calculateDuration(start, end);
    const distance = calculateTrackDistance(points);
    await tx.runAsync(
      `INSERT INTO activities (id, source, sport, startTime, endTime, duration, distance, averageSpeed, elevationGain)
       VALUES (?, 'phone-gps', ?, ?, ?, ?, ?, ?, ?)`,
      id, session.sport, session.startTime, end.toISOString(), duration, distance,
      calculateAverageSpeed(distance, duration), calculateElevationGain(points) ?? null,
    );
    await tx.runAsync(
      `INSERT INTO track_points (activityId, pointIndex, latitude, longitude, timestamp, elevation)
       SELECT sessionId, ROW_NUMBER() OVER (ORDER BY timestamp, rowid) - 1, latitude, longitude, timestamp, elevation
       FROM recording_points WHERE sessionId = ?`, id,
    );
    // The exclusive transaction uses a separate connection with its own FK settings.
    await tx.runAsync('DELETE FROM recording_points WHERE sessionId = ?', id);
    await tx.runAsync('DELETE FROM recording_sessions WHERE id = ?', id);
  });
}
