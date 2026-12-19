import type { PlannedRoute, PlannedRouteSummary } from '../domain/plannedRoute';
import { getDatabase } from './activities';

export async function savePlannedRoute(route: Omit<PlannedRoute, 'id'>): Promise<string> {
  const db = await getDatabase();
  // One row commits geometry and attribution together. List queries omit both payloads.
  const row = await db.getFirstAsync<{ id: string }>(
    'INSERT INTO planned_routes (name, fileName, attribution, segments) VALUES (?, ?, ?, ?) RETURNING id',
    route.name, route.fileName, JSON.stringify(route.attribution), JSON.stringify(route.segments),
  );
  if (!row) throw new Error('Could not save this planned route. Try importing it again.');
  return row.id;
}

export async function listPlannedRoutes(): Promise<PlannedRouteSummary[]> {
  const db = await getDatabase();
  return db.getAllAsync<PlannedRouteSummary>('SELECT id, name, fileName FROM planned_routes ORDER BY rowid DESC');
}

export async function getPlannedRoute(id: string): Promise<PlannedRoute | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<PlannedRouteSummary & { attribution: string; segments: string }>(
    'SELECT id, name, fileName, attribution, segments FROM planned_routes WHERE id = ?', id,
  );
  return row && { ...row, attribution: JSON.parse(row.attribution), segments: JSON.parse(row.segments) };
}
