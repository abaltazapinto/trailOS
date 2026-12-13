import type { ConfigContext, ExpoConfig } from 'expo/config';

import { colors } from './src/ui/theme.ts';

// Keep app.json (including local EAS settings) as the base configuration.
export default ({ config }: ConfigContext): ExpoConfig => {
  const { name, slug } = config;
  if (!name || !slug) throw new Error('app.json must define the app name and slug.');
  const base = { ...config, name, slug, backgroundColor: colors.bg };
  if (process.env.APP_VARIANT === 'preview') {
    return {
      ...base,
      name: 'trailOS Preview',
      scheme: 'trailos-preview',
      android: { ...base.android, package: 'com.trailos.app.preview' },
    };
  }
  if (process.env.APP_VARIANT !== 'development') return base;

  return {
    ...base,
    name: 'trailOS Dev',
    scheme: 'trailos-dev',
    android: { ...base.android, package: 'com.trailos.app.dev' },
  };
};
