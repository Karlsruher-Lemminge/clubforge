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

/**
 * Store-Build (CF_STORE_BUILD=1, setzt scripts/testflight.sh): Datenschutz, Support und Nutzungsbedingungen des Herausgebers
 * müssen erreichbar sein, sonst lehnt die Prüfung ab. Fehlt eine Adresse, bricht schon das Lesen der Konfiguration ab, also
 * Prebuild und Bündeln. Alle anderen Builds laufen ohne; die App lässt fehlende Links weg (src/config.ts).
 */
const STORE_LINKS = ['EXPO_PUBLIC_PRIVACY_URL', 'EXPO_PUBLIC_SUPPORT_URL', 'EXPO_PUBLIC_TERMS_URL'];

function checkStoreLinks(): void {
  if (process.env.CF_STORE_BUILD !== '1') return;
  const bad = STORE_LINKS.filter((k) => !/^https:\/\/[^\s/]+\.[^\s/]+/.test(process.env[k] ?? ''));
  if (bad.length) throw new Error(`Store-Build: ${bad.join(', ')} fehlt oder ist keine https-Adresse`);
}

/**
 * Begründungstexte der Systemabfragen. iOS nimmt sie je Sprache aus InfoPlist.strings (`locales`); dort ersetzt es kein
 * $(PRODUCT_NAME), deshalb steht der Name im Text. Face ID, Erinnerungen und Bewegung fragt die App nie ab,
 * aber expo-secure-store, expo-calendar und expo-location enthalten die Aufrufe, und Apple verlangt dafür einen Text. Nach dem
 * Kalender fragt nur iOS 16; ab iOS 17 geht der Dialog zum Eintragen ohne. Den Standort (F-CHAT-10) gibt es nur „beim Verwenden
 * der App“, für „immer“ steht hier bewusst kein Text.
 */
function permissionTexts(app: string): Record<'de' | 'en', Record<string, string>> {
  return {
    de: {
      NSCameraUsageDescription: `${app} nutzt die Kamera, wenn du ein Foto aufnimmst, um es zu teilen oder als Profilbild zu verwenden, und wenn du einen QR-Code scannst.`,
      NSPhotoLibraryUsageDescription: `${app} greift auf deine Fotos zu, wenn du ein Bild in einer Nachricht, an einem Termin oder als Profilbild teilen möchtest.`,
      NSPhotoLibraryAddUsageDescription: `${app} legt ein Bild oder Video in deinen Fotos ab, wenn du es dort sichern möchtest.`,
      NSCalendarsUsageDescription: `${app} trägt einen Termin in deinen Kalender ein, wenn du das am Termin auswählst.`,
      NSCalendarsFullAccessUsageDescription: `${app} fragt deinen Kalender nicht ab. Termine trägst du im Dialog des Systems selbst ein.`,
      NSRemindersUsageDescription: `${app} fragt deine Erinnerungen nicht ab. Die Kalenderbibliothek enthält diese Funktion, die App nutzt sie nicht.`,
      NSRemindersFullAccessUsageDescription: `${app} fragt deine Erinnerungen nicht ab. Die Kalenderbibliothek enthält diese Funktion, die App nutzt sie nicht.`,
      NSLocationWhenInUseUsageDescription: `${app} nutzt deinen Standort nur, während du ihn in einem Chat teilst und die App offen ist. Gespeichert wird nur der letzte Punkt.`,
      NSMotionUsageDescription: `${app} fragt keine Bewegungsdaten ab. Die Standortbibliothek enthält diese Funktion, die App nutzt sie nicht.`,
      NSFaceIDUsageDescription: `${app} fragt Face ID nicht ab. Der sichere Speicher für deine Anmeldung enthält diese Funktion, die App nutzt sie nicht.`,
    },
    en: {
      NSCameraUsageDescription: `${app} uses the camera when you take a photo to share it or to use it as your profile picture, and when you scan a QR code.`,
      NSPhotoLibraryUsageDescription: `${app} accesses your photos when you want to share a picture in a message, with an event or as your profile picture.`,
      NSPhotoLibraryAddUsageDescription: `${app} adds a picture or video to your photos when you choose to save it there.`,
      NSCalendarsUsageDescription: `${app} adds an event to your calendar when you choose to do so.`,
      NSCalendarsFullAccessUsageDescription: `${app} does not read your calendar. You add events yourself in the system dialog.`,
      NSRemindersUsageDescription: `${app} does not ask for your reminders. The calendar library contains this feature, but the app does not use it.`,
      NSRemindersFullAccessUsageDescription: `${app} does not ask for your reminders. The calendar library contains this feature, but the app does not use it.`,
      NSLocationWhenInUseUsageDescription: `${app} uses your location only while you share it in a chat and the app is open. Only the latest point is stored.`,
      NSMotionUsageDescription: `${app} does not ask for motion data. The location library contains this feature, but the app does not use it.`,
      NSFaceIDUsageDescription: `${app} does not ask for Face ID. The secure storage for your sign-in contains this feature, but the app does not use it.`,
    },
  };
}

