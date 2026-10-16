/**
 * Erster Start auf einem Gerät (F-AUTH-04): Bis die erste vollständige Synchronisation durch ist, fehlen alle Daten, auch
 * die eigene Einstellung. Bis dahin ein Ladezustand statt eines leeren Kalenders, danach einmal zur Seite /willkommen,
 * wenn das Onboarding noch offen ist.
 */
import { Q_MY_SETTING } from '@clubforge/core';
import { usePowerSync, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useMe } from '../session';
import { FS } from './fonts';
import { Text } from './kit';
import { useTheme } from './theme';

export function OnboardingGate({ children }: { children: ReactNode }) {
  const status = useStatus();
  const db = usePowerSync();
  const me = useMe();
  const sent = useRef(false);
  useEffect(() => {
    if (status.hasSynced !== true || sent.current) return;
    sent.current = true;
    // Frisch aus der Datenbank lesen: Eine beobachtete Abfrage läuft nach dem Sync erst verzögert neu, ihr altes, leeres
    // Ergebnis schickte sonst auch Personen mit erledigtem Onboarding zur Begrüßung (vor allem bei kleinem Sync).
    void db.getOptional<{ onboarded_at: string | null }>(Q_MY_SETTING, [me]).then((r) => {
      if (!r?.onboarded_at) router.replace('/willkommen' as never);
    });
  }, [status.hasSynced, db, me]);
  // undefined: Der Stand wird noch aus der lokalen Datenbank gelesen; schon synchronisierte Geräte zeigen sofort ihre Daten
  // Offline sagt das Banner der Kopfleiste (nach kurzer Wartezeit); hier nur der Ladezustand
  if (status.hasSynced === false) return <FirstSync fraction={status.downloadProgress?.downloadedFraction} />;
  return <>{children}</>;
}

function FirstSync({ fraction }: { fraction?: number }) {
  const t = useTheme();
  const percent = fraction ? ` ${Math.floor(fraction * 100)} %` : '';
  return (
    <View testID="first-sync" accessibilityLiveRegion="polite" style={{ alignItems: 'center', gap: 10, paddingVertical: 48, paddingHorizontal: 16 }}>
      <ActivityIndicator color={t.primary} />
      <Text testID="first-sync-text" style={{ color: t.text, fontSize: FS.md, textAlign: 'center' }}>
        {`Deine Daten werden geladen …${percent}`}
      </Text>
      <Text style={{ color: t.muted, fontSize: FS.sm, textAlign: 'center', maxWidth: 420 }}>
        Beim ersten Start auf einem Gerät dauert das einen Moment. Danach ist alles auch offline da.
      </Text>
    </View>
  );
}
