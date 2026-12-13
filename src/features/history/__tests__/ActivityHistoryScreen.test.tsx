import { useFocusEffect } from 'expo-router';
import { act } from 'react';
import { Text, View } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import type { ActivitySummary } from '../../../domain/activity';
import { listActivitySummaries } from '../../../storage/activities';
import ActivityHistoryScreen from '../ActivityHistoryScreen';

jest.mock('expo-router', () => ({ useFocusEffect: jest.fn() }));
jest.mock('../../../storage/activities', () => ({ listActivitySummaries: jest.fn() }));

const list = jest.mocked(listActivitySummaries);
const startTime = new Date(2026, 9, 1, 10, 30);
const base: ActivitySummary = {
  id: 'phone', sport: 'running', source: 'phone-gps', startTime, endTime: new Date(2026, 9, 1, 10, 40),
  duration: 600, distance: 1200, averageSpeed: 2,
};

test('returning to an empty history displays newly stored activities with their local time and metrics', async () => {
  list.mockResolvedValueOnce([]).mockResolvedValueOnce([
    base,
    { ...base, id: 'garmin', sport: 'cycling', source: 'garmin-fit', elevationGain: 0 },
    { ...base, id: 'gpx', sport: 'hiking', source: 'gpx-import', elevationGain: 12.6 },
  ]);
  let screen!: ReactTestRenderer;
  await act(async () => { screen = create(<ActivityHistoryScreen />); });
  const [focus] = jest.mocked(useFocusEffect).mock.calls[0];
  let blur: ReturnType<typeof focus>;
  await act(async () => { blur = focus(); });
  const texts = () => screen.root.findAllByType(Text).map((node) =>
    Array.isArray(node.props.children) ? node.props.children.join('') : node.props.children);
  expect(texts()).toContain('No activities yet. Record an activity or import one from Garmin.');
  await act(async () => { blur?.(); blur = focus(); });
  const time = startTime.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  expect(texts()).toEqual(expect.arrayContaining([
    'Running', 'Cycling', 'Hiking', `${time} · Phone`, `${time} · Garmin`, `${time} · GPX`,
  ]));
  const labels = screen.root.findAllByType(View).map((node) => node.props.accessibilityLabel);
  expect(labels).toEqual(expect.arrayContaining([
    'Distance, 1.20 kilometers', 'Duration, 10 minutes, 0 seconds',
    'Average speed, 7.2 kilometers per hour', 'Elevation gain, 0 meters', 'Elevation gain, 13 meters',
  ]));
  expect(labels.filter((label) => label === 'Average pace, 8 minutes, 20 seconds per kilometer')).toHaveLength(2);
  expect(labels.filter((label) => label?.startsWith('Elevation gain'))).toHaveLength(2);
  await act(async () => { blur?.(); screen.unmount(); });
});
