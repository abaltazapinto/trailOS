import * as SecureStore from 'expo-secure-store';
import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import ActivityButton from '../../ui/ActivityButton';
import { colors, radius, spacing, typography } from '../../ui/theme';
import { CATALOG_KEY, catalogUrl } from './outdoorProvider';

interface Props {
  onCancel: () => void;
  onChange: (url: string | null) => void;
}

export default function OutdoorSettings({ onCancel, onChange }: Props) {
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(forget: boolean) {
    const url = forget ? null : catalogUrl(input);
    if (!forget && !url) {
      setError('Enter an HTTPS URL without credentials, query or fragment.');
      return;
    }
    setSaving(true);
    try {
      if (url) await SecureStore.setItemAsync(CATALOG_KEY, url);
      else await SecureStore.deleteItemAsync(CATALOG_KEY);
      onChange(url);
    } catch {
      setSaving(false);
      setError('Could not update the map server on this device.');
    }
  }

  return (
    <Modal onRequestClose={() => { if (!saving) onCancel(); }}>
      <SafeAreaView style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={styles.title}>Outdoor map server</Text>
          <Text style={styles.body}>
            Paste the HTTPS catalog URL from a trusted server. It stays on this device.
            Map requests can reveal the area you view. Your GPX stays local.
          </Text>
          <TextInput accessibilityLabel="Catalog URL" placeholder="https://maps.example.org/regions.json"
            placeholderTextColor={colors.textMuted} autoCapitalize="none" autoCorrect={false}
            autoComplete="off" secureTextEntry value={input} onChangeText={setInput}
            editable={!saving} style={styles.input} />
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          <ActivityButton label="Save and open Outdoor" onPress={() => save(false)} disabled={saving} />
          <ActivityButton label="Forget server and use Dark" variant="secondary" onPress={() => save(true)} disabled={saving} />
          <ActivityButton label="Cancel" variant="secondary" onPress={onCancel} disabled={saving} />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, gap: spacing.md },
  title: { ...typography.title, color: colors.textPrimary },
  body: { ...typography.body, color: colors.textSecondary },
  input: { ...typography.body, padding: spacing.md, borderRadius: radius.sm,
    minHeight: 48, color: colors.textPrimary, backgroundColor: colors.surfaceRaised },
  error: { ...typography.body, color: colors.danger },
});
