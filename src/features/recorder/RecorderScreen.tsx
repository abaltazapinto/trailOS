import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  formatDistance,
  formatDuration,
  formatElevation,
  formatHeartRate,
  formatSpeedForSport,
  sportLabels,
} from '../../ui/format';
import Metric from '../../ui/Metric';
import { colors, radius, spacing, typography } from '../../ui/theme';
import RecorderControls from './RecorderControls';
import RecorderMap from './RecorderMap';
import SportPicker from './SportPicker';
import { supportsBackgroundRecording } from './backgroundLocation';
import { type BackgroundAccess, type RecorderPermission, useActivityRecorder } from './useActivityRecorder';

const NO_TRACK = [] as const;
const headerActions = [
  { route: '/history', label: 'History', accessibilityLabel: 'Activity history' },
  { route: '/garmin', label: 'Garmin', accessibilityLabel: 'Garmin sync and import' },
] as const;

export default function RecorderScreen() {
  const recorder = useActivityRecorder();
  const { isRecording, permission, sport } = recorder;
  const discardPrompt = useRef<symbol | null>(null);

  // Ignore native alert callbacks after the session changes or the Recorder closes.
  useEffect(() => () => { discardPrompt.current = null; }, [recorder.recovery?.id, recorder.saving]);

  function confirmDiscard() {
    if (!recorder.recovery || recorder.saving || discardPrompt.current) return;
    const prompt = Symbol();
    discardPrompt.current = prompt;
    function dismiss() {
      if (discardPrompt.current === prompt) discardPrompt.current = null;
    }
    Alert.alert('Discard activity?', 'This will permanently delete the recoverable recording and its GPS points.', [
      { text: 'Cancel', style: 'cancel', isPreferred: true, onPress: dismiss },
      {
        text: 'Discard activity',
        style: 'destructive',
        onPress: () => {
          if (discardPrompt.current !== prompt) return;
          dismiss();
          recorder.discard();
        },
      },
    ], { cancelable: true, onDismiss: dismiss });
  }

  function explainBackgroundAccess() {
    Alert.alert(
      'Record with the screen locked',
      'While recording, trailOS keeps GPS running with a visible notification, even with the screen locked.'
        + ' Optionally, choose "Allow all the time" in the next screen so Android is less likely to pause it.'
        + ' Battery saving or force-stopping trailOS can still stop recording.',
      [
        { text: 'Not now', style: 'cancel' },
        { text: 'Continue', onPress: () => { void recorder.requestBackgroundAccess(); } },
      ],
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.brand}>trailOS</Text>
        {isRecording ? (
          <View style={styles.chips}>
            <Text style={[styles.chip, styles.recordingChip]}>● REC · {sportLabels[sport]}</Text>
            <Text accessibilityLiveRegion="polite" style={[styles.chip, recorder.hasGpsFix && styles.gpsChip]}>
              {recorder.hasGpsFix ? 'GPS' : 'Waiting for GPS…'}
            </Text>
          </View>
        ) : (
          <View style={styles.headerActions}>
            {headerActions.map(({ route, label, accessibilityLabel }) => (
              <Pressable
                key={route}
                accessibilityRole="button"
                accessibilityLabel={accessibilityLabel}
                accessibilityState={{ disabled: recorder.saving }}
                disabled={recorder.saving}
                onPress={() => router.push(route)}
                style={({ pressed }) => [styles.headerAction, pressed && styles.pressed, recorder.saving && styles.disabled]}
              >
                <Text style={styles.headerActionText}>{label}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>

      {isRecording && (
        <>
          <Metric
            variant="hero"
            label={sport === 'cycling' ? 'Average speed' : 'Average pace'}
            {...formatSpeedForSport(recorder.averageSpeed, sport)}
          />
          <View style={styles.row}>
            <View style={styles.cell}><Metric label="Distance" {...formatDistance(recorder.distance)} /></View>
            <View style={styles.cell}><Metric label="Time" {...formatDuration(recorder.duration)} /></View>
          </View>
        </>
      )}

      {recorder.recovery || recorder.lookupFailed ? (
        <View style={styles.recovery}>
          <Text accessibilityRole="header" style={styles.permissionTitle}>
            {recorder.recovery ? 'Interrupted recording' : 'Could not check for a recording'}
          </Text>
          {recorder.recovery ? (
            <>
              <Text style={styles.message}>
                {sportLabels[recorder.recovery.sport]} · {recorder.recovery.startTime.toLocaleString()}
              </Text>
              <Pressable accessibilityRole="button" disabled={recorder.saving}
                onPress={() => { if (!discardPrompt.current) recorder.savePartial(); }} style={styles.link}>
                <Text style={styles.linkText}>Save partial activity</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={recorder.saving} onPress={confirmDiscard} style={styles.link}>
                <Text style={styles.linkText}>Discard</Text>
              </Pressable>
            </>
          ) : (
            <Pressable accessibilityRole="button" onPress={recorder.retryLookup} style={styles.link}>
              <Text style={styles.linkText}>Retry checking device storage</Text>
            </Pressable>
          )}
        </View>
      ) : (
        <View style={styles.map}>
          {permission.granted ? (
            <RecorderMap track={isRecording ? recorder.trackPoints : NO_TRACK} />
          ) : (
            <PermissionPanel permission={permission} onRequest={recorder.requestPermission} />
          )}
        </View>
      )}

      {isRecording ? (
        <View style={styles.row}>
          <View style={styles.cell}>
            {/* Phone recordings have no heart-rate source. */}
            <Metric variant="secondary" color="heartRate" label="Heart rate" {...formatHeartRate(undefined)} />
          </View>
          <View style={styles.cell}>
            <Metric
              variant="secondary"
              color="elevation"
              label="Elevation gain"
              {...formatElevation(recorder.elevationGain)}
            />
          </View>
        </View>
      ) : !recorder.recovery && !recorder.lookupFailed && (
        <>
          <View style={styles.status}>
            <View style={[styles.dot, recorder.canStart && styles.readyDot]} />
            <Text accessibilityLiveRegion="polite" style={styles.statusText}>
              {statusMessage(permission, recorder.canStart)}
            </Text>
          </View>
          {permission.granted && supportsBackgroundRecording() && (
            <BackgroundAccessHint access={recorder.backgroundAccess} onRequest={explainBackgroundAccess} />
          )}
          <SportPicker value={sport} onChange={recorder.selectSport} disabled={isRecording} />
          {recorder.saveMessage && (
            <Text accessibilityLiveRegion="polite" style={styles.message}>{recorder.saveMessage}</Text>
          )}
        </>
      )}

      {recorder.notice && (
        <Text accessibilityLiveRegion="polite" style={[styles.message, styles.warning]}>{recorder.notice}</Text>
      )}
      {recorder.recordingError && (
        <Text accessibilityRole="alert" style={[styles.message, styles.error]}>{recorder.recordingError}</Text>
      )}
      {!recorder.recovery && !recorder.lookupFailed && (
        <RecorderControls
          isRecording={isRecording}
          canStart={recorder.canStart}
          onStart={recorder.start}
          onStop={recorder.stop}
        />
      )}
    </SafeAreaView>
  );
}

function PermissionPanel({ permission, onRequest }: { permission: RecorderPermission; onRequest: () => void }) {
  return (
    <View style={styles.permission}>
      <Text style={styles.permissionTitle}>Location needed</Text>
      <Text style={styles.message}>
        {supportsBackgroundRecording()
          ? 'trailOS uses GPS to record your route, also while the screen is locked. A notification shows while recording.'
          : 'trailOS uses GPS while the app is open to record your route.'}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !permission.canRequest }}
        disabled={!permission.canRequest}
        onPress={onRequest}
        style={({ pressed }) => [styles.link, pressed && styles.pressed, !permission.canRequest && styles.disabled]}
      >
        <Text style={styles.linkText}>Allow location access</Text>
      </Pressable>
    </View>
  );
}

/** Android only: screen-locked recording relies on the location foreground service. */
function BackgroundAccessHint({ access, onRequest }: { access: BackgroundAccess; onRequest: () => void }) {
  if (access === 'granted') {
    return <Text style={styles.message}>Screen-locked recording: location allowed all the time.</Text>;
  }
  if (access === 'checking' || access === 'unavailable') return null;
  return (
    <View>
      <Text style={styles.message}>
        Recording continues with the screen locked while the trailOS notification is shown.
      </Text>
      {access === 'not-granted' ? (
        <Pressable accessibilityRole="button" onPress={onRequest} style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
          <Text style={styles.linkText}>Allow location all the time (optional)</Text>
        </Pressable>
      ) : (
        <Text style={styles.message}>“Allow all the time” can be enabled in the app&apos;s location settings.</Text>
      )}
    </View>
  );
}

function statusMessage(permission: RecorderPermission, canStart: boolean): string {
  switch (permission.status) {
    case 'checking': return 'Checking location permission…';
    case 'unavailable': return permission.error ?? 'Location permission is unavailable. Please try again.';
    case 'granted': return canStart ? 'Ready to record' : 'Location permission granted.';
    case 'denied': return 'Location permission denied. Allow access to start an activity.';
    case 'blocked': return 'Location permission denied. Enable location access in your device settings.';
    case 'undetermined': return 'Location permission is required to start an activity.';
  }
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: spacing.lg, paddingBottom: spacing.md, gap: spacing.md },
  header: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { ...typography.title, color: colors.accent },
  headerActions: { flexDirection: 'row' },
  headerAction: { minHeight: 48, paddingHorizontal: spacing.md, justifyContent: 'center' },
  headerActionText: { ...typography.body, fontWeight: '600', color: colors.textPrimary },
  chips: { flexDirection: 'row', gap: spacing.sm },
  chip: {
    ...typography.caption,
    fontWeight: '600',
    color: colors.textSecondary,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    overflow: 'hidden',
  },
  recordingChip: { color: colors.danger },
  gpsChip: { color: colors.accent },
  row: { flexDirection: 'row', gap: spacing.md },
  cell: { flex: 1 },
  map: { flex: 1, minHeight: 120, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.surface },
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { width: spacing.sm, height: spacing.sm, borderRadius: radius.pill, backgroundColor: colors.textMuted },
  readyDot: { backgroundColor: colors.accent },
  statusText: { ...typography.body, color: colors.textSecondary, flexShrink: 1 },
  message: { ...typography.caption, color: colors.textSecondary },
  error: { color: colors.danger },
  warning: { color: colors.warning },
  permission: { flex: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.sm },
  permissionTitle: { ...typography.title, color: colors.textPrimary },
  recovery: { flex: 1, justifyContent: 'center', gap: spacing.sm },
  link: { minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { ...typography.body, fontWeight: '600', color: colors.accent },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.5 },
});
