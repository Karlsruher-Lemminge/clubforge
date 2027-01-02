/**
 * „Verein verbinden“ (SPEC-plattform § 5.2): Adresse eingeben, Manifest laden und prüfen, Vorschau mit Logo, Farben
 * und Name, dann Anmeldung über einen der Wege des Vereins (SPEC-anmeldung). Ein schon verbundener Verein wird nur aktiviert.
 */
import { type AccessToken, apiBase, type ClubErrorCode, type ClubManifest, ClubError, diag, findClub, normalizeHost, readableOn, scannedClub } from '@clubforge/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from './insets';

import { createAuth } from '../auth/auth';
import { useBrandingOf } from '../clubs/branding';
import { fetchManifest, useClubs } from '../clubs/context';
import { clubErrorText } from '../clubs/messages';
import { DEMO_HOST } from '../config';
import { useI18n } from '../i18n';
import { ClubforgeMark, LogoImage } from './brand';
import { FAMILY, FS, SERIF } from './fonts';
import { Button, KeyboardAction, KeyboardFormScroll, Text, TextInput } from './kit';
import { LoginMethods, useLoginMethods } from './login-methods';
import { ProblemReportForm } from './problem-report';
import { PublisherLinks } from './publisher';
import { ScanButton } from './scanner';
import { useTheme } from './theme';

type Phase = 'input' | 'checking' | 'preview' | 'connecting';
/** Code, damit die Meldung der Sprache folgt; freier Text nur für die Anmeldung selbst. */
type ConnectProblem = { code: ClubErrorCode } | { text: string };

export function ConnectClubScreen({ initialHost }: { initialHost?: string }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useI18n();
  const { list, switchTo, connect, cancelAdd } = useClubs();
  const [focused, setFocused] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [input, setInput] = useState(initialHost ?? '');
  const [phase, setPhase] = useState<Phase>('input');
  const [host, setHost] = useState<string | null>(null);
  const [manifest, setManifest] = useState<ClubManifest | null>(null);
  const previewBranding = useBrandingOf(manifest);
  const [problem, setProblem] = useState<ConnectProblem | null>(null);
  const token = useRef(0); // verwirft Antworten, wenn inzwischen eine neue Adresse geprüft wird
  const error = problem == null ? null : 'code' in problem ? clubErrorText(problem.code) : problem.text;

  // Hier ist niemand angemeldet, auch wenn ein anderer Verein verbunden bleibt: Dessen Protokoll gehört nicht in einen
  // Bericht von dieser Seite, und was hier scheitert, geht auf die Person über, die sich danach anmeldet
  useEffect(() => diag.setOwner(null), []);

  const check = async (value: string) => {
    const mine = ++token.current;
    setProblem(null);
    setManifest(null);
    let h: string;
    try {
      h = normalizeHost(value);
    } catch (e) {
      setProblem({ code: e instanceof ClubError ? e.code : 'invalid_host' });
      return;
    }
    if (findClub(list, h)) {
      switchTo(h); // schon verbunden: nur aktivieren
      return;
    }
    setPhase('checking');
    try {
      const m = await fetchManifest(h);
      if (mine !== token.current) return;
      setHost(h);
      setManifest(m);
      setPhase('preview');
    } catch (e) {
      if (mine !== token.current) return;
      const code = e instanceof ClubError ? e.code : 'unreachable';
      diag.log('club.connect_failed', { code });
      setProblem({ code });
      setPhase('input');
    }
  };

  // Deep Link `org.clubforge.app://join?host=…`: Adresse ist vorausgefüllt und wird gleich geprüft
  useEffect(() => {
    if (initialHost) void check(initialHost);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialHost]);

  const auth = useMemo(() => (host && manifest ? createAuth({ host, apiBase: apiBase(manifest), manifest }, () => undefined) : null), [host, manifest]);
  const done = (tokens: AccessToken) => {
    if (host && manifest) connect(host, manifest, tokens.member_id);
  };

  const preview = manifest ? previewBranding : null;
  const busy = phase === 'checking';
  const showPreview = (phase === 'preview' || phase === 'connecting') && preview && manifest;
  return (
    <View style={[styles.fill, { backgroundColor: t.bg, paddingTop: insets.top }]}>
      <KeyboardFormScroll contentContainerStyle={styles.scroll}>
        <View style={styles.box}>
          <View style={styles.hero}>
            <ClubforgeMark size={showPreview ? 56 : 84} />
            <Text style={[styles.wordmark, { color: t.text }]}>clubforge</Text>
          </View>
          <View style={{ gap: 8 }}>
            <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
              {tr('auth.connect.title')}
            </Text>
            <Text style={[styles.sub, { color: t.muted }]}>{tr('auth.connect.body')}</Text>
          </View>

          <View style={[styles.inputRow, { backgroundColor: t.surface, borderColor: focused ? t.primary : t.border }, focused && { borderWidth: 2, paddingHorizontal: 13 }]}>
            <Text style={[styles.prefix, { color: t.muted }]}>https://</Text>
            <TextInput
              testID="club-host-input"
              accessibilityLabel={tr('auth.connect.host')}
              value={input}
              onChangeText={(v) => {
                setInput(v);
                if (phase === 'preview') setPhase('input');
              }}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              keyboardType="url"
              returnKeyType="go"
              placeholder={tr('auth.connect.placeholder')}
              placeholderTextColor={t.muted}
              editable={!busy}
              onSubmitEditing={() => void check(input)}
              style={[styles.input, { color: t.text }, Platform.OS === 'web' && ({ outlineStyle: 'none' } as object)]}
            />
          </View>

          {error ? (
            <Text testID="club-error" accessibilityRole="alert" style={[styles.error, { color: t.danger }]}>
              {error}
            </Text>
          ) : null}

          {/* Vorschau: hier zeigt die Karte das Aussehen des Vereins, nicht das von clubforge */}
          {showPreview ? (
            <View testID="club-preview" style={[styles.card, { backgroundColor: preview.colors.light.navy }]}>
              <View style={styles.logoBox}>{preview.logo ? <LogoImage uri={preview.logo} size={72} /> : null}</View>
              <Text testID="club-preview-name" style={[styles.cardName, { color: readableOn(preview.colors.light.navy) }]}>
                {manifest.club.name}
              </Text>
              <Text style={[styles.cardHost, { color: readableOn(preview.colors.light.navy) }]}>{host}</Text>
              <View style={styles.swatches}>
                {[preview.colors.light.primary, preview.colors.light.navy, preview.colors.light.accent].map((c) => (
                  <View key={c} style={[styles.swatch, { backgroundColor: c }]} />
                ))}
              </View>
            </View>
          ) : null}

          <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 4 }}>
            {showPreview && auth ? (
              <ConnectMethods auth={auth} manifest={manifest} accent={preview.colors.light.primary} onToken={done} onError={(m) => setProblem(m ? { text: m } : null)} />
            ) : (
              <KeyboardAction>
                <Button testID="club-check" label={phase === 'checking' ? tr('auth.connect.checking') : tr('common.next')} disabled={busy} style={{ minHeight: 52 }} onPress={() => void check(input)} />
              </KeyboardAction>
            )}
            {/* Gescannt geht es denselben Weg wie eingegeben: erst die Vorschau, verbunden wird nie von selbst */}
            {showPreview ? null : (
              <ScanButton<string>
                testID="club-scan"
                disabled={busy}
                read={(data) => {
                  const found = scannedClub(data);
                  return found ? { found } : { wrong: tr('auth.scan.notClub') };
                }}
                onScan={(h) => {
                  setInput(h);
                  void check(h);
                }}
              />
            )}
            {DEMO_HOST && !showPreview ? (
              <Button
                testID="club-demo"
                kind="secondary"
                label={tr('auth.store.demo')}
                disabled={busy}
                style={{ minHeight: 48 }}
                onPress={() => {
                  setInput(DEMO_HOST);
                  void check(DEMO_HOST);
                }}
              />
            ) : null}
            {list.clubs.length > 0 ? <Button testID="club-cancel" kind="secondary" label={tr('common.cancel')} onPress={cancelAdd} /> : null}
            {/* Vor der Anmeldung gibt es keinen Empfänger: hier nur teilen oder kopieren */}
            {reporting ? null : <Button testID="connect-report" kind="secondary" label={tr('diag.report')} onPress={() => setReporting(true)} />}
          </View>
          {reporting ? <ProblemReportForm /> : null}
          <PublisherLinks />
        </View>
      </KeyboardFormScroll>
    </View>
  );
}

