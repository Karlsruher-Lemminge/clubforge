/**
 * Erweitert app.json um die Vereinsmarke aus den Umgebungsvariablen (SPEC-v2 § 1: ein Produkt, Branding pro Verein).
 * Dieselben EXPO_PUBLIC_CLUB_*-Werte nutzt die App zur Laufzeit (src/config.ts); hier prägen sie Seitentitel,
 * App-Name und Manifest. Ohne Werte bleibt es bei „Clubforge“.
 *
 * Mehrvereins-App (EXPO_PUBLIC_MULTI_CLUB=1 oder keine feste EXPO_PUBLIC_API_URL): Auf dem Gerät heißt sie „clubforge“
 * und trägt das clubforge-Icon samt Startbild (assets/brand, Skript scripts/build-brand-assets.sh). Das Vereinsdesign
 * kommt erst mit dem Verein. Web und Einzel-Vereins-Builds behalten Vereinsname und -farben.
 */
import type { ConfigContext, ExpoConfig } from 'expo/config';

const INK = '#1b1714';
const PAPER = '#f6f1e9';
const DARK_PAGE = '#14110f';

export default ({ config }: ConfigContext): ExpoConfig => {
  const name = process.env.EXPO_PUBLIC_CLUB_NAME || config.name || 'Clubforge';
  const dark = process.env.EXPO_PUBLIC_CLUB_DARK || '#021934';
  // Eigene Bundle-ID für lokale Gerätebuilds mit kostenlosem Apple-Team (die Standard-ID gehört einem anderen Team)
  const bundleId = process.env.APP_BUNDLE_ID;
  const multi = process.env.EXPO_PUBLIC_MULTI_CLUB === '1' || !process.env.EXPO_PUBLIC_API_URL;
  const plugins = [...(config.plugins ?? [])];
  let ios = bundleId ? { ...config.ios, bundleIdentifier: bundleId } : config.ios;
  let android = config.android;
  if (multi) {
    ios = { ...ios, icon: './assets/brand/icon.png' };
    android = {
      ...android,
      adaptiveIcon: {
        foregroundImage: './assets/brand/icon-foreground.png',
        monochromeImage: './assets/brand/icon-monochrome.png',
        backgroundColor: INK,
      },
    };
    plugins.push([
      'expo-splash-screen',
      {
        image: './assets/brand/splash.png',
        imageWidth: 144,
        backgroundColor: PAPER,
        dark: { image: './assets/brand/splash.png', backgroundColor: DARK_PAGE },
      },
    ]);
  }
  return {
    ...config,
    // „name“ ist der Name unter dem Icon; das Web hat mit web.name einen eigenen
    name: multi ? 'clubforge' : name,
    slug: config.slug ?? 'clubforge',
    ios,
    android,
    plugins,
    web: {
      ...config.web,
      name,
      shortName: name,
      themeColor: dark,
      backgroundColor: dark,
    },
  };
};
