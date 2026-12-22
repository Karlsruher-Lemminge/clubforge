/** Config-Plugins der App (apps/mobile/plugins): die Teile, deren Fehler erst auf dem Gerät auffielen. */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const load = createRequire(fileURLToPath(new URL('../../../apps/mobile/package.json', import.meta.url)));
type Manifest = { manifest: { $: Record<string, string>; application: { $: Record<string, string>; service?: { $: Record<string, string> }[] }[] } };
const signing = load('./plugins/with-android-signing') as { addSigning(gradle: string): string };
const push = load('./plugins/with-native-push') as {
  keychainGroups(existing: string[] | undefined, bundleId: string): string[];
  setService(m: Manifest): Manifest;
  OWN_SERVICE: string;
  EXPO_SERVICE: string;
};

const GRADLE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`;

describe('Config-Plugins', () => {
  it('trägt den Release-Schlüssel genau einmal ein und lässt Debug in Ruhe', () => {
    const once = signing.addSigning(GRADLE);
    expect(once.match(/CF_ANDROID_SIGNING/g)).toHaveLength(1);
    expect(once).toContain("signingConfig signingConfigs.findByName('release') ?: signingConfigs.debug");
    expect(once).toMatch(/debug \{\n {12}signingConfig signingConfigs\.debug\n/);
    expect(signing.addSigning(once)).toBe(once);
  });

  it('bricht ab, wenn sich die Vorlage geändert hat', () => {
    expect(() => signing.addSigning('android {}')).toThrow(/Vorlage/);
  });

  it('lässt die eigene App-ID an erster Stelle, damit das Refresh-Token nicht in die gemeinsame Gruppe fällt', () => {
    const own = '$(AppIdentifierPrefix)org.example.app';
    expect(push.keychainGroups(undefined, 'org.example.app')).toEqual([own, `${own}.pushkeys`]);
    const once = push.keychainGroups(['andere'], 'org.example.app');
    expect(once).toEqual([own, 'andere', `${own}.pushkeys`]);
    expect(push.keychainGroups(once, 'org.example.app')).toEqual(once);
  });

  it('ersetzt den Dienst von expo-notifications, auch beim zweiten Lauf', () => {
    const m: Manifest = { manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication' } }] } };
    const services = push.setService(push.setService(m)).manifest.application[0].service ?? [];
    expect(services.map((s) => [s.$['android:name'], s.$['tools:node']])).toEqual([
      [push.EXPO_SERVICE, 'remove'],
      [push.OWN_SERVICE, undefined],
    ]);
  });
});
