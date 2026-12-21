import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { PlannedRouteSummary } from '../../domain/plannedRoute';
import { importGpxFile } from '../../integrations/gpx/importFile';
import { listPlannedRoutes } from '../../storage/plannedRoutes';
import ActivityButton from '../../ui/ActivityButton';
import { colors, radius, spacing, typography } from '../../ui/theme';

// Back can unmount the importing screen and reopen Routes before the save finishes.
const focusedLibraries = new Set<() => void>();

export default function PlannedRoutesScreen() {
  const [routes, setRoutes] = useState<PlannedRouteSummary[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const importing = useRef(false);
  const opening = useRef(false);
  const focusVersion = useRef(0);

  useFocusEffect(useCallback(() => {
    opening.current = false;
    let latestRequest = 0;
    function refresh() {
      const request = ++latestRequest;
      setError('');
      listPlannedRoutes().then((rows) => {
        if (request === latestRequest) setRoutes(rows);
      }).catch(() => {
        if (request === latestRequest) setError('Could not load planned routes. Reopen Routes to retry.');
      });
    }
    focusedLibraries.add(refresh);
    refresh();
    return () => {
      focusedLibraries.delete(refresh);
      latestRequest++;
      focusVersion.current++;
    };
  }, []));

  function openRoute(id: string) {
    if (opening.current) return;
    opening.current = true;
    router.navigate({ pathname: '/routes/[id]', params: { id } });
  }

  async function pickRoute() {
    if (importing.current || opening.current) return;
    importing.current = true;
    const version = focusVersion.current;
    setBusy(true);
    setError('');
    try {
      const id = await importGpxFile();
      if (id) {
        for (const refresh of focusedLibraries) refresh();
        if (version === focusVersion.current) openRoute(id);
      }
    } catch (reason) {
      if (version === focusVersion.current) {
        setError(reason instanceof Error ? reason.message : 'Could not import this file. Choose a GPX and try again.');
      }
    } finally {
      importing.current = false;
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['left', 'right', 'bottom']}>
      <ActivityButton label={busy ? 'Importing…' : 'Import GPX'} onPress={pickRoute} disabled={busy} />
      <Text style={styles.subtitle}>Only import files you have permission to use. Routes stay on this device.</Text>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <FlatList
        data={routes}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={error ? null : <Text style={styles.subtitle}>
          {routes ? 'Import a GPX file to plan your first route.' : 'Loading planned routes…'}
        </Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => openRoute(item.id)}
            style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
            <Text numberOfLines={2} style={styles.title}>{item.name}</Text>
            {item.name !== item.fileName && <Text numberOfLines={1} style={styles.subtitle}>{item.fileName}</Text>}
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: spacing.lg, gap: spacing.md },
  list: { gap: spacing.sm },
  card: { padding: spacing.lg, borderRadius: radius.md, backgroundColor: colors.surface },
  title: { ...typography.body, fontWeight: '600', color: colors.textPrimary },
  subtitle: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.body, color: colors.danger },
  pressed: { opacity: 0.75 },
});
