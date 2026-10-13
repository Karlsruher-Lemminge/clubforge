/**
 * Erweitert app.json um die Vereinsmarke aus den Umgebungsvariablen (SPEC-v2 § 1: ein Produkt, Branding pro Verein).
 * Dieselben EXPO_PUBLIC_CLUB_*-Werte nutzt die App zur Laufzeit (src/config.ts); hier prägen sie Seitentitel,
 * App-Name und Manifest. Ohne Werte bleibt es bei „Clubforge“.
 */
import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const name = process.env.EXPO_PUBLIC_CLUB_NAME || config.name || 'Clubforge';
  const dark = process.env.EXPO_PUBLIC_CLUB_DARK || '#021934';
  return {
    ...config,
    name,
    slug: config.slug ?? 'clubforge',
    web: {
      ...config.web,
      name,
      shortName: name,
      themeColor: dark,
      backgroundColor: dark,
    },
  };
};
