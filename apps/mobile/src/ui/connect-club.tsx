/**
 * „Verein verbinden“ (SPEC-plattform § 5.2): Adresse eingeben, Manifest laden und prüfen, Vorschau mit Logo, Farben
 * und Name, dann Anmeldung (PKCE, prompt=login) beim Verein. Ein schon verbundener Verein wird nur aktiviert.
 */
import { apiBase, type ClubManifest, ClubError, findClub, normalizeHost } from '@clubforge/core';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { createAuth } from '../auth/auth';
import { brandingOf } from '../clubs/branding';
import { fetchManifest, useClubs } from '../clubs/context';
import { clubErrorText } from '../clubs/messages';
import { LogoImage } from './brand';
import { FAMILY, FS } from './fonts';
import { Button, Text, TextInput } from './kit';

type Phase = 'input' | 'checking' | 'preview' | 'connecting';

export function ConnectClubScreen({ initialHost }: { initialHost?: string }) {
  const { list, switchTo, connect, cancelAdd } = useClubs();
  const [input, setInput] = useState(initialHost ?? '');
  const [phase, setPhase] = useState<Phase>('input');
  const [host, setHost] = useState<string | null>(null);
  const [manifest, setManifest] = useState<ClubManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const token = useRef(0); // verwirft Antworten, wenn inzwischen eine neue Adresse geprüft wird

  const check = async (value: string) => {
    const mine = ++token.current;
    setError(null);
    setManifest(null);
    let h: string;
    try {
      h = normalizeHost(value);
    } catch (e) {
      setError(clubErrorText(e instanceof ClubError ? e.code : 'invalid_host'));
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
      setError(clubErrorText(e instanceof ClubError ? e.code : 'unreachable'));
      setPhase('input');
    }
  };

  // Deep Link `org.clubforge.app://join?host=…`: Adresse ist vorausgefüllt und wird gleich geprüft
  useEffect(() => {
    if (initialHost) void check(initialHost);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialHost]);

  const login = async () => {
    if (!host || !manifest) return;
    setError(null);
    setPhase('connecting');
    try {
      const auth = createAuth({ host, apiBase: apiBase(manifest), manifest }, () => undefined);
      const t = await auth.login();
      if (!t) {
        setPhase('preview'); // abgebrochen: keine Meldung
        return;
      }
      connect(host, manifest, t.member_id);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
      setPhase('preview');
    }
  };

  const preview = manifest ? brandingOf(manifest) : null;
  const busy = phase === 'checking' || phase === 'connecting';
  return (
    <View style={[styles.fill, { backgroundColor: preview?.colors.light.navy ?? '#021934' }]}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.box}>
          <Text accessibilityRole="header" style={styles.title}>
            Verein verbinden
          </Text>
          <Text style={styles.sub}>Gib die Adresse deines Vereins ein, zum Beispiel bau.example.org. Du findest sie in der Einladung.</Text>

          <View style={styles.inputRow}>
            <Text style={styles.prefix}>https://</Text>
            <TextInput
              testID="club-host-input"
              accessibilityLabel="Adresse des Vereins"
              value={input}
              onChangeText={(v) => {
                setInput(v);
                if (phase === 'preview') setPhase('input');
              }}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              keyboardType="url"
              returnKeyType="go"
              placeholder="verein.example.org"
              placeholderTextColor="#7f98b0"
              editable={!busy}
              onSubmitEditing={() => void check(input)}
              style={styles.input}
            />
          </View>

          {error ? (
            <Text testID="club-error" accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}

          {phase === 'preview' || phase === 'connecting' ? (
            preview && manifest ? (
              <View testID="club-preview" style={styles.card}>
                <View style={[styles.logoBox, { backgroundColor: preview.colors.light.navy }]}>
                  {preview.logo ? <LogoImage uri={preview.logo} size={72} /> : null}
                </View>
                <Text testID="club-preview-name" style={styles.cardName}>
                  {manifest.club.name}
                </Text>
                <Text style={styles.cardHost}>{host}</Text>
                <View style={styles.swatches}>
                  {[preview.colors.light.primary, preview.colors.light.navy, preview.colors.light.accent].map((c) => (
                    <View key={c} style={[styles.swatch, { backgroundColor: c }]} />
                  ))}
                </View>
              </View>
            ) : null
          ) : null}

          <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 4 }}>
            {phase === 'preview' || phase === 'connecting' ? (
              <Button testID="club-connect" label={phase === 'connecting' ? 'Verbinde …' : 'Verbinden'} disabled={busy} color={preview?.colors.light.accent} style={{ minHeight: 52 }} onPress={() => void login()} />
            ) : (
              <Button testID="club-check" label={phase === 'checking' ? 'Prüfe …' : 'Weiter'} disabled={busy} color={brandingOf(null).colors.light.accent} style={{ minHeight: 52 }} onPress={() => void check(input)} />
            )}
            {list.clubs.length > 0 ? <Button testID="club-cancel" kind="secondary" onNavy label="Abbrechen" disabled={phase === 'connecting'} onPress={cancelAdd} /> : null}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  box: { width: '100%', maxWidth: 380, gap: 14, alignItems: 'center' },
  title: { fontFamily: FAMILY.display, color: '#ffffff', fontSize: FS.xxl, textAlign: 'center' },
  sub: { color: '#c9dceb', fontSize: FS.md, textAlign: 'center', lineHeight: 22 },
  inputRow: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)', paddingHorizontal: 14, minHeight: 52 },
  prefix: { color: '#9db3c8', fontSize: FS.md },
  input: { flex: 1, color: '#ffffff', fontSize: FS.md, minHeight: 48, paddingLeft: 2 },
  error: { color: '#ffd6d6', fontSize: FS.md, textAlign: 'center' },
  card: { alignSelf: 'stretch', alignItems: 'center', gap: 6, padding: 18, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.08)' },
  logoBox: { width: 96, height: 96, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)' },
  cardName: { fontFamily: FAMILY.display, color: '#ffffff', fontSize: FS.xl, textAlign: 'center' },
  cardHost: { color: '#c9dceb', fontSize: FS.sm },
  swatches: { flexDirection: 'row', gap: 8, marginTop: 4 },
  swatch: { width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)' },
});
