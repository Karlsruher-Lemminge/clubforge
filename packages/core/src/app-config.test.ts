/** Build-Konfiguration der App (apps/mobile/app.config.ts): Angaben, an denen eine Store-Prüfung sonst scheitert. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

type Manifest = {
  NSPrivacyTracking: boolean;
  NSPrivacyAccessedAPITypes: { NSPrivacyAccessedAPIType: string }[];
  NSPrivacyCollectedDataTypes: { NSPrivacyCollectedDataType: string; NSPrivacyCollectedDataTypeLinked: boolean; NSPrivacyCollectedDataTypeTracking: boolean; NSPrivacyCollectedDataTypePurposes: string[] }[];
};
type Config = {
  name: string;
  android: { blockedPermissions: string[] };
  ios: { infoPlist: Record<string, string>; config: { usesNonExemptEncryption: boolean }; privacyManifests: Manifest };
  plugins: (string | [string, { ios?: { usePrecompiledModules?: boolean } }])[];
  locales: Record<string, { ios: Record<string, string> }>;
};
// als Pfad, nicht als fester Import: core soll die Typen von Expo nicht mitprüfen
const FILE = fileURLToPath(new URL('../../../apps/mobile/app.config.ts', import.meta.url));
const LINKS = { EXPO_PUBLIC_PRIVACY_URL: 'https://example.org/privacy', EXPO_PUBLIC_SUPPORT_URL: 'https://example.org/hilfe', EXPO_PUBLIC_TERMS_URL: 'https://example.org/bedingungen' };

async function build(env: Record<string, string>): Promise<Config> {
  for (const k of ['CF_STORE_BUILD', 'EXPO_PUBLIC_API_URL', 'EXPO_PUBLIC_MULTI_CLUB', 'EXPO_PUBLIC_CLUB_NAME', ...Object.keys(LINKS)]) vi.stubEnv(k, '');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const mod = (await import(/* @vite-ignore */ FILE)) as { default: (c: { config: object }) => Config };
  return mod.default({ config: { name: 'Clubforge', slug: 'clubforge' } });
}

afterEach(() => vi.unstubAllEnvs());

