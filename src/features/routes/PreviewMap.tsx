import type { StyleSpecification } from '@maplibre/maplibre-react-native';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import RouteMap from '../../components/RouteMap';
import type { RouteCoordinate } from '../../domain/plannedRoute';
import { colors, radius, spacing, typography } from '../../ui/theme';
import OutdoorSettings from './OutdoorSettings';
import { CATALOG_KEY, catalogUrl, loadOutdoor } from './outdoorProvider';

type Selection = { kind: 'dark' } | { kind: 'loading' }
  | { kind: 'outdoor'; name: string; style: StyleSpecification } | { kind: 'error'; message: string };

interface MapButtonProps {
  label: string;
  onPress: () => void;
  selected?: boolean;
}

function MapButton({ label, onPress, selected }: MapButtonProps) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }}
      onPress={onPress} style={[styles.button, selected && styles.selected]}>
      <Text style={[styles.label, selected && styles.selectedLabel]}>{label}</Text>
    </Pressable>
  );
}

export default function PreviewMap({ segments }: { segments: RouteCoordinate[][] }) {
  const [selection, setSelection] = useState<Selection>({ kind: 'dark' });
  const [settings, setSettings] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function dark() {
    request.current?.abort();
    setSelection({ kind: 'dark' });
  }

  async function outdoor(savedUrl?: string) {
    if (!savedUrl && (selection.kind === 'loading' || selection.kind === 'outdoor')) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    try {
      const url = savedUrl ?? catalogUrl(await SecureStore.getItemAsync(CATALOG_KEY) ?? '');
      if (signal.aborted) return;
      if (!url) {
        setSettings(true);
        return;
      }
      setSelection({ kind: 'loading' });
      const timeout = setTimeout(() => {
        if (signal.aborted) return;
        controller.abort();
        setSelection({ kind: 'error', message: 'Outdoor server timed out.' });
      }, 12000);
      signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
      try {
        const result = await loadOutdoor(url, segments, signal);
        if (signal.aborted) return;
        if (result.kind === 'outdoor') setSelection(result);
        else setSelection({ kind: 'error', message: result.kind === 'partial'
          ? 'Partial coverage. No single region covers the entire route.' : 'This route is outside all Outdoor regions.' });
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      if (!signal.aborted) setSelection({ kind: 'error', message: 'Could not load Outdoor. Check the server and connection.' });
    }
  }

  const isDark = selection.kind === 'dark';
  return (
    <>
      {selection.kind === 'loading' ? (
        <ActivityIndicator style={styles.map} color={colors.accent} />
      ) : (
        <RouteMap key={selection.kind} style={styles.map} segments={segments} fitRoute showRouteMarkers
          showUserLocation={false} followUser={false}
          basemap={isDark ? 'dark' : selection.kind === 'outdoor' ? selection.style : 'geometry'}
          onMapError={selection.kind === 'outdoor' ? () => {
            setSelection(current => current === selection
              ? { kind: 'error', message: 'Could not load the Outdoor map.' } : current);
          } : undefined} />
      )}
      <View style={styles.panel}>
        <View style={styles.row}>
          <MapButton label="Dark" onPress={dark} selected={isDark} />
          <MapButton label="Outdoor" onPress={() => outdoor()} selected={!isDark} />
          <MapButton label="Server" onPress={() => setSettings(true)} />
        </View>
        {selection.kind === 'error'
          ? <Text accessibilityRole="alert" style={styles.error}>{selection.message} GPX only. Tap Outdoor to retry.</Text>
          : <Text accessibilityLiveRegion="polite" style={styles.status}>
            {selection.kind === 'loading' ? 'Checking Outdoor regions…'
              : isDark ? 'Online · OpenFreeMap' : `Online · ${selection.name}`}
          </Text>}
      </View>
      {settings && <OutdoorSettings onCancel={() => setSettings(false)} onChange={url => {
        setSettings(false);
        if (url) void outdoor(url);
        else dark();
      }} />}
    </>
  );
}

const styles = StyleSheet.create({
  map: { flex: 1 },
  panel: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.xs },
  row: { flexDirection: 'row', gap: spacing.sm },
  button: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.surfaceRaised, borderRadius: radius.sm },
  selected: { backgroundColor: colors.accent },
  label: { ...typography.body, fontWeight: '600', color: colors.textPrimary },
  selectedLabel: { color: colors.onAccent },
  status: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.caption, color: colors.warning },
});
