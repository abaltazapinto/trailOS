import { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import RouteMap from '../../components/RouteMap';
import type { GpsTrackPoint } from '../../domain/activity';
import { colors, radius, spacing, typography } from '../../ui/theme';

export default function RecorderMap({ track }: { track: readonly GpsTrackPoint[] }) {
  const [mode, setMode] = useState<'follow' | 'explore'>('follow');
  return (
    <>
      <RouteMap
        track={track}
        showUserLocation
        followUser={mode === 'follow'}
        onMapGesture={() => setMode('explore')}
        style={StyleSheet.absoluteFill}
      />
      {mode === 'explore' && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Recenter map"
          accessibilityHint="Follows your position as soon as GPS is available"
          onPress={() => setMode('follow')}
          style={({ pressed }) => [styles.recenter, pressed && styles.pressed]}
        >
          <Text style={styles.label}>Recenter</Text>
        </Pressable>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  recenter: {
    position: 'absolute', top: spacing.sm, right: spacing.sm,
    minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.md,
    borderRadius: radius.md, backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1,
  },
  label: { ...typography.body, fontWeight: '600', color: colors.accent },
  pressed: { opacity: 0.75 },
});
