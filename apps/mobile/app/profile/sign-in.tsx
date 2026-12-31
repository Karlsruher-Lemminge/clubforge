/**
 * Profil › Anmeldewege (SPEC-anmeldung § 6): mit welchen Konten sich die Person anmeldet, weitere verknüpfen, eigene
 * Verknüpfungen lösen. Zuordnungen aus der Mitgliederverwaltung (`origin = source`) bleiben. Nur online.
 */
import { dateLocale, fmtNear } from '@clubforge/core';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { loginErrorText } from '../../src/auth/messages';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { KeyRound, Mail } from '../../src/ui/icons';
import { Button, ConfirmButton, DetailScreen, Skeleton, Text } from '../../src/ui/kit';
import { OfficeText } from '../../src/ui/office-text';
import { IconTile, Panel } from '../../src/ui/profile-kit';
import { SecondStepPanel } from '../../src/ui/second-step';
import { SignInAgain } from '../../src/ui/sign-in-again';
import { useTheme } from '../../src/ui/theme';

interface Identity {
  id: string;
  provider: string;
  label: string;
  email: string | null;
  origin: 'source' | 'login' | 'admin';
  last_used_at: string | null;
}

interface Listing {
  identities: Identity[];
  linkable: { id: string; label: string }[];
  email: { addresses: string[] } | null;
  /** Anmeldung neu genug zum Verknüpfen; ältere Server verlangen das nicht und sagen nichts */
  fresh?: boolean;
  provider_stale?: boolean;
}

export default function Identities() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const [data, setData] = useState<Listing | null>(null);
  // im Web kommt ein gescheitertes Verknüpfen als `?error=<code>` hierher zurück
  const { error: fehler } = useLocalSearchParams<{ error?: string }>();
  const [error, setError] = useState<string | null>(fehler ? loginErrorText(fehler) : null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await auth.apiGet<Listing>('/api/v1/me/identities'));
    } catch (e) {
      setError(showError(e));
    }
  }, [auth, showError]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null); // nicht erst beim Neuladen: das löschte die Meldung gleich wieder
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error && !('status' in e) ? e.message : showError(e));
    } finally {
      setBusy(false);
      await load();
    }
  };

  const muted = { fontSize: FS.md - 1, color: t.muted, lineHeight: 21 };
  return (
    <DetailScreen testID="identities-page" title={tr('profile.identities.title')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 18 }}>
        <Text style={muted}>{tr('profile.identities.subtitle')}</Text>
        {error ? (
          <Text testID="identities-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {error}
          </Text>
        ) : null}
        {!data && !error ? <Skeleton /> : null}
        {data?.email ? (
          <Panel testID="identity-email">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconTile icon={Mail} />
              <Text style={{ flex: 1, fontSize: FS.lg, fontWeight: '700', color: t.text }}>{tr('auth.login.emailMethod')}</Text>
            </View>
            <Text style={muted}>
              {data.email.addresses.length ? tr('profile.identities.emailTo', { addresses: data.email.addresses.join(', ') }) : tr('profile.identities.emailNone')}
            </Text>
          </Panel>
        ) : null}
        {data?.identities.map((i) => (
          <Panel key={i.id} testID={`identity-${i.provider}`}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconTile icon={KeyRound} filled />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{i.label}</Text>
                {i.email ? <Text style={muted}>{i.email}</Text> : null}
              </View>
            </View>
            <Text style={muted}>
              {i.last_used_at ? tr('profile.identities.lastUsed', { day: fmtNear(i.last_used_at, dateLocale(locale)) }) : tr('profile.identities.neverUsed')}
            </Text>
            {i.origin === 'source' ? (
              <OfficeText mailOnly style={muted}>{tr('profile.identities.fromSource')}</OfficeText>
            ) : (
              <View style={{ alignSelf: 'flex-start' }}>
                <ConfirmButton
                  testID={`identity-${i.provider}-unlink`}
                  label={tr('profile.identities.unlink')}
                  confirm={tr('profile.identities.unlinkConfirm')}
                  disabled={busy}
                  onPress={() => void act(() => auth.apiSend('DELETE', `/api/v1/me/identities/${i.id}`))}
                />
              </View>
            )}
          </Panel>
        ))}
        {data?.linkable.length && data.fresh === false ? (
          <SignInAgain
            testID="identities-sign-in"
            body={tr('profile.identities.loginBody')}
            providerStale={data.provider_stale}
            onDone={async () => {
              setError(null);
              await load();
            }}
          />
        ) : data?.linkable.length ? (
          <Panel testID="identities-linkable" dashed>
            <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{tr('profile.identities.add')}</Text>
            <Text style={muted}>{tr('profile.identities.addHint')}</Text>
            {data.linkable.map((m) => (
              <Button key={m.id} testID={`identity-link-${m.id}`} kind="secondary" icon={KeyRound} label={m.label} disabled={busy} onPress={() => void act(() => auth.linkIdentity(m.id))} />
            ))}
          </Panel>
        ) : null}
        <SecondStepPanel />
      </View>
    </DetailScreen>
  );
}
