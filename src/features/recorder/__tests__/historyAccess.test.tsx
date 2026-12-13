import { getForegroundPermissionsAsync, PermissionStatus } from 'expo-location';
import { router } from 'expo-router';
import { act } from 'react';
import { Text } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import RecorderRoute from '../../../app';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(), PermissionStatus: { GRANTED: 'granted' },
}));
jest.mock('../../../components/RouteMap', () => () => null);
jest.mock('../../../storage/activities', () => ({ saveCompletedActivity: jest.fn() }));

test('the idle Recorder offers History alongside Garmin and opens /history', async () => {
  jest.mocked(getForegroundPermissionsAsync).mockResolvedValue({
    status: PermissionStatus.GRANTED, granted: true, expires: 'never', canAskAgain: true,
  });
  let screen!: ReactTestRenderer;
  await act(async () => { screen = create(<RecorderRoute />); });
  try {
    const history = screen.root.findByProps({ accessibilityLabel: 'Activity history', disabled: false });
    expect(history.findByType(Text).props.children).toBe('History');
    const garmin = screen.root.findByProps({ accessibilityLabel: 'Garmin sync and import', disabled: false });
    expect(garmin.findByType(Text).props.children).toBe('Garmin');
    history.props.onPress();
    expect(router.push).toHaveBeenCalledWith('/history');
  } finally {
    await act(async () => screen.unmount());
  }
});
