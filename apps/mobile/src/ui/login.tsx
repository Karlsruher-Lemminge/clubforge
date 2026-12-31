import { fmtTerms, type Msg } from '@clubforge/core';
import { useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import { loginError } from '../auth/messages';
import { serverNext } from '../auth/server-next';
import { useBranding } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { Logo } from './brand';
import { FS } from './fonts';
import { ClubSwitcher } from './club-switcher';
import { TriangleAlert } from './icons';
import { Button, KeyboardFormScroll, Text } from './kit';
import { LoginMethods, useLoginMethods } from './login-methods';
import { OfficeLine } from './office-text';
import { accentText, CARD_RADIUS, FONT, headerBg, useTheme } from './theme';

/** Web: Der Server leitet bei Login-Fehlern auf /login?error=<code> (server/clubforge/auth.py); nur der Code steht in der URL. */
function errorCodeFromUrl(): string | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location.pathname.startsWith('/login')) return null;
  return new URLSearchParams(window.location.search).get('error') ?? (serverNext() ? null : 'login_failed'); // wartet eine Seite des Servers, ist nichts gescheitert
}

/**
 * Anmeldung (Entwurf „Startblock“): oben Logo bzw. Wortmarke des Vereins und der Leitsatz, unten Hinweis, Fehler und der
 * Knopf. Läuft vor dem Login, also nur mit der Marke aus dem Manifest (`useBranding`), ohne Vereinskonfiguration aus dem
 * Sync. Hell auf der Kopffarbe des Vereins (wie bisher), dunkel auf dem Seitenhintergrund.
 */
export function LoginScreen({ reason, lost }: { reason?: Msg; lost?: boolean }) {
  const { auth, club, signedIn } = useSession();
  const methods = useLoginMethods(auth.apiBase, club.manifest);
  const brand = useBranding();
  const t = useTheme();
  const { t: tr } = useI18n();
  const { multi, active } = useClubs();
  const office = (club.manifest ?? active?.manifest)?.member_office;
  // Im Web liefert dieselbe Herkunft die Seite immer, auch bevor ein Verein gespeichert ist (erster Besuch)
  const privacyUrl = active?.manifest?.legal?.privacy ?? (Platform.OS === 'web' ? '/privacy' : null);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [urlCode] = useState(errorCodeFromUrl);
  const fromUrl = urlCode ? loginError(urlCode) : null;
  const shownReason = [reason ? tr(reason.key, reason.vars) : '', lost ? tr('appAccount.restore.lost') : ''].filter(Boolean).join(' ');
  const fg = t.dark ? t.text : t.onNavy;
  const muted = t.dark ? t.muted : t.mutedOnNavy;
  const alertBox = [styles.problem, { borderColor: t.signal, backgroundColor: t.dark ? t.surface : 'transparent' }];
  return (
    <KeyboardFormScroll style={{ flex: 1, backgroundColor: headerBg(t) }} contentContainerStyle={styles.fill}>
      <View style={styles.top}>
        <Logo size={200} />
        {/* Mit Logo steht der Name schon darin (Wortmarke): nur für Screenreader */}
        <Text accessibilityRole="header" style={brand.logo ? styles.srOnly : [FONT.title, styles.brand, { color: fg }]}>
          {brand.name}
        </Text>
        <Text style={[styles.sub, { color: muted }]}>{fmtTerms(tr('auth.login.tagline'), brand.terms)}</Text>
      </View>
      <View style={styles.bottom}>
        {shownReason ? (
          <View accessibilityRole="alert" style={alertBox}>
            <TriangleAlert size={22} color={t.signal} strokeWidth={2} />
            <Text style={[styles.problemHint, { color: fg, flex: 1 }]}>{shownReason}</Text>
          </View>
        ) : null}
        {fromUrl && !error ? (
          <View testID="login-error" accessibilityRole="alert" style={alertBox}>
            <TriangleAlert size={22} color={t.signal} strokeWidth={2} />
            <View style={{ flex: 1, gap: 6 }}>
              <Text style={[styles.problemTitle, { color: fg }]}>{fromUrl.title}</Text>
              <OfficeLine email={office} linkColor={fg} style={[styles.problemHint, { color: muted }]}>{fromUrl.hint}</OfficeLine>
            </View>
          </View>
        ) : null}
        {error ? (
          <View accessibilityRole="alert" style={alertBox}>
            <TriangleAlert size={22} color={t.signal} strokeWidth={2} />
            <OfficeLine email={office} linkColor={fg} style={[styles.problemHint, { color: fg, flex: 1 }]}>{error}</OfficeLine>
          </View>
        ) : null}
        {methods === null ? null : methods.length ? (
          <LoginMethods
            auth={auth}
            methods={methods}
            onToken={signedIn}
            onError={setError}
            onNavy={!t.dark}
            accent={t.dark ? undefined : t.accent}
          />
        ) : (
          <Text testID="login-none" style={[styles.problemHint, { color: fg, textAlign: 'center' }]}>
            {tr('auth.login.noMethods')}
          </Text>
        )}
        <Text style={[styles.where, { color: muted }]}>{tr('auth.login.where', { club: brand.name })}</Text>
        {multi ? (
          <>
            <Button testID="club-switcher" kind="secondary" onNavy={!t.dark} label={tr('auth.login.switchClub')} onPress={() => setSwitching(true)} style={{ minHeight: 48 }} />
            <ClubSwitcher visible={switching} onClose={() => setSwitching(false)} />
          </>
        ) : null}
        {privacyUrl ? (
          <Text testID="login-privacy" accessibilityRole="link" style={[styles.link, { color: t.dark ? accentText(t) : t.onNavy }]} onPress={() => void Linking.openURL(privacyUrl)}>
            {tr('auth.privacy')}
          </Text>
        ) : null}
      </View>
    </KeyboardFormScroll>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1, paddingHorizontal: 24 },
  top: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingTop: 24 },
  bottom: { width: '100%', maxWidth: 420, alignSelf: 'center', gap: 12, paddingBottom: 20 },
  brand: { fontSize: FS.xxxl, lineHeight: 44, textAlign: 'center' },
  sub: { fontSize: FS.lg, textAlign: 'center', lineHeight: 24, maxWidth: 280 },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  problem: { flexDirection: 'row', gap: 12, paddingVertical: 14, paddingHorizontal: 16, borderRadius: CARD_RADIUS, borderWidth: 1 },
  problemTitle: { fontSize: FS.lg - 1, fontWeight: '700', lineHeight: 22 },
  problemHint: { fontSize: FS.md - 1, lineHeight: 21 },
  where: { fontSize: FS.sm, textAlign: 'center', lineHeight: 20 },
  // Tippfläche 44 px hoch (NF-A11Y-01)
  link: { fontSize: FS.sm, lineHeight: 20, textDecorationLine: 'underline', textAlign: 'center', paddingVertical: 12 },
});
