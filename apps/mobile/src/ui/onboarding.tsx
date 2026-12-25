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

import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { Text } from './kit';
import { accentText, CARD_RADIUS, useTheme } from './theme';

export function OnboardingGate({ children, redirect = true }: { children: ReactNode; /** aus: nur den ersten Sync abwarten (neben einem geöffneten Termin) */ redirect?: boolean }) {
  const status = useStatus();
  const db = usePowerSync();
  const me = useMe();
  const sent = useRef(false);
  useEffect(() => {
    if (!redirect || status.hasSynced !== true || sent.current) return;
    // Frisch aus der Datenbank lesen: Eine beobachtete Abfrage läuft nach dem Sync erst verzögert neu, ihr altes, leeres
    // Ergebnis schickte sonst auch Personen mit erledigtem Onboarding zur Begrüßung (vor allem bei kleinem Sync).
    // Entschieden wird erst, wenn der eigene Mitgliedseintrag da ist: Nach Abmelden und neuer Anmeldung meldet der Status
    // noch „synchronisiert“, während die Datenbank geleert ist; ohne diese Prüfung kam die Begrüßung bei jeder Anmeldung.
    void Promise.all([
      db.getOptional<{ id: string }>('SELECT id FROM member WHERE id = ?', [me]),
      db.getOptional<{ onboarded_at: string | null }>(Q_MY_SETTING, [me]),
    ]).then(([self, r]) => {
      if (!self || sent.current) return;
      sent.current = true;
      if (!r?.onboarded_at) router.replace('/willkommen' as never);
    });
  }, [redirect, status.hasSynced, status.lastSyncedAt, db, me]);
  // undefined: Der Stand wird noch aus der lokalen Datenbank gelesen; schon synchronisierte Geräte zeigen sofort ihre Daten
  // Offline sagt das Banner der Kopfleiste (nach kurzer Wartezeit); hier nur der Ladezustand
  if (status.hasSynced === false) return <FirstSync fraction={status.downloadProgress?.downloadedFraction} />;
  return <>{children}</>;
}

function FirstSync({ fraction }: { fraction?: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const percent = fraction ? ` ${Math.floor(fraction * 100)} %` : '';
  return (
    <View testID="first-sync" accessibilityLiveRegion="polite" style={{ paddingVertical: 48, paddingHorizontal: 16, alignItems: 'center' }}>
      <View style={{ width: '100%', maxWidth: 420, gap: 10, padding: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <ActivityIndicator color={accentText(t)} />
          <Text testID="first-sync-text" style={{ flex: 1, color: t.text, fontSize: FS.md }}>
            {tr('onboarding.sync.loading', { percent })}
          </Text>
        </View>
        {/* Fortschritt nur, wenn PowerSync ihn meldet; sonst genügt der Kreisel */}
        {fraction ? (
          <View style={{ height: 4, borderRadius: 1, backgroundColor: t.divider, overflow: 'hidden' }}>
            <View style={{ height: 4, width: `${Math.min(100, Math.floor(fraction * 100))}%`, backgroundColor: accentText(t) }} />
          </View>
        ) : null}
        <Text style={{ color: t.muted, fontSize: FS.sm }}>{tr('onboarding.sync.hint')}</Text>
      </View>
    </View>
  );
}