/** Expo schreibt die Werte ohne Maskierung nach InfoPlist.strings; ein Vereinsname kann Anführungszeichen enthalten. */
const infoPlistStrings = (texts: Record<string, string>) =>
  Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, v.replace(/[\\"]/g, '\\$&')]));

/**
 * Daten, die das Gerät verlassen und auf dem Server des Vereins (Gerätekennung für Mitteilungen: beim Push-Gateway) bleiben.
 * Alle gehören zum Konto, dienen nur der App und keinem Tracking. Was hinter jeder Art steckt und dieselbe Liste für
 * „App Privacy“ in App Store Connect: docs/app-store.md; app-config.test.ts vergleicht beide.
 */
const COLLECTED_DATA = [
  'Name',
  'EmailAddress',
  'PhoneNumber',
  'PhysicalAddress',
  'OtherUserContactInfo',
  'EmailsOrTextMessages',
  'PhotosorVideos', // so schreibt Apple es
  'OtherUserContent',
  'PreciseLocation',
  'CustomerSupport',
  'SearchHistory',
  'UserID',
  'DeviceID',
  'ProductInteraction',
  'CrashData',
  'OtherDiagnosticData',
  'OtherDataTypes',
];

/**
 * Begründungspflichtige APIs (Privacy Manifest). Die Bibliotheken bringen eigene Manifeste mit, die vorgebauten
 * Expo-Module aber nicht bis ins Paket; statisch gelinkter Code zählt zur App. Gründe nach Apples Liste: Dateien der App
 * (C617.1) und ausgewählte Dateien (3B52.1), freier Platz vor dem Schreiben (E174.1), eigene Einstellungen (CA92.1),
 * Zeitmessung (35F9.1). Beim Store-Build führt CocoaPods die Gründe der Bibliotheken dazu (`0A2A.1`, `85F4.1` aus
 * expo-file-system); im fertigen Paket stehen sie deshalb neben diesen.
 */
const PRIVACY_MANIFEST = {
  NSPrivacyTracking: false,
  NSPrivacyCollectedDataTypes: COLLECTED_DATA.map((t) => ({
    NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${t}`,
    NSPrivacyCollectedDataTypeLinked: true,
    NSPrivacyCollectedDataTypeTracking: false,
    NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
  })),
  NSPrivacyAccessedAPITypes: [
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1', '3B52.1'] },
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
  ],
};

export default ({ config }: ConfigContext): ExpoConfig => {
  checkStoreLinks();
  const name = process.env.EXPO_PUBLIC_CLUB_NAME || config.name || 'Clubforge';
  const dark = process.env.EXPO_PUBLIC_CLUB_DARK || INK;
  // Eigene Bundle-ID für lokale Gerätebuilds mit kostenlosem Apple-Team (die Standard-ID gehört einem anderen Team)
  const bundleId = process.env.APP_BUNDLE_ID;
  const multi = process.env.EXPO_PUBLIC_MULTI_CLUB === '1' || !process.env.EXPO_PUBLIC_API_URL;
  // Name unter dem Icon; das Web hat mit web.name einen eigenen
  const appName = multi ? 'clubforge' : name;
  const texts = permissionTexts(appName);
  const plugins = [...(config.plugins ?? [])];
  // Anhänge (F-CHAT-03 AK7, F-EVT-10, F-MEM-04): Fotos aus Kamera und Mediathek; Texte für iOS siehe `permissionTexts`.
  // Dateien (expo-document-picker) brauchen keine Berechtigung. Kein Mikrofon: Videos gibt es nicht.
  plugins.push([
    'expo-image-picker',
    {
      photosPermission: texts.de.NSPhotoLibraryUsageDescription,
      cameraPermission: texts.de.NSCameraUsageDescription,
      microphonePermission: false,
    },
  ]);
  // QR-Code eines Vereins scannen, auf dem Gerät
  plugins.push(['expo-camera', { cameraPermission: texts.de.NSCameraUsageDescription, microphonePermission: false, recordAudioAndroid: false }]);
  // Store-Build: Expo-Module aus den Quellen. Die vorgebauten lassen Privacy Manifests weg, auch das von SDWebImage, das
  // Apple verlangt (Befund am Archiv 0.7.0). Andere Builds bleiben bei den vorgebauten, sie sind deutlich schneller fertig.
  const store = process.env.CF_STORE_BUILD === '1';
  plugins.push(['expo-build-properties', { android: { minSdkVersion: ANDROID_MIN_SDK }, ...(store ? { ios: { usePrecompiledModules: false } } : {}) }]);
  // Karten (SPEC.md § 8.8): MapLibre Native, Kacheln vom Vereinsserver (pmtiles://); keine Berechtigung
  plugins.push('@maplibre/maplibre-react-native');
  // Live-Standort (F-CHAT-10): nur im Vordergrund. Ohne die Angaben trüge das Plugin Texte für „immer“ ein
  plugins.push([
    'expo-location',
    {
      locationWhenInUsePermission: texts.de.NSLocationWhenInUseUsageDescription,
      locationAlwaysAndWhenInUsePermission: false,
      locationAlwaysPermission: false,
      motionUsagePermission: texts.de.NSMotionUsageDescription, // ohne weist Apple den Build ab (ITMS-90683)
      isIosBackgroundLocationEnabled: false,
      isAndroidBackgroundLocationEnabled: false,
      isAndroidForegroundServiceEnabled: false,
    },
  ]);
  // Mitteilungen über das Push-Gateway (CF_NATIVE_PUSH=0 baut ohne) und eigener Android-Release-Schlüssel
  plugins.push(['./plugins/with-native-push', { icon: './assets/brand/icon-notification.png', color: '#d9540c' }]);
  // Teilen aus anderen Apps (CF_SHARE_EXTENSION=0 baut ohne)
  plugins.push('./plugins/with-share');
  plugins.push('./plugins/with-android-signing');
  plugins.push('./plugins/with-android-ping');
  // Exportkontrolle (ITSAppUsesNonExemptEncryption): nur HTTPS und die Kryptografie des Systems (expo-crypto), damit
  // ausgenommen. Auch Mitteilungen entschlüsselt die App mit der Kryptografie des Systems (CryptoKit, push-crypto).
  // Ohne den Eintrag fragt App Store Connect bei jedem Build nach und TestFlight hält ihn zurück.
  let ios = {
    ...config.ios,
    // fastlane/Fastfile: eindeutig je Lauf, siehe dort
    buildNumber: process.env.CF_IOS_BUILD || config.ios?.buildNumber,
    deploymentTarget: IOS_MIN,
    config: { ...config.ios?.config, usesNonExemptEncryption: false },
    // vor den Plugins gesetzt: expo-secure-store behält den vorhandenen Face-ID-Text
    infoPlist: { ...config.ios?.infoPlist, ...texts.de },
    privacyManifests: PRIVACY_MANIFEST,
    ...(bundleId ? { bundleIdentifier: bundleId } : {}),
  };
  // expo-calendar trägt beide ein, der Dialog zum Eintragen (Intent) braucht sie nicht; Standort nie im Hintergrund
  let android: ExpoConfig['android'] = { ...config.android, blockedPermissions: ['android.permission.READ_CALENDAR', 'android.permission.WRITE_CALENDAR', 'android.permission.ACCESS_BACKGROUND_LOCATION', 'android.permission.FOREGROUND_SERVICE_LOCATION'] };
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
    name: appName,
    slug: config.slug ?? 'clubforge',
    ios,
    android,
    locales: { de: { ios: infoPlistStrings(texts.de) }, en: { ios: infoPlistStrings(texts.en) } },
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
