import type { StyleSpecification } from '@maplibre/maplibre-react-native';

import type { RouteCoordinate } from '../../domain/plannedRoute';
import { type Bounds, trackBounds } from '../../domain/trackBounds';

export const CATALOG_KEY = 'maps.outdoorCatalog';

export function catalogUrl(input: string): string | null {
  const value = input.trim();
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\?#@]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

interface Region {
  name: string;
  styleUrl: string;
  bounds: Bounds;
}

type Coverage = { kind: 'full'; region: Region } | { kind: 'partial' | 'missing' };

function isBounds(value: unknown): value is Bounds {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return false;
  const [west, south, east, north] = value;
  return -180 <= west && west < east && east <= 180 && -90 <= south && south < north && north <= 90;
}

// Clip each GPX leg to the rectangle, including crossings where neither vertex is inside.
function intersects(a: RouteCoordinate, b: RouteCoordinate, bounds: Bounds) {
  let start = 0;
  let end = 1;
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis];
    const low = bounds[axis] - a[axis];
    const high = bounds[axis + 2] - a[axis];
    if (delta === 0) {
      if (low > 0 || high < 0) return false;
    } else {
      start = Math.max(start, (delta > 0 ? low : high) / delta);
      end = Math.min(end, (delta > 0 ? high : low) / delta);
    }
  }
  return start <= end;
}

/** Catalog order resolves overlaps. A partial match never selects a style. */
export function matchRegion(catalog: unknown, url: string, segments: RouteCoordinate[][]): Coverage {
  if (!Array.isArray(catalog)) throw new Error('Invalid Outdoor catalog');
  const ids = new Set<string>();
  const regions: Region[] = catalog.map(entry => {
    if (!isBounds(entry?.bounds) || typeof entry.name !== 'string' || !entry.name.trim()
      || typeof entry.id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.id) || ids.has(entry.id)
      || typeof entry.style !== 'string' || !/^(\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*)+$/.test(entry.style)) {
      throw new Error('Invalid Outdoor region');
    }
    ids.add(entry.id);
    return { name: entry.name.trim(), bounds: entry.bounds, styleUrl: new URL(entry.style, url).href };
  });
  const route = trackBounds(segments);
  if (!route) return { kind: 'missing' };
  const region = regions.find(({ bounds: [w, s, e, n] }) =>
    w <= route[0] && s <= route[1] && e >= route[2] && n >= route[3]);
  if (region) return { kind: 'full', region };

  const partial = regions.some(({ bounds }) => {
    const [w, s, e, n] = bounds;
    if (w > route[2] || s > route[3] || e < route[0] || n < route[1]) return false;
    return segments.some(path => path.some((point, i) => intersects(path[i - 1] ?? point, point, bounds)));
  });
  return { kind: partial ? 'partial' : 'missing' };
}

async function readJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' });
  if (!response.ok || response.redirected || response.url !== url) throw new Error('Invalid map response');
  return response.json();
}

/** Check resource origins before native MapLibre can request tiles for the viewed area. */
export function checkStyle(input: unknown, catalog: string): StyleSpecification {
  const style = input as StyleSpecification;
  const prefix = new URL(catalog).origin + '/';
  const local = (value: unknown): value is string =>
    typeof value === 'string' && value.startsWith(prefix) && !/[\s\\?#@]/.test(value);
  if (style?.version !== 8 || !style.sources || typeof style.sources !== 'object'
    || Array.isArray(style.sources) || !Object.keys(style.sources).length
    || !Array.isArray(style.layers) || !style.layers.length
    || !local(style.glyphs) || !style.glyphs.includes('{range}') || !style.glyphs.includes('{fontstack}')
    || style.sprite !== undefined || 'imports' in style || 'font-faces' in style) {
    throw new Error('Invalid Outdoor style');
  }
  for (const [id, source] of Object.entries(style.sources)) {
    if (!source || typeof source !== 'object' || /^(route|isolated-)/.test(id)
      || ('url' in source && source.type !== 'image')) {
      throw new Error('Invalid Outdoor source');
    }
    switch (source.type) {
      case 'vector':
      case 'raster':
      case 'raster-dem':
        if (Array.isArray(source.tiles) && source.tiles.length && source.tiles.every(local)) continue;
        break;
      case 'geojson':
        if (local(source.data)) continue;
        break;
      case 'image':
        if (local(source.url)) continue;
        break;
    }
    throw new Error('Invalid Outdoor resource');
  }
  if (style.layers.some(layer => typeof layer?.id !== 'string' || /^(route|isolated-)/.test(layer.id))) {
    throw new Error('Invalid Outdoor layer ID');
  }
  return style;
}

export async function loadOutdoor(url: string, segments: RouteCoordinate[][], signal: AbortSignal) {
  const catalog = await readJson(url, signal);
  if (signal.aborted) throw new Error('Cancelled');
  const coverage = matchRegion(catalog, url, segments);
  if (coverage.kind !== 'full') return coverage;
  const { name, styleUrl } = coverage.region;
  const style = checkStyle(await readJson(styleUrl, signal), url);
  return { kind: 'outdoor' as const, name, style };
}
