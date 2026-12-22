import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';

import catalog from '../../../../docs/examples/maps/regions.json';
import arouca from '../../../../docs/examples/maps/styles/arouca-freita.json';
import valongo from '../../../../docs/examples/maps/styles/valongo.json';
import type { RouteCoordinate } from '../../../domain/plannedRoute';
import { checkStyle, matchRegion } from '../outdoorProvider';

const url = 'https://maps.example.org/regions.json';

test.each([
  ['valongo', valongo, [-8.50, 41.19], 14],
  ['arouca-freita', arouca, [-8.24, 40.93], 12],
] as const)('matches and validates the %s tiled style', (id, style, point, maxzoom) => {
  const match = matchRegion(catalog, url, [[[...point]]]);
  expect(match).toMatchObject({ kind: 'full', region: { styleUrl: 'https://maps.example.org/styles/' + id + '.json' } });
  if (match.kind !== 'full') throw new Error('Expected full coverage');
  expect(validateStyleMin(checkStyle(style, url))).toEqual([]);
  const { osm, dem, lines } = style.sources;
  for (const source of [osm, dem, lines]) expect(source.bounds).toEqual(match.region.bounds);
  expect(osm).toMatchObject({ type: 'vector', minzoom: 10, maxzoom: 15 });
  expect(dem).toMatchObject({ type: 'raster-dem', tileSize: 512, encoding: 'terrarium', minzoom: 8, maxzoom });
  expect(lines).toMatchObject({ type: 'vector', minzoom: 11, maxzoom: 14 });
  expect(style.layers).toContainEqual(expect.objectContaining({ type: 'hillshade', source: 'dem' }));
  expect(style.layers.filter(l => l.source === 'lines').map(l => [l.id, l['source-layer']]))
    .toEqual([['minor', 'contour'], ['major', 'contour'], ['heights', 'contour']]);
  expect(JSON.stringify(style).match(/https?:\/\/[^/]+/g)?.every(host => host === 'https://maps.example.org')).toBe(true);
});

const cases: [string, RouteCoordinate[][], string][] = [
  ['boundary to boundary', [[[-8.6, 41.13], [-8.42, 41.25]]], 'full'],
  ['inside plus isolated point outside', [[[-8.5, 41.2]], [[-8.5, 41.3]]], 'partial'],
  ['regions cannot be stitched', [[[-8.5, 41.2]], [[-8.25, 40.9]]], 'partial'],
  ['crossing with both points outside', [[[-8.4, 41.2], [-8.7, 41.2]]], 'partial'],
  ['gaps between GPX segments', [[[-8.4, 41.2]], [[-8.7, 41.2]]], 'missing'],
  ['bounds overlap but line misses', [[[-8.7, 41.23], [-8.55, 41.4]]], 'missing'],
  ['no intersection', [[[-7, 41.2], [-7, 41.4]]], 'missing'],
  ['no coordinates', [], 'missing'],
];

test.each(cases)('checks GPX coverage for %s', (_, segments, expected) => {
  expect(matchRegion(catalog, url, segments).kind).toBe(expected);
});

test('rejects duplicate IDs even after the first match', () => {
  expect(() => matchRegion([catalog[0], catalog[0]], url, [[[-8.5, 41.2]]])).toThrow();
});

test.each([
  { sources: {} },
  { sprite: 'https://other.example.org/icons' },
  { sources: { osm: { type: 'vector', url: 'https://maps.example.org/tilejson' } } },
  { sources: { osm: { type: 'vector', tiles: ['https://maps.example.org.other.example.org/{z}/{x}/{y}'] } } },
  { sources: { dem: { type: 'raster-dem', tiles: ['http://maps.example.org/{z}/{x}/{y}'] } } },
  { sources: { names: { type: 'geojson', data: 'https://maps.example.org/data?token=value' } } },
  { layers: [{ id: 'route-line', type: 'background' }] },
])('blocks unsafe resources or conflicting overlay IDs %j', invalid => {
  expect(() => checkStyle({ ...valongo, ...invalid }, url)).toThrow();
});
