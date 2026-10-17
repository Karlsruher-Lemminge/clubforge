import { fmtTerms } from '@clubforge/core';
import { useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import { loginError } from '../auth/messages';
import { useBranding } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { Logo } from './brand';
import { FAMILY, FS } from './fonts';
import { ClubSwitcher } from './club-switcher';
import { Button, Text } from './kit';

/** Web: Der Server leitet bei Login-Fehlern auf /anmelden?fehler=<code> (server/clubforge/auth.py); nur der Code steht in der URL. */
function errorCodeFromUrl(): string | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location.pathname.startsWith('/anmelden')) return null;
  return new URLSearchParams(window.location.search).get('fehler') ?? 'login_failed';
}

/** Anmeldung auf Navy: Logo oder Wortmarke und ein klarer Knopf. */
export function LoginScreen({ reason }: { reason?: string }) {
  const { login } = useSession();
  const brand = useBranding();
  const { t: tr } = useI18n();
  const { multi, active } = useClubs();
  // Im Web liefert dieselbe Herkunft die Seite immer, auch bevor ein Verein gespeichert ist (erster Besuch)
  const privacyUrl = active?.manifest?.legal?.privacy ?? (Platform.OS === 'web' ? '/datenschutz' : null);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [urlCode] = useState(errorCodeFromUrl);
  const fromUrl = urlCode ? loginError(urlCode) : null;
  // Der Satz kommt aus der Sitzung und steht dort fest auf Deutsch
  const shownReason = reason === 'Server nicht erreichbar.' ? tr('auth.login.serverDown') : reason;
  return (
    <View style={[styles.fill, { backgroundColor: brand.colors.light.navy }]}>
      <View style={styles.box}>
        <Logo size={120} />
        {/* Mit Logo steht der Name schon darin (Wortmarke): nur für Screenreader */}
        <Text accessibilityRole="header" style={brand.logo ? styles.srOnly : styles.brand}>
          {brand.name}
        </Text>
        <Text style={styles.sub}>{fmtTerms(tr('auth.login.tagline'), brand.terms)}</Text>
        {shownReason ? (
          <Text accessibilityRole="alert" style={styles.reason}>
            {shownReason}
          </Text>
        ) : null}
        {fromUrl && !error ? (
          <View testID="login-error" accessibilityRole="alert" style={styles.problem}>
            <Text style={styles.problemTitle}>{fromUrl.title}</Text>
            <Text style={styles.problemHint}>{fromUrl.hint}</Text>
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.reason}>
            {error}
          </Text>
        ) : null}
        <View style={{ alignSelf: 'stretch', marginTop: 8 }}>
          <Button
            testID="login"
            label={fromUrl || error ? tr('auth.login.signInAgain') : tr('auth.login.signIn')}
            color={brand.colors.light.accent}
            style={{ minHeight: 52 }}
            onPress={() => login().catch((e) => setError(String(e?.message ?? e)))}
          />
        </View>
        {privacyUrl ? (
          <Text testID="login-privacy" accessibilityRole="link" style={styles.link} onPress={() => void Linking.openURL(privacyUrl)}>
            {tr('auth.privacy')}
          </Text>
        ) : null}
        {multi ? (
          <View style={{ alignSelf: 'stretch' }}>
            <Button testID="club-switcher" kind="secondary" onNavy label={tr('auth.login.switchClub')} onPress={() => setSwitching(true)} />
            <ClubSwitcher visible={switching} onClose={() => setSwitching(false)} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  box: { width: '100%', maxWidth: 380, gap: 12, alignItems: 'center' },
  brand: { fontFamily: FAMILY.display, color: '#ffffff', fontSize: FS.xxxl, textAlign: 'center' },
  sub: { color: '#c9dceb', fontSize: FS.md, textAlign: 'center', lineHeight: 22 },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  problem: { alignSelf: 'stretch', gap: 4, padding: 14, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.08)' },
  problemTitle: { color: '#ffffff', fontFamily: FAMILY.bold, fontSize: FS.md, lineHeight: 22 },
  problemHint: { color: '#c9dceb', fontSize: FS.md, lineHeight: 22 },
  reason: { color: '#ffd6d6', fontSize: FS.md, textAlign: 'center' },
  link: { color: '#c9dceb', fontSize: FS.sm, textDecorationLine: 'underline', marginTop: 4 },
});
