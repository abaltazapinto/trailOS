import { Camera, Map as NativeMap, NativeUserLocation } from '@maplibre/maplibre-react-native';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { act } from 'react';
import { Text } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import Preview from '../../../app/routes/[id]';
import Library from '../../../app/routes';
import { getPlannedRoute, listPlannedRoutes, savePlannedRoute } from '../../../storage/plannedRoutes';

jest.mock('expo-router', () => ({
  router: { navigate: jest.fn() }, useFocusEffect: jest.fn(), useLocalSearchParams: jest.fn(),
}));
jest.mock('@maplibre/maplibre-react-native', () => ({
  Map: 'MapLibreMap', Camera: 'Camera', NativeUserLocation: 'Puck', GeoJSONSource: 'Source', Layer: 'Layer',
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('../../../storage/plannedRoutes', () => ({
  getPlannedRoute: jest.fn(), listPlannedRoutes: jest.fn(), savePlannedRoute: jest.fn(),
}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-file-system', () => ({ File: jest.fn() }));

const summary = { id: 'plan', name: 'Serra', fileName: 'bike.gpx' };
const asset = { name: summary.fileName, uri: 'file:///cache/copy.gpx', lastModified: 1 };
const copy = { size: 512, text: jest.fn(), delete: jest.fn() };
const xml = `<gpx creator="Club"><trk><name>Serra</name>
  <trkseg><trkpt lat="41" lon="-8"/><trkpt lat="42" lon="-7"/></trkseg>
  <trkseg><trkpt lat="40" lon="-6"/></trkseg>
  <trkseg><trkpt lat="43" lon="-10"/><trkpt lat="42" lon="-9"/></trkseg>
</trk></gpx>`;
let screen: ReactTestRenderer;
let blurLibrary: (() => void) | void;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useLocalSearchParams).mockReturnValue({ id: summary.id });
  jest.mocked(listPlannedRoutes).mockResolvedValue([]);
  jest.mocked(savePlannedRoute).mockResolvedValue(summary.id);
  jest.mocked(getDocumentAsync).mockResolvedValue({ canceled: false, assets: [asset] });
  jest.mocked(File).mockImplementation(() => copy as unknown as File);
  copy.text.mockResolvedValue(xml);
});
afterEach(async () => {
  blurLibrary?.();
  blurLibrary = undefined;
  await act(async () => screen.unmount());
});

async function focusLibrary() {
  const [focus] = jest.mocked(useFocusEffect).mock.calls.at(-1)!;
  await act(async () => {
    blurLibrary?.();
    blurLibrary = focus();
  });
}

async function pickFile() {
  await act(async () => { screen = create(<Library />); });
  await focusLibrary();
  const pick = screen.root.findByProps({ accessibilityLabel: 'Import GPX' }).props.onPress;
  await act(async () => { await Promise.all([pick(), pick()]); });
}

test('imports once, previews independent segments and reopens from the refreshed library', async () => {
  await pickFile();
  expect(getDocumentAsync).toHaveBeenCalledTimes(1);
  expect(getDocumentAsync).toHaveBeenCalledWith(expect.objectContaining({ copyToCacheDirectory: true }));
  expect(File).toHaveBeenCalledWith(asset.uri);
  expect(copy.delete).toHaveBeenCalledTimes(1);
  expect(savePlannedRoute).toHaveBeenCalledTimes(1);
  expect(listPlannedRoutes).toHaveBeenCalledTimes(2);
  const [plan] = jest.mocked(savePlannedRoute).mock.calls[0];
  expect(plan).toMatchObject({ name: summary.name, fileName: asset.name });
  const destination = { pathname: '/routes/[id]', params: { id: summary.id } };
  expect(router.navigate).toHaveBeenCalledWith(destination);

  jest.mocked(listPlannedRoutes).mockResolvedValue([summary]);
  await focusLibrary();
  const card = screen.root.findAllByProps({ accessibilityRole: 'button' }).find((button) =>
    button.props.onPress && button.findAllByType(Text).some((text) => text.props.children === summary.name));
  card!.props.onPress();
  card!.props.onPress();
  expect(router.navigate).toHaveBeenCalledTimes(2);
  expect(router.navigate).toHaveBeenLastCalledWith(destination);

  jest.mocked(getPlannedRoute).mockResolvedValue({ ...plan, id: summary.id });
  await act(async () => screen.update(<Preview />));
  expect(getPlannedRoute).toHaveBeenCalledWith(summary.id);
  expect(screen.root.findByProps({ children: 'Creator: Club' })).toBeDefined();
  expect(screen.root.findByType(NativeMap).props.mapStyle).toBe('https://tiles.openfreemap.org/styles/dark');
  expect(screen.root.findByType(NativeMap).props.style).toMatchObject({ flex: 1 });
  expect(screen.root.findAllByType(NativeUserLocation)).toHaveLength(0);
  const camera = screen.root.findByType(Camera).props;
  expect(camera.trackUserLocation).toBeUndefined();
  expect(camera.initialViewState.bounds).toEqual([-10, 40, -6, 43]);
  const source = (id: string) => screen.root.findByProps({ id }).props.data;
  expect(source('route').geometry).toEqual({
    type: 'MultiLineString', coordinates: [[[-8, 41], [-7, 42]], [[-10, 43], [-9, 42]]],
  });
  expect(source('isolated-points').geometry).toEqual({ type: 'MultiPoint', coordinates: [[-6, 40]] });
  expect(source('route-markers').features).toMatchObject([
    { properties: { label: 'S' }, geometry: { coordinates: [-8, 41] } },
    { properties: { label: 'F' }, geometry: { coordinates: [-9, 42] } },
  ]);
});

test.each(['refocus', 'remount'])('refreshes after a pending save on %s without forcing navigation', async (mode) => {
  let finishSave!: (id: string) => void;
  jest.mocked(savePlannedRoute).mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
  await act(async () => { screen = create(<Library />); });
  await focusLibrary();
  await act(async () => { screen.root.findByProps({ accessibilityLabel: 'Import GPX' }).props.onPress(); });
  expect(savePlannedRoute).toHaveBeenCalledTimes(1);

  blurLibrary?.();
  blurLibrary = undefined;
  if (mode === 'remount') {
    await act(async () => screen.unmount());
    await act(async () => { screen = create(<Library />); });
  }
  // The refocus read can finish on either side of the post-save refresh.
  let finishRead!: () => void;
  const stale = new Promise<[]>((resolve) => { finishRead = () => resolve([]); });
  jest.mocked(listPlannedRoutes).mockReturnValueOnce(stale).mockResolvedValue([summary]);
  await focusLibrary();
  if (mode === 'refocus') await act(async () => finishRead());
  await act(async () => finishSave(summary.id));
  if (mode === 'remount') await act(async () => finishRead());
  expect(screen.root.findByProps({ children: summary.name })).toBeDefined();
  expect(router.navigate).not.toHaveBeenCalled();
});

test('cancelling the picker leaves the library unchanged', async () => {
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: true, assets: null });
  await pickFile();
  expect(File).not.toHaveBeenCalled();
  expect(savePlannedRoute).not.toHaveBeenCalled();
  expect(router.navigate).not.toHaveBeenCalled();
  expect(screen.root.findAllByProps({ accessibilityRole: 'alert' })).toHaveLength(0);
});

