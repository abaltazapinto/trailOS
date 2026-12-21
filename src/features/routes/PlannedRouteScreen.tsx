import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import RouteMap from '../../components/RouteMap';
import type { PlannedRoute } from '../../domain/plannedRoute';
import { getPlannedRoute } from '../../storage/plannedRoutes';
import { colors, spacing, typography } from '../../ui/theme';

export default function PlannedRouteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RoutePreview key={id} id={id} />;
}

function RoutePreview({ id }: { id: string }) {
  const [route, setRoute] = useState<PlannedRoute | null>(null);
  const [message, setMessage] = useState('Loading route…');
  useEffect(() => {
    let active = true;
    getPlannedRoute(id).then((result) => {
      if (!active) return;
      setRoute(result);
      if (!result) setMessage('Route not found. Return to Planned routes to choose another.');
    }).catch(() => {
      if (active) setMessage('Could not load this route. Return to Planned routes and try again.');
    });
    return () => { active = false; };
  }, [id]);

  return (
    <SafeAreaView style={styles.screen} edges={['left', 'right', 'bottom']}>
      {route ? (
        <>
          <RouteMap style={styles.map} segments={route.segments} fitRoute showRouteMarkers
            showUserLocation={false} followUser={false} />
          <ScrollView style={styles.details} contentContainerStyle={styles.content}>
            <Text accessibilityRole="header" style={styles.name}>{route.name}</Text>
            <Text style={styles.summary}>
              GPX · {route.segments.length} {route.segments.length === 1 ? 'segment' : 'segments'}
            </Text>
            <Text selectable style={styles.source}>{route.fileName}</Text>
            {route.attribution.length > 0 && (
              <Text selectable style={styles.source}>{route.attribution.join('\n')}</Text>
            )}
          </ScrollView>
        </>
      ) : <Text accessibilityLiveRegion="polite" style={[styles.content, styles.source]}>{message}</Text>}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  map: { flex: 1 },
  details: { flexGrow: 0, maxHeight: '40%' },
  content: { padding: spacing.lg, gap: spacing.xs },
  name: { ...typography.title, color: colors.textPrimary },
  summary: { ...typography.body, color: colors.accent },
  source: { ...typography.body, color: colors.textSecondary },
});
