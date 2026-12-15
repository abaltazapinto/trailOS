import { router, useFocusEffect } from 'expo-router';
import { act } from 'react';
import { Text, View } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import type { ActivitySummary } from '../../../domain/activity';
import { listActivitySummaries } from '../../../storage/activities';
import ActivityHistoryScreen from '../ActivityHistoryScreen';

jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: jest.fn() }));
jest.mock('../../../storage/activities', () => ({ listActivitySummaries: jest.fn() }));

const list = jest.mocked(listActivitySummaries);
const startTime = new Date(2026, 9, 1, 10, 30);
const base: ActivitySummary = {
  id: 'phone', sport: 'running', source: 'phone-gps', startTime, endTime: new Date(2026, 9, 1, 10, 40),
  duration: 600, distance: 1200, averageSpeed: 2,
};

function activityButtons(screen: ReactTestRenderer) {
  return screen.root.findAllByProps({ accessibilityRole: 'button' })
    .filter((node) => typeof node.props.onPress === 'function');
}

beforeEach(() => { jest.clearAllMocks(); });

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
  const cardLabels = activityButtons(screen).map((card) => card.props.accessibilityLabel);
  const common = 'Distance, 1.20 kilometers · Duration, 10 minutes, 0 seconds';
  const pace = 'Average pace, 8 minutes, 20 seconds per kilometer';
  expect(cardLabels).toEqual([
    `Running · ${time} · Phone · ${common} · ${pace}`,
    `Cycling · ${time} · Garmin · ${common} · Average speed, 7.2 kilometers per hour · Elevation gain, 0 meters`,
    `Hiking · ${time} · GPX · ${common} · ${pace} · Elevation gain, 13 meters`,
  ]);
  await act(async () => { blur?.(); screen.unmount(); });
});

test('a double tap opens the selected persisted ID once and Back allows it to open again', async () => {
  const selected = { ...base, id: 'garmin-20261001-9842', source: 'garmin-fit' as const };
  list.mockResolvedValue([base, selected]);
  let screen!: ReactTestRenderer;
  await act(async () => { screen = create(<ActivityHistoryScreen />); });
  const [focus] = jest.mocked(useFocusEffect).mock.calls[0];
  let blur: ReturnType<typeof focus>;
  await act(async () => { blur = focus(); });
  const selectedCard = () => activityButtons(screen).find((card) =>
    card.props.accessibilityLabel.includes('Garmin'))!;
  await act(async () => {
    selectedCard().props.onPress();
    selectedCard().props.onPress();
  });
  const destination = { pathname: '/activity/[id]', params: { id: selected.id } };
  expect(jest.mocked(router.push).mock.calls).toEqual([[destination]]);

  await act(async () => { blur?.(); blur = focus(); });
  await act(async () => selectedCard().props.onPress());
  expect(jest.mocked(router.push).mock.calls).toEqual([[destination], [destination]]);
  await act(async () => { blur?.(); screen.unmount(); });
});
