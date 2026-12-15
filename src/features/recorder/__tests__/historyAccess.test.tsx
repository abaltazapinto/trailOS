import { getForegroundPermissionsAsync, PermissionStatus } from 'expo-location';
import { router } from 'expo-router';
import { act } from 'react';
import { Alert, Text } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import RecorderRoute from '../../../app';
import { getRecordingSession, discardRecordingSession, finishRecordingSession } from '../../../storage/recordingSessions';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(), PermissionStatus: { GRANTED: 'granted', DENIED: 'denied' },
  getBackgroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'denied', granted: false, canAskAgain: true }),
  hasStartedLocationUpdatesAsync: jest.fn().mockResolvedValue(false),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('../../../components/RouteMap', () => () => null);
jest.mock('../../../storage/recordingSessions', () => ({
  getRecordingSession: jest.fn().mockResolvedValue(null), discardRecordingSession: jest.fn(), finishRecordingSession: jest.fn(),
}));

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

test('without location permission, Cancel keeps the recording and only explicit confirmation discards it once', async () => {
  jest.mocked(getRecordingSession).mockResolvedValueOnce({ id: 'interrupted', sport: 'running', startTime: new Date() });
  jest.mocked(getForegroundPermissionsAsync).mockResolvedValueOnce({
    status: PermissionStatus.DENIED, granted: false, expires: 'never', canAskAgain: false,
  });
  let screen!: ReactTestRenderer;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => { screen = create(<RecorderRoute />); });
  try {
    const labels = screen.root.findAllByType(Text).map((text) => text.props.children);
    expect(labels).toEqual(expect.arrayContaining(['Interrupted recording', 'Save partial activity', 'Discard']));
    expect(labels).not.toContain('Start');
    const press = (label: string) => screen.root.findAllByProps({ accessibilityRole: 'button' }).find((button) =>
      button.props.onPress && button.findAllByType(Text).some((text) => text.props.children === label))!.props.onPress();
    await act(async () => { press('Discard'); press('Discard'); press('Save partial activity'); });
    expect(alert).toHaveBeenCalledTimes(1);
    const [, message, buttons] = alert.mock.calls[0];
    expect(message).toMatch(/permanently delete/i);
    expect(buttons).toMatchObject([
      { text: 'Cancel', style: 'cancel' }, { text: 'Discard activity', style: 'destructive' },
    ]);
    await act(async () => buttons![0].onPress?.());
    expect(discardRecordingSession).not.toHaveBeenCalled();
    expect(finishRecordingSession).not.toHaveBeenCalled();

    await act(async () => press('Discard'));
    expect(alert).toHaveBeenCalledTimes(2);
    await act(async () => buttons![1].onPress?.()); // Callback from the cancelled alert.
    expect(discardRecordingSession).not.toHaveBeenCalled();
    const confirm = alert.mock.calls[1][2]![1].onPress!;
    await act(async () => confirm());
    await act(async () => confirm());
    expect(discardRecordingSession).toHaveBeenCalledTimes(1);
    expect(discardRecordingSession).toHaveBeenCalledWith('interrupted');
  } finally {
    alert.mockRestore();
    await act(async () => screen.unmount());
  }
});
