import type { RouteCoordinate } from './plannedRoute';

export type Bounds = [west: number, south: number, east: number, north: number];

/** Bounds of the finite coordinates in one pass; null when there are none. */
export function trackBounds(segments: RouteCoordinate[][]): Bounds | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const segment of segments) {
    for (const [longitude, latitude] of segment) {
      if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
      west = Math.min(west, longitude);
      east = Math.max(east, longitude);
      south = Math.min(south, latitude);
      north = Math.max(north, latitude);
    }
  }
  return west <= east ? [west, south, east, north] : null;
}
