import { Camera, Map as NativeMap, NativeUserLocation } from '@maplibre/maplibre-react-native';
import * as SecureStore from 'expo-secure-store';
import { act } from 'react';
import { TextInput } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import type { RouteCoordinate } from '../../../domain/plannedRoute';
import PreviewMap from '../PreviewMap';
import { CATALOG_KEY, catalogUrl, matchRegion } from '../outdoorProvider';

jest.mock('@maplibre/maplibre-react-native', () => ({
  Map: 'MapLibreMap', Camera: 'Camera', NativeUserLocation: 'Puck', GeoJSONSource: 'Source', Layer: 'Layer',
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));

const url = 'https://maps.example.org:8443/regions.json';
const small = { id: 'west', name: 'West', bounds: [-10, 40, -8, 41], style: '/west.json' };
const wide = { id: 'hills', name: 'Hills', bounds: [-10, 40, -6, 43], style: '/styles/hills.json' };
const styleUrl = 'https://maps.example.org:8443/styles/hills.json';
const style = {
  version: 8, glyphs: 'https://maps.example.org:8443/fonts/{fontstack}/{range}.pbf',
  sources: { osm: { type: 'vector', tiles: ['https://maps.example.org:8443/hills/{z}/{x}/{y}'] } },
  layers: [{ id: 'base', type: 'background' }],
};
const segments: RouteCoordinate[][] = [[[-10, 40], [-8, 41]], [[-6, 43]], [[-9, 41], [-8, 40]]];

test.each(['', 'http://maps.example.org', 'https://user:password@maps.example.org',
  'https://maps.example.org/?token=key', 'https://maps.example.org/#secret', 'https:///bad',
])('rejects unsafe catalog input %s', value => {
  expect(catalogUrl(value)).toBeNull();
});

test('uses catalog order for overlapping coverage and accepts points on the boundary', () => {
  expect(matchRegion([small, wide], url, [[[-10, 40]]])).toMatchObject({ region: { name: 'West' } });
  expect(matchRegion([wide, small], url, [[[-10, 40]]])).toMatchObject({ region: { name: 'Hills' } });
  expect(matchRegion([small], url, [[[-11, 40], [-9, 40]]]).kind).toBe('partial');
});

test.each([
  { style: '//external.example.org/style' }, { style: 'http://maps.example.org/style' },
  { id: 'Bad name' }, { style: '/a/../secret' }, { style: '/style?key=secret' }, { bounds: [20, 10, 5, 0] }, { bounds: [-180, -99, 180, 90] },
  { bounds: [-10, '40', -8, 41] }, { name: '' },
])('rejects invalid regions %j', invalid => {
  expect(() => matchRegion([{ ...small, ...invalid }], url, [[[-9, 40]]])).toThrow();
});

describe('saved GPX preview', () => {
  let screen: ReactTestRenderer;
  const response = (data: unknown, endpoint = url) => ({ ok: true, url: endpoint, json: async () => data } as Response);
  const map = () => screen.root.findByType(NativeMap).props;
  const alert = () => screen.root.findByProps({ accessibilityRole: 'alert' }).props.children;
  const press = async (label: string) => {
    await act(async () => { screen.root.findByProps({ accessibilityLabel: label }).props.onPress(); });
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(url);
    jest.spyOn(globalThis, 'fetch').mockImplementation(async endpoint =>
      endpoint === url ? response([small, wide]) : response(style, styleUrl));
    await act(async () => { screen = create(<PreviewMap segments={segments} />); });
  });
  afterEach(async () => {
    await act(async () => screen.unmount());
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test('only contacts Outdoor on selection, using all segments including isolated points', async () => {
    expect(map().mapStyle).toBe('https://tiles.openfreemap.org/styles/dark');
    expect(fetch).not.toHaveBeenCalled();
    expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
    const source = (id: string) => screen.root.findByProps({ id }).props.data;
    const geometry = [source('route'), source('isolated-points'), source('route-markers')];
    await press('Outdoor');
    expect(SecureStore.getItemAsync).toHaveBeenCalledWith(CATALOG_KEY);
    const options = { credentials: 'omit', redirect: 'error', signal: expect.anything() };
    expect(jest.mocked(fetch).mock.calls).toEqual([[url, options], [styleUrl, options]]);
    expect(map().mapStyle).toEqual(style);
    expect(map().attribution).toBe(true);
    expect(screen.root.findByType(Camera).props.initialViewState.bounds).toEqual(wide.bounds);
    expect(screen.root.findAllByType(NativeUserLocation)).toHaveLength(0);
    expect([source('route'), source('isolated-points'), source('route-markers')]).toEqual(geometry);
    const lateFailure = map().onDidFailLoadingMap;
    await press('Dark');
    await act(async () => lateFailure());
    expect(map().mapStyle).toBe('https://tiles.openfreemap.org/styles/dark');
  });

  test('first use requires a private HTTPS endpoint, allows replacing or forgetting it', async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(null);
    await press('Outdoor');
    const input = screen.root.findByType(TextInput);
    expect(input.props.secureTextEntry).toBe(true);
    await act(async () => input.props.onChangeText('http://maps.example.org/'));
    await press('Save and open Outdoor');
    expect(alert()).toMatch(/HTTPS/);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => input.props.onChangeText(url));
    await press('Save and open Outdoor');
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(CATALOG_KEY, url);
    expect(map().mapStyle).toEqual(style);
    await press('Server');
    expect(screen.root.findByType(TextInput).props.value).toBe('');
    await press('Forget server and use Dark');
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(CATALOG_KEY);
    expect(map().mapStyle).toBe('https://tiles.openfreemap.org/styles/dark');
  });

  test('failed or incomplete coverage keeps local GPX with no network style and permits retry', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(response([small])).mockRejectedValueOnce(new Error(url));
    await press('Outdoor');
    expect(alert().join('')).toMatch(/entire route/);
    expect(map().mapStyle.sources).toEqual({});
    expect(screen.root.findByProps({ id: 'route' }).props.data.geometry.type).toBe('MultiLineString');
    await press('Outdoor');
    expect(alert().join('')).not.toContain(url);
    expect(map().mapStyle.sources).toEqual({});
    await press('Outdoor');
    await act(async () => map().onDidFailLoadingMap());
    expect(alert().join('')).toMatch(/GPX only/);
    expect(map().mapStyle.sources).toEqual({});
    expect(screen.root.findAllByProps({ id: 'route-marker-labels' })).toHaveLength(0);
    expect(screen.root.findByProps({ id: 'route-markers' }).props.data.features).toHaveLength(2);
  });

  test('missing coverage only requests the catalog and distinguishes a route outside all regions', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(response([]));
    await press('Outdoor');
    expect(alert().join('')).toMatch(/outside all/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(map().mapStyle.sources).toEqual({});
  });

  test('rejects redirected JSON and external style dependencies without disclosing endpoints', async () => {
    const other = 'https://other.example.org';
    jest.mocked(fetch).mockResolvedValueOnce(response([wide], other))
      .mockResolvedValueOnce(response([wide]))
      .mockResolvedValueOnce(response({ ...style, glyphs: other + '/{fontstack}/{range}' }, styleUrl));
    for (let i = 0; i < 2; i++) {
      await press('Outdoor');
      expect(alert().join('')).not.toContain('example.org');
      expect(map().mapStyle.sources).toEqual({});
    }
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  test.each(['Dark', 'timeout'])('ignores a late response after %s', async mode => {
    jest.useFakeTimers();
    let finish!: (value: Response) => void;
    jest.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await press('Outdoor');
    if (mode === 'Dark') await press('Dark');
    await act(async () => { jest.advanceTimersByTime(15000); });
    expect(jest.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => finish(response([wide])));
    if (mode === 'Dark') expect(map().mapStyle).toBe('https://tiles.openfreemap.org/styles/dark');
    else expect(alert().join('')).toMatch(/timed out/);
  });
});
