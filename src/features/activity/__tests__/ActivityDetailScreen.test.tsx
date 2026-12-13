import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { act } from 'react';
import { Text, View } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import type { Activity } from '../../../domain/activity';
import { getActivity } from '../../../storage/activities';
import ActivityDetailScreen from '../ActivityDetailScreen';

jest.mock('expo-router', () => ({
  router: { back: jest.fn() }, useFocusEffect: jest.fn(), useLocalSearchParams: jest.fn(),
}));
jest.mock('../../../storage/activities', () => ({ getActivity: jest.fn() }));
jest.mock('react-native-safe-area-context', () => {
  const MockView = jest.requireActual<typeof import('react-native')>('react-native').View;
  return {
    SafeAreaView: MockView,
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});
jest.mock('../../../components/RouteMap', () => {
  const MockText = jest.requireActual<typeof import('react-native')>('react-native').Text;
  return function MockRouteMap(props: {
    track: Activity['trackPoints']; fitRoute?: boolean; showRouteMarkers?: boolean;
  }) {
    return <MockText testID="route">{JSON.stringify({ track: props.track, fitRoute: props.fitRoute, markers: props.showRouteMarkers })}</MockText>;
  };
});

const fetchActivity = jest.mocked(getActivity);
const stamp = new Date('2026-10-01T10:00:00Z');
const point = { latitude: 41, longitude: -8.6, timestamp: stamp, heartRate: 150 };
const base: Activity = {
  id: 'phone', source: 'phone-gps', sport: 'running', startTime: stamp, endTime: new Date(stamp.getTime() + 600_000),
  duration: 600, distance: 1200, averageSpeed: 2, trackPoints: [point, { ...point, longitude: -8.61 }],
};
let screen!: ReactTestRenderer;
async function renderActivity(activity: Activity | null) {
  fetchActivity.mockResolvedValue(activity);
  await act(async () => { screen = create(<ActivityDetailScreen />); });
  const [effect] = jest.mocked(useFocusEffect).mock.calls.at(-1)!;
  await act(async () => { effect(); });
}
afterEach(async () => {
  if (screen) await act(async () => screen.unmount());
  jest.clearAllMocks();
});
beforeEach(() => {
  jest.mocked(useLocalSearchParams).mockReturnValue({ id: 'phone' });
});

test('history items navigate by persisted ID and detail loads only the selected activity', async () => {
  await renderActivity(base);
  expect(fetchActivity).toHaveBeenCalledWith('phone');
  expect(screen.root.findByProps({ testID: 'route' }).props.children).toContain('"fitRoute":true');
  expect(screen.root.findAllByType(Text).some((text) => text.props.children === 'Back to History')).toBe(true);
  await act(async () => screen.unmount());
  await renderActivity(null);
  const backButton = screen.root.findAllByProps({ accessibilityRole: "button" }).find((node) => typeof node.props.onPress === "function");
  await act(async () => backButton!.props.onPress());
  expect(router.back).toHaveBeenCalledTimes(1);
});

test.each([
  ['Garmin cycling', { ...base, id: 'garmin', source: 'garmin-fit', sport: 'cycling', averageSpeed: 10, elevationGain: 0 }],
  ['Phone running with optional values missing', { ...base, elevationGain: undefined, trackPoints: base.trackPoints.map(({ heartRate: _hr, ...p }) => p) }],
  ['Garmin activity without route', { ...base, id: 'indoor', source: 'garmin-fit', trackPoints: [] }],
] as [string, Activity][])('presents %s accurately', async (_label, activity) => {
  await renderActivity(activity);
  const labels = screen.root.findAllByType(View).map((node) => node.props.accessibilityLabel);
  expect(labels).toContain('Distance, 1.20 kilometers');
  expect(labels).toContain('Duration, 10 minutes, 0 seconds');
  if (activity.sport === 'cycling') expect(labels).toContain('Average speed, 36.0 kilometers per hour');
  else expect(labels).toContain('Average pace, 8 minutes, 20 seconds per kilometer');
  if (activity.elevationGain === undefined) expect(labels).toContain('Elevation gain, unavailable, meters');
  if (activity.trackPoints.length === 0) {
    expect(screen.root.findAllByType(Text).some((text) => text.props.children === 'No GPS route is available for this activity.')).toBe(true);
    expect(labels).toContain('Average heart rate, unavailable, beats per minute');
  }
});

test('shows loading, unavailable activity and storage errors', async () => {
  let resolve!: (value: Activity | null) => void;
  fetchActivity.mockImplementation(() => new Promise((done) => { resolve = done; }));
  await act(async () => { screen = create(<ActivityDetailScreen />); });
  expect(screen.root.findAllByType(Text).some((text) => text.props.children === 'Loading activity…')).toBe(true);
  const [effect] = jest.mocked(useFocusEffect).mock.calls.at(-1)!;
  await act(async () => { effect(); resolve(null); });
  expect(screen.root.findAllByType(Text).some((text) => text.props.children === 'This activity could not be found.')).toBe(true);
  await act(async () => screen.unmount());
  fetchActivity.mockRejectedValueOnce(new Error('database unavailable'));
  await renderActivity(null);
  expect(screen.root.findAllByType(Text).some((text) => String(text.props.children).includes('Could not load this activity.'))).toBe(true);
});
