import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ActivitySource, ActivitySummary } from '../../domain/activity';
import { listActivitySummaries } from '../../storage/activities';
import { formatDistance, formatDuration, formatElevation, formatSpeedForSport, sportLabels } from '../../ui/format';
import Metric, { metricMeaning } from '../../ui/Metric';
import { colors, radius, spacing, typography } from '../../ui/theme';

const sourceLabels: Record<ActivitySource, string> = {
  'phone-gps': 'Phone',
  'garmin-fit': 'Garmin',
  'gpx-import': 'GPX',
};

const localDateTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

function ActivityCard({ item, onOpen }: { item: ActivitySummary; onOpen: (id: string) => void }) {
  const sport = sportLabels[item.sport];
  const subtitle = `${localDateTime.format(item.startTime)} · ${sourceLabels[item.source]}`;
  const metrics = [
    { label: 'Distance', ...formatDistance(item.distance) },
    { label: 'Duration', ...formatDuration(item.duration) },
    { label: item.sport === 'cycling' ? 'Average speed' : 'Average pace', ...formatSpeedForSport(item.averageSpeed, item.sport) },
    ...(item.elevationGain === undefined ? [] : [
      { label: 'Elevation gain', color: 'elevation' as const, ...formatElevation(item.elevationGain) },
    ]),
  ];
  const spokenMetrics = metrics.map(({ label, value, unit }) => metricMeaning(label, value, unit));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[sport, subtitle, ...spokenMetrics].join(' · ')}
      onPress={() => onOpen(item.id)}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <Text accessibilityRole="header" style={styles.title}>{sport}</Text>
      <Text style={styles.subtitle}>{subtitle}</Text>
      <View style={styles.metrics}>
        {metrics.map((metric) => (
          <View key={metric.label} style={styles.cell}>
            <Metric variant="secondary" {...metric} />
          </View>
        ))}
      </View>
    </Pressable>
  );
}

export default function ActivityHistoryScreen() {
  const [activities, setActivities] = useState<ActivitySummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const openingActivity = useRef(false);

  function openActivity(id: string) {
    if (openingActivity.current) return;
    openingActivity.current = true;
    router.push({ pathname: '/activity/[id]', params: { id } });
  }

  useFocusEffect(useCallback(() => {
    openingActivity.current = false;
    let latestRequest = 0;
    const refresh = async () => {
      const request = ++latestRequest;
      try {
        const rows = await listActivitySummaries();
        if (request === latestRequest) {
          setActivities(rows);
          setFailed(false);
        }
      } catch {
        if (request === latestRequest) setFailed(true);
      }
    };
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      latestRequest++;
      subscription.remove();
    };
  }, []));

  return (
    <SafeAreaView style={styles.screen} edges={['left', 'right', 'bottom']}>
      <FlatList
        data={activities}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <ActivityCard item={item} onOpen={openActivity} />}
        contentContainerStyle={styles.list}
        ListHeaderComponent={failed
          ? <Text accessibilityRole="alert" style={styles.message}>Could not load activity history. Reopen History to retry.</Text>
          : null}
        ListEmptyComponent={failed ? null : (
          <Text style={styles.message}>
            {activities === null ? 'Loading activity history…' : 'No activities yet. Record an activity or import one from Garmin.'}
          </Text>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  list: { padding: spacing.lg, gap: spacing.md },
  card: { padding: spacing.lg, borderRadius: radius.md, backgroundColor: colors.surface, gap: spacing.xs },
  title: { ...typography.title, color: colors.textPrimary },
  subtitle: { ...typography.caption, color: colors.textSecondary },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, marginTop: spacing.sm },
  cell: { flexGrow: 1, flexBasis: '45%' },
  message: { ...typography.body, color: colors.textSecondary },
  pressed: { opacity: 0.75 },
});
