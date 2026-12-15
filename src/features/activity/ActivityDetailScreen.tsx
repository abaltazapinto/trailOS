import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import RouteMap from '../../components/RouteMap';
import type { Activity, ActivitySource } from '../../domain/activity';
import { getActivity } from '../../storage/activities';
import { formatDistance, formatDuration, formatElevation, formatHeartRate, formatSpeedForSport, sportLabels } from '../../ui/format';
import Metric from '../../ui/Metric';
import { colors, radius, spacing, typography } from '../../ui/theme';

const sourceLabels: Record<ActivitySource, string> = {
  'phone-gps': 'Phone',
  'garmin-fit': 'Garmin',
  'gpx-import': 'GPX',
};
const dateTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

export default function ActivityDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const [activity, setActivity] = useState<Activity | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');

  useFocusEffect(useCallback(() => {
    let active = true;
    setStatus('loading');
    getActivity(id).then((result) => {
      if (!active) return;
      setActivity(result);
      setStatus(result ? 'ready' : 'missing');
    }).catch(() => {
      if (active) setStatus('failed');
    });
    return () => { active = false; };
  }, [id]));

  if (status !== 'ready' || !activity) {
    return (
      <SafeAreaView style={styles.screen} edges={['left', 'right', 'bottom']}>
        <View style={styles.state}>
          {status === 'loading' && <ActivityIndicator color={colors.accent} />}
          <Text accessibilityRole={status === 'failed' ? 'alert' : 'text'} style={styles.message}>
            {status === 'loading' ? 'Loading activity…'
              : status === 'missing' ? 'This activity could not be found.'
                : 'Could not load this activity. Return to History and try again.'}
          </Text>
          <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.backButton}>
            <Text style={styles.backText}>Back to History</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const hasTrack = activity.trackPoints.length > 0;
  const heartRates = activity.trackPoints
    .map((point) => point.heartRate)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);
  const averageHeartRate = heartRates.length
    ? heartRates.reduce((sum, value) => sum + value, 0) / heartRates.length
    : undefined;

  return (
    <SafeAreaView style={styles.screen} edges={['left', 'right', 'bottom']}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl }]}>
        {hasTrack ? (
          <View style={styles.map}>
            <RouteMap track={activity.trackPoints} showUserLocation={false} followUser={false}
              fitRoute showRouteMarkers style={StyleSheet.absoluteFill} />
          </View>
        ) : (
          <View style={styles.noTrack}>
            <Text style={styles.message}>No GPS route is available for this activity.</Text>
          </View>
        )}
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={styles.title}>{sportLabels[activity.sport]}</Text>
          <Text style={styles.subtitle}>{dateTime.format(activity.startTime)} · {sourceLabels[activity.source]}</Text>
        </View>
        <View style={styles.metrics}>
          <Metric label="Distance" {...formatDistance(activity.distance)} />
          <Metric label="Duration" {...formatDuration(activity.duration)} />
          <Metric label={activity.sport === 'cycling' ? 'Average speed' : 'Average pace'}
            {...formatSpeedForSport(activity.averageSpeed, activity.sport)} />
          <Metric color="elevation" label="Elevation gain" {...formatElevation(activity.elevationGain)} />
          <Metric color="heartRate" label="Average heart rate" {...formatHeartRate(averageHeartRate)} />
        </View>
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backText}>Back to History</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, gap: spacing.lg },
  map: { height: 320, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.surface },
  noTrack: { height: 180, borderRadius: radius.lg, backgroundColor: colors.surface, justifyContent: 'center', padding: spacing.lg },
  heading: { gap: spacing.xs },
  title: { ...typography.title, color: colors.textPrimary },
  subtitle: { ...typography.body, color: colors.textSecondary },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xl },
  message: { ...typography.body, color: colors.textSecondary },
  state: { flex: 1, padding: spacing.xl, justifyContent: 'center', gap: spacing.lg },
  backButton: { minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start' },
  backText: { ...typography.body, color: colors.accent, fontWeight: '600' },
});
