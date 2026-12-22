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
// Mindestversionen (SPEC-v2 § 3.8, B7): iOS gibt expo-modules-core des SDK vor (SDK 57: 16.4), hier nur festgeschrieben,
// damit ein SDK-Update mit höherer Grenze beim Build auffällt. Android setzt das Projekt selbst (Expo-Standard: API 24).
const IOS_MIN = '16.4';
const ANDROID_MIN_SDK = 29;

export default ({ config }: ConfigContext): ExpoConfig => {
  const name = process.env.EXPO_PUBLIC_CLUB_NAME || config.name || 'Clubforge';
  const dark = process.env.EXPO_PUBLIC_CLUB_DARK || INK;
  // Eigene Bundle-ID für lokale Gerätebuilds mit kostenlosem Apple-Team (die Standard-ID gehört einem anderen Team)
  const bundleId = process.env.APP_BUNDLE_ID;
  const multi = process.env.EXPO_PUBLIC_MULTI_CLUB === '1' || !process.env.EXPO_PUBLIC_API_URL;
  const plugins = [...(config.plugins ?? [])];
  // Anhänge (F-CHAT-03 AK7, F-EVT-10, F-MEM-04): Fotos aus Kamera und Mediathek; Texte für iOS (Info.plist) auf Deutsch.
  // Dateien (expo-document-picker) brauchen keine Berechtigung. Kein Mikrofon: Videos gibt es nicht.
  plugins.push([
    'expo-image-picker',
    {
      photosPermission: '$(PRODUCT_NAME) greift auf deine Fotos zu, wenn du ein Bild in einer Nachricht, an einem Termin oder als Profilbild teilen möchtest.',
      cameraPermission: '$(PRODUCT_NAME) nutzt die Kamera, wenn du ein Foto aufnimmst, um es zu teilen oder als Profilbild zu verwenden.',
      microphonePermission: false,
    },
  ]);
  plugins.push(['expo-build-properties', { android: { minSdkVersion: ANDROID_MIN_SDK } }]);
  // Karten (SPEC.md § 8.8): MapLibre Native, Kacheln vom Vereinsserver (pmtiles://); kein Standort, keine Berechtigung
  plugins.push('@maplibre/maplibre-react-native');
  // Exportkontrolle (ITSAppUsesNonExemptEncryption): nur HTTPS und die Kryptografie des Systems (expo-crypto), damit
  // ausgenommen; ohne den Eintrag fragt App Store Connect bei jedem Build nach und TestFlight hält ihn zurück.
  let ios = {
    ...config.ios,
    deploymentTarget: IOS_MIN,
    config: { ...config.ios?.config, usesNonExemptEncryption: false },
    ...(bundleId ? { bundleIdentifier: bundleId } : {}),
  };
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