function ConnectMethods(props: {
  auth: ReturnType<typeof createAuth>;
  manifest: ClubManifest;
  accent: string;
  onToken: (t: AccessToken) => void;
  onError: (m: string | null) => void;
}) {
  const { t: tr } = useI18n();
  const t = useTheme();
  const methods = useLoginMethods(props.auth.apiBase, props.manifest);
  if (methods === null) return null;
  if (!methods.length) return <Text style={[styles.sub, { color: t.muted }]}>{tr('auth.login.noMethods')}</Text>;
  return <LoginMethods auth={props.auth} methods={methods} onToken={props.onToken} onError={props.onError} accent={props.accent} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  box: { width: '100%', maxWidth: 380, gap: 20 },
  hero: { alignItems: 'flex-start', gap: 12 },
  wordmark: { fontFamily: SERIF, fontWeight: '700', fontSize: FS.xxl, letterSpacing: -0.3 },
  title: { fontFamily: SERIF, fontWeight: '700', fontSize: 32, lineHeight: 36, letterSpacing: -0.3 },
  sub: { fontSize: FS.md, lineHeight: 22 },
  inputRow: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, minHeight: 52 },
  prefix: { fontSize: FS.md },
  input: { flex: 1, fontSize: FS.md, minHeight: 48, paddingLeft: 2 },
  error: { fontSize: FS.md, lineHeight: 22 },
  card: { alignSelf: 'stretch', alignItems: 'center', gap: 6, padding: 18, borderRadius: 16 },
  logoBox: { width: 96, height: 96, alignItems: 'center', justifyContent: 'center' },
  cardName: { fontFamily: FAMILY.display, fontSize: FS.xl, textAlign: 'center' },
  cardHost: { fontSize: FS.sm, opacity: 0.85 },
  swatches: { flexDirection: 'row', gap: 8, marginTop: 4 },
  swatch: { width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)' },
});
