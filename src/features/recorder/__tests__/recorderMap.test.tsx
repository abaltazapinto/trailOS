import { Camera, GeoJSONSource, Map as NativeMap, NativeUserLocation } from '@maplibre/maplibre-react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { act } from 'react';
import { Platform, Text } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import RouteMap from '../../../components/RouteMap';
import * as storage from '../../../storage/recordingSessions';
import RecorderScreen from '../RecorderScreen';

jest.mock('@maplibre/maplibre-react-native', () => ({
  Map: 'MapLibreMap', Camera: 'Camera', NativeUserLocation: 'Puck', GeoJSONSource: 'Source', Layer: 'Layer',
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-location', () => ({
  Accuracy: { High: 4 }, getForegroundPermissionsAsync: jest.fn(), getBackgroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(), startLocationUpdatesAsync: jest.fn(), hasStartedLocationUpdatesAsync: jest.fn(),
  watchPositionAsync: jest.fn(),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('../../../storage/recordingSessions', () => ({
  getRecordingSession: jest.fn(), beginRecordingSession: jest.fn(), appendRecordingPoints: jest.fn(),
  getRecordingPoints: jest.fn(),
}));

const granted = { status: 'granted', granted: true, expires: 'never', canAskAgain: true } as const;
const [[taskName, deliver]] = jest.mocked(TaskManager.defineTask).mock.calls;
let screen: ReactTestRenderer;
const map = () => screen.root.findByType(NativeMap);
const camera = () => screen.root.findByType(Camera);
const button = (label: string) => screen.root.findByProps({ accessibilityRole: 'button', accessibilityLabel: label });
const regionChange = (userInteraction: boolean) => map().props.onRegionWillChange({ nativeEvent: { userInteraction } });

beforeEach(() => {
  jest.clearAllMocks();
  (Platform as { OS: string }).OS = 'android';
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(granted as Location.LocationPermissionResponse);
  jest.mocked(Location.getBackgroundPermissionsAsync).mockResolvedValue(granted as Location.LocationPermissionResponse);
  jest.mocked(Location.hasServicesEnabledAsync).mockResolvedValue(true);
  jest.mocked(Location.startLocationUpdatesAsync).mockResolvedValue(undefined);
  jest.mocked(Location.hasStartedLocationUpdatesAsync).mockResolvedValue(false);
  jest.mocked(storage.getRecordingPoints).mockResolvedValue([]);
  jest.mocked(storage.getRecordingSession).mockResolvedValue(null);
  jest.mocked(storage.beginRecordingSession).mockResolvedValue({ id: 'walk', sport: 'hiking', startTime: new Date() });
  jest.mocked(storage.appendRecordingPoints).mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => screen.unmount());
  (Platform as { OS: string }).OS = 'ios';
});

test('only a manual camera change leaves follow, and Recenter restores it before the first fix', async () => {
  await act(async () => { screen = create(<RecorderScreen />); });
  expect(map().props).toMatchObject({ dragPan: true, touchZoom: true, mapStyle: 'https://tiles.openfreemap.org/styles/dark' });
  expect(camera().props.trackUserLocation).toBe('default');
  await act(async () => {
    regionChange(true); // Native camera animation without a touch.
    map().props.onTouchStart();
    regionChange(false);
    map().props.onTouchCancel();
    regionChange(true);
  });
  expect(camera().props.trackUserLocation).toBe('default');
  await act(async () => {
    map().props.onTouchStart();
    regionChange(true);
    map().props.onTouchEnd({ nativeEvent: { touches: [] } });
  });
  expect(camera().props.trackUserLocation).toBeUndefined();
  expect(screen.root.findAllByType(NativeUserLocation)).toHaveLength(1);
  await act(async () => button('Recenter map').props.onPress());
  await act(async () => regionChange(true));
  expect(camera().props.trackUserLocation).toBe('default');
  expect(Location.watchPositionAsync).not.toHaveBeenCalled();
});

test('starting in Explore retains the viewport, draws new fixes and keeps one recording task across mode changes', async () => {
  await act(async () => { screen = create(<RecorderScreen />); });
  const idleMap = map();
  await act(async () => {
    map().props.onTouchStart();
    regionChange(true);
    map().props.onTouchEnd({ nativeEvent: { touches: [] } });
  });
  await act(async () => button('Start activity').props.onPress());
  expect(map()).toBe(idleMap);
  const [, options] = jest.mocked(Location.startLocationUpdatesAsync).mock.calls[0];
  expect(options?.accuracy).toBe(Location.Accuracy.High);
  const coords = { latitude: 41, longitude: -8.6, altitude: 20, accuracy: 3, altitudeAccuracy: 5, heading: null, speed: null };
  const now = Date.now();
  await act(async () => {
    await deliver({
      data: { locations: [{ timestamp: now + 1000, coords }, { timestamp: now + 2000, coords: { ...coords, longitude: -8.61 } }] },
      error: null, executionInfo: { eventId: '1', taskName, appState: 'active' },
    });
  });
  expect(camera().props.trackUserLocation).toBeUndefined();
  expect(screen.root.findByType(GeoJSONSource).props.data.geometry.coordinates).toEqual([[-8.6, 41], [-8.61, 41]]);
  await act(async () => button('Recenter map').props.onPress());
  expect(camera().props.trackUserLocation).toBe('default');
  await act(async () => {
    map().props.onTouchStart();
    regionChange(true);
  });
  expect(camera().props.trackUserLocation).toBeUndefined();
  expect(screen.root.findAllByType(NativeUserLocation)).toHaveLength(1);
  expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  expect(Location.watchPositionAsync).not.toHaveBeenCalled();
});

test('denied permission presents the permission action without a GPS camera or Recenter', async () => {
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({
    ...granted, status: 'denied', granted: false,
  } as Location.LocationPermissionResponse);
  await act(async () => { screen = create(<RecorderScreen />); });
  expect(screen.root.findAllByType(NativeMap)).toHaveLength(0);
  expect(screen.root.findAllByProps({ accessibilityLabel: 'Recenter map' })).toHaveLength(0);
  expect(screen.root.findByProps({ children: 'Allow location access' })).toBeDefined();
  const texts = screen.root.findAllByType(Text).map((text) => String(text.props.children));
  expect(texts.some((text) => text.includes('also while the screen is locked'))).toBe(true);
});

test('outside Android the Recorder makes no screen-locked recording claim', async () => {
  (Platform as { OS: string }).OS = 'ios';
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({
    ...granted, status: 'denied', granted: false,
  } as Location.LocationPermissionResponse);
  await act(async () => { screen = create(<RecorderScreen />); });
  const texts = () => screen.root.findAllByType(Text).map((text) => String(text.props.children));
  expect(texts()).toContain('trailOS uses GPS while the app is open to record your route.');
  expect(texts().some((text) => /screen is locked|all the time/i.test(text))).toBe(false);
  expect(Location.getBackgroundPermissionsAsync).not.toHaveBeenCalled();
});

test('a saved route fits its bounds with endpoint markers and independent camera settings', async () => {
  const track = [{ longitude: -8.6, latitude: 41 }, { longitude: -8.61, latitude: 41.1 }];
  await act(async () => {
    screen = create(<RouteMap track={track} fitRoute showRouteMarkers followUser={false} showUserLocation={false} />);
  });
  expect(camera().props.initialViewState.bounds).toEqual([-8.61, 41, -8.6, 41.1]);
  expect(camera().props.trackUserLocation).toBeUndefined();
  expect(map().props.onRegionWillChange).toBeUndefined();
  expect(screen.root.findAllByType(NativeUserLocation)).toHaveLength(0);
  const markers = screen.root.findByProps({ id: 'route-markers' }).props.data.features;
  expect(markers.map((feature: GeoJSON.Feature) => feature.properties?.label)).toEqual(['S', 'F']);
});