describe('app.config', () => {
  it('bricht den Store-Build ohne Adressen ab und nennt sie', async () => {
    await expect(build({ CF_STORE_BUILD: '1' })).rejects.toThrow(/PRIVACY_URL.*SUPPORT_URL.*TERMS_URL/);
    await expect(build({ CF_STORE_BUILD: '1', ...LINKS, EXPO_PUBLIC_TERMS_URL: 'http://example.org/b' })).rejects.toThrow(/: EXPO_PUBLIC_TERMS_URL fehlt/);
    await expect(build({ CF_STORE_BUILD: '1', ...LINKS })).resolves.toBeTruthy();
  });

  it('nimmt im Store-Build keine vorgebauten Expo-Module (ohne Privacy Manifests)', async () => {
    const props = (c: Config) => c.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-build-properties')![1] as { ios?: { usePrecompiledModules?: boolean } };
    expect(props(await build({ CF_STORE_BUILD: '1', ...LINKS })).ios?.usePrecompiledModules).toBe(false);
    expect(props(await build({})).ios).toBeUndefined();
  });

  it('baut ohne CF_STORE_BUILD auch ohne Adressen', async () => {
    await expect(build({})).resolves.toBeTruthy();
  });

  it('begründet jede Systemabfrage in beiden Sprachen, mit dem Namen der App', async () => {
    const c = await build({});
    expect(Object.keys(c.locales).sort()).toEqual(['de', 'en']);
    for (const l of ['de', 'en']) {
      expect(Object.keys(c.locales[l].ios).sort()).toEqual([
        'NSCalendarsFullAccessUsageDescription', 'NSCalendarsUsageDescription', 'NSCameraUsageDescription', 'NSFaceIDUsageDescription', 'NSLocationWhenInUseUsageDescription', 'NSMotionUsageDescription',
        'NSPhotoLibraryAddUsageDescription', 'NSPhotoLibraryUsageDescription', 'NSRemindersFullAccessUsageDescription', 'NSRemindersUsageDescription',
      ]);
      for (const v of Object.values(c.locales[l].ios)) expect(v).toMatch(/^clubforge /);
    }
    expect(c.ios.infoPlist).toEqual(c.locales.de.ios);
  });

  it('verlangt unter Android keinen Zugriff auf den Kalender und keinen Standort im Hintergrund', async () => {
    for (const env of [{}, { EXPO_PUBLIC_API_URL: 'https://bau.example.org' }]) {
      expect((await build(env as Record<string, string>)).android.blockedPermissions).toEqual([
        'android.permission.READ_CALENDAR', 'android.permission.WRITE_CALENDAR', 'android.permission.ACCESS_BACKGROUND_LOCATION', 'android.permission.FOREGROUND_SERVICE_LOCATION',
      ]);
    }
  });

  it('fragt den Standort nur beim Verwenden der App ab', async () => {
    const c = await build({});
    const keys = [...Object.keys(c.ios.infoPlist), ...Object.keys(c.locales.de.ios), ...Object.keys(c.locales.en.ios)];
    expect(new Set(keys.filter((k) => k.startsWith('NSLocation')))).toEqual(new Set(['NSLocationWhenInUseUsageDescription']));
    const plugin = (c as unknown as { plugins: unknown[] }).plugins.find((p) => Array.isArray(p) && p[0] === 'expo-location') as [string, Record<string, unknown>];
    expect(plugin[1]).toMatchObject({ locationAlwaysAndWhenInUsePermission: false, locationAlwaysPermission: false, isIosBackgroundLocationEnabled: false, isAndroidBackgroundLocationEnabled: false });
  });

  it('nimmt Geteiltes in einer eigenen Activity an, die MainActivity bleibt dafür zu', async () => {
    expect((await build({})).plugins).toContain('./plugins/with-share');
    const { setActivity, ACTIVITY } = createRequire(import.meta.url)('../../../apps/mobile/plugins/with-share.js') as {
      setActivity: (m: object) => { manifest: { application: { activity: { $: Record<string, string>; 'intent-filter'?: { action: { $: Record<string, string> }[]; data: { $: Record<string, string> }[] }[] }[] }[] } };
      ACTIVITY: string;
    };
    const manifest = () => ({ manifest: { application: [{ $: { 'android:name': '.MainApplication' }, activity: [{ $: { 'android:name': '.MainActivity' } }] }] } });
    const once = setActivity(manifest());
    const all = setActivity(once).manifest.application[0].activity; // prebuild --no-clean
    expect(all.map((a) => a.$['android:name'])).toEqual(['.MainActivity', ACTIVITY]);
    const [filter] = all[1]['intent-filter']!;
    expect(filter.action.map((a) => a.$['android:name'])).toEqual(['android.intent.action.SEND', 'android.intent.action.SEND_MULTIPLE']);
    expect(filter.data.map((d) => d.$['android:mimeType'])).toEqual(['text/plain', 'image/*', 'video/*', 'application/*']);
    expect(all[0]['intent-filter']).toBeUndefined();
  });

  it('maskiert Anführungszeichen im Vereinsnamen nur für InfoPlist.strings', async () => {
    const c = await build({ EXPO_PUBLIC_API_URL: 'https://bau.example.org', EXPO_PUBLIC_CLUB_NAME: 'SV "Bau"' });
    expect(c.name).toBe('SV "Bau"');
    expect(c.ios.infoPlist.NSCameraUsageDescription).toMatch(/^SV "Bau" nutzt/);
    expect(c.locales.de.ios.NSCameraUsageDescription).toMatch(/^SV \\"Bau\\" nutzt/);
  });

  it('meldet Exportkontrolle und begründungspflichtige APIs', async () => {
    const c = await build({});
    expect(c.ios.config.usesNonExemptEncryption).toBe(false);
    expect(c.ios.privacyManifests.NSPrivacyAccessedAPITypes.map((t) => t.NSPrivacyAccessedAPIType.replace('NSPrivacyAccessedAPICategory', '')).sort()).toEqual(['DiskSpace', 'FileTimestamp', 'SystemBootTime', 'UserDefaults']);
  });

  it('nennt die erhobenen Daten: mit der Person verknüpft, nur für die Funktion, kein Tracking', async () => {
    const m = (await build({})).ios.privacyManifests;
    expect(m.NSPrivacyTracking).toBe(false);
    for (const d of m.NSPrivacyCollectedDataTypes) {
      expect(d).toMatchObject({ NSPrivacyCollectedDataTypeLinked: true, NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'] });
    }
    const types = m.NSPrivacyCollectedDataTypes.map((d) => d.NSPrivacyCollectedDataType.replace('NSPrivacyCollectedDataType', ''));
    // Schreibweise nach Apples Liste, auch das kleine „or“ in PhotosorVideos
    expect([...types].sort()).toEqual([
      'CrashData', 'CustomerSupport', 'DeviceID', 'EmailAddress', 'EmailsOrTextMessages', 'Name', 'OtherDataTypes', 'OtherDiagnosticData',
      'OtherUserContactInfo', 'OtherUserContent', 'PhoneNumber', 'PhotosorVideos', 'PhysicalAddress', 'PreciseLocation', 'ProductInteraction', 'SearchHistory', 'UserID',
    ]);
    // Die Liste zum Ausfüllen von „App Privacy“ muss dasselbe sagen
    const doc = readFileSync(fileURLToPath(new URL('../../../docs/app-store.md', import.meta.url)), 'utf8');
    expect([...doc.matchAll(/^\| `(\w+)` \|/gm)].map((x) => x[1]).sort()).toEqual([...types].sort());
  });
});