test.each([
  ['', /GPX/], ['<gpx/>', /No track/], ['<gpx><trk>', /Malformed/], [null, /Could not read/],
] as const)('reports an unreadable or invalid document (%s) and releases the copy', async (content, message) => {
  if (content === null) copy.text.mockRejectedValueOnce(new Error('read failed'));
  else copy.text.mockResolvedValueOnce(content);
  await pickFile();
  expect(copy.delete).toHaveBeenCalledTimes(1);
  expect(savePlannedRoute).not.toHaveBeenCalled();
  expect(router.navigate).not.toHaveBeenCalled();
  expect(screen.root.findByProps({ accessibilityRole: 'alert' }).props.children).toMatch(message);
});

test('limits oversized files before reading them', async () => {
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets: [{ ...asset, size: 20_000_000 }] });
  await pickFile();
  expect(copy.text).not.toHaveBeenCalled();
  expect(copy.delete).toHaveBeenCalledTimes(1);
  expect(screen.root.findByProps({ accessibilityRole: 'alert' }).props.children).toMatch(/16 MB/);
});

test('rejects point 200,001 across segments and routes without changing the library', async () => {
  const segment = `<trkseg>${'<trkpt lat="41" lon="-8"/>'.repeat(100_000)}</trkseg>`;
  copy.text.mockResolvedValueOnce(`<gpx><rte><rtept lat="42" lon="-9"/></rte><trk>${segment}${segment}</trk></gpx>`);
  jest.mocked(listPlannedRoutes).mockResolvedValue([summary]);
  await pickFile();
  expect(screen.root.findByProps({ accessibilityRole: 'alert' }).props.children).toMatch(/200,000 points.*split/i);
  expect(savePlannedRoute).not.toHaveBeenCalled();
  expect(router.navigate).not.toHaveBeenCalled();
  expect(screen.root.findByProps({ children: summary.name })).toBeDefined();
});

test('reports storage failure without opening a preview', async () => {
  jest.mocked(savePlannedRoute).mockRejectedValueOnce(new Error('SQLITE_FULL'));
  await pickFile();
  expect(router.navigate).not.toHaveBeenCalled();
  expect(screen.root.findByProps({ accessibilityRole: 'alert' }).props.children).toMatch(/storage/);
});

test('centres a single point with a combined marker and clears it when the ID changes', async () => {
  jest.mocked(getPlannedRoute).mockResolvedValueOnce({
    ...summary, attribution: [], segments: [[[-8, 41]]],
  }).mockResolvedValueOnce(null);
  await act(async () => { screen = create(<Preview />); });
  expect(screen.root.findByType(Camera).props.initialViewState.center).toEqual([-8, 41]);
  expect(screen.root.findAllByProps({ id: 'route' })).toHaveLength(0);
  expect(screen.root.findByProps({ id: 'route-markers' }).props.data.features).toMatchObject([
    { properties: { label: 'S/F' } },
  ]);
  jest.mocked(useLocalSearchParams).mockReturnValue({ id: 'missing' });
  await act(async () => screen.update(<Preview />));
  expect(screen.root.findAllByType(NativeMap)).toHaveLength(0);
  expect(screen.root.findByType(Text).props.children).toMatch(/not found/i);
});
