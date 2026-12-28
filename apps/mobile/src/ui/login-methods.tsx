/**
 * Anmeldewege des Vereins (SPEC-anmeldung § 5): je Weg ein Knopf, beim Link per Mail Adresse und danach der Code aus
 * der Mail. Läuft vor dem Login (Login-Bildschirm, Verein verbinden), nur mit dem Manifest und `/auth/config`.
 */
import { type AccessToken, type AuthMethod, type ClubManifest, parseAuthMethods } from '@clubforge/core';
import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, TextInput, View } from 'react-native';

import type { AuthClient } from '../auth/types';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { TermsConsent, useTermsConsent } from './publisher';
import { type IconType, KeyRound, Mail } from './icons';
import { Button, KeyboardAction, Text } from './kit';
import { focusRing, INPUT_RADIUS, markInk, useTheme } from './theme';

/** Wege aus dem Manifest, gleich danach frisch vom Server (gespeicherte Manifeste sind alt oder kennen keine Wege). */
export function useLoginMethods(apiBase: string, manifest: ClubManifest | null): AuthMethod[] | null {
  const initial = manifest?.auth.methods.length ? manifest.auth.methods : null;
  const [methods, setMethods] = useState<AuthMethod[] | null>(initial);
  useEffect(() => {
    let off = false;
    fetch(`${apiBase}/api/v1/auth/config`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((cfg: { methods?: unknown }) => !off && setMethods(parseAuthMethods(cfg.methods)))
      .catch(() => !off && setMethods((m) => m ?? [])); // offline: was das Manifest kennt
    return () => {
      off = true;
    };
  }, [apiBase]);
  return methods;
}

const ICONS: Record<AuthMethod['icon'], IconType> = { mail: Mail, google: KeyRound, microsoft: KeyRound, key: KeyRound };

type Phase = 'choose' | 'email' | 'code';

export function LoginMethods({
  auth,
  methods,
  onToken,
  onError,
  onNavy,
  accent,
  fresh,
}: {
  auth: AuthClient;
  methods: AuthMethod[];
  onToken: (t: AccessToken) => void | Promise<void>;
  onError: (message: string | null) => void;
  /** Auf der Kopffarbe des Vereins (heller Modus des Login-Bildschirms) */
  onNavy?: boolean;
  accent?: string;
  /** Neue Anmeldung bei bestehender Sitzung: Der Anbieter soll nicht still durchwinken */
  fresh?: boolean;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const onlyEmail = methods.length === 1 && methods[0].type === 'email';
  const [phase, setPhase] = useState<Phase>(onlyEmail ? 'email' : 'choose');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [focused, setFocused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const codeRef = useRef<TextInput>(null);
  const terms = useTermsConsent();
  const locked = busy || !terms.accepted;
  const tokenRef = useRef(onToken);
  tokenRef.current = onToken;
  const errorRef = useRef(onError);
  errorRef.current = onError;

  useEffect(() => {
    if (onlyEmail) setPhase((p) => (p === 'choose' ? 'email' : p));
  }, [onlyEmail]);

  // Link aus der Mail „In der App öffnen“ (auch Kaltstart) bzw. bestätigt in einem anderen Tab
  useEffect(
    () =>
      auth.listenReturn(
        (tok) => void tokenRef.current(tok),
        (m) => errorRef.current(m),
      ),
    [auth],
  );

  const run = async (fn: () => Promise<void>, failed = onError) => {
    if (busy) return;
    onError(null);
    setCodeError(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      failed(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const fg = onNavy ? t.onNavy : t.text;
  const muted = onNavy ? t.mutedOnNavy : t.muted;
  const linkStyle = [styles.link, { color: fg }];

  // Nicht mehr beim Code: Wer ihn hat, hat vor dem Senden zugestimmt
  const consent = terms.url ? <TermsConsent terms={terms} fg={fg} muted={muted} /> : null;

  if (phase === 'choose') {
    return (
      <View style={styles.list}>
        {consent}
        {methods.map((m, i) => (
          <Button
            key={m.id}
            testID={`login-${m.id}`}
            label={m.type === 'email' ? tr('auth.login.emailMethod') : m.label}
            icon={ICONS[m.icon]}
            kind={i === 0 ? 'primary' : 'secondary'}
            color={i === 0 ? accent : undefined}
            onNavy={i === 0 ? undefined : onNavy}
            disabled={locked}
            style={{ minHeight: i === 0 ? 56 : 48 }}
            onPress={() =>
              m.type === 'email'
                ? setPhase('email')
                : void run(async () => {
                    const tok = await auth.login(m, fresh);
                    if (tok) await onToken(tok);
                  })
            }
          />
        ))}
      </View>
    );
  }

  const input = (props: { value: string; onChange: (v: string) => void; testID: string; label: string; code?: boolean; onSubmit: () => void }) => (
    // key: sonst übernimmt das Codefeld das Mailfeld samt offener Buchstabentastatur
    <View key={props.testID} style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: muted }}>{props.label}</Text>
      <TextInput
        ref={props.code ? codeRef : undefined}
        testID={props.testID}
        accessibilityLabel={props.label}
        value={props.value}
        onChangeText={props.onChange}
        onSubmitEditing={props.onSubmit}
        onFocus={() => setFocused(props.testID)}
        onBlur={() => setFocused(null)}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={Platform.OS === 'web' || props.code}
        placeholder={props.code ? '123456' : tr('auth.login.emailPlaceholder')}
        placeholderTextColor={t.faint}
        keyboardType={props.code ? 'number-pad' : 'email-address'}
        textContentType={props.code ? 'oneTimeCode' : 'emailAddress'}
        autoComplete={props.code ? 'one-time-code' : 'email'}
        maxLength={props.code ? 6 : 254}
        style={[styles.input, { color: t.text, backgroundColor: t.surface, borderColor: focused === props.testID ? markInk(t) : t.border }, props.code && styles.code, focused === props.testID && { ...focusRing(t), outlineOffset: -1 }]}
      />
    </View>
  );

  if (phase === 'email') {
    const send = () =>
      terms.accepted && // auch die Eingabetaste
      void run(async () => {
        await auth.startEmail(email.trim());
        setCode('');
        setPhase('code');
      });
    return (
      <View style={styles.list}>
        {consent}
        {input({ value: email, onChange: setEmail, testID: 'login-email-input', label: tr('auth.login.emailLabel'), onSubmit: send })}
        <KeyboardAction>
          <Button
            testID="login-email-send"
            label={busy ? tr('auth.login.emailSending') : tr('auth.login.emailSend')}
            icon={Mail}
            color={accent}
            disabled={locked || !email.includes('@')}
            style={{ minHeight: 52 }}
            onPress={send}
          />
        </KeyboardAction>
        {onlyEmail ? null : (
          <Text accessibilityRole="button" testID="login-back" style={linkStyle} onPress={() => setPhase('choose')}>
            {tr('auth.login.back')}
          </Text>
        )}
      </View>
    );
  }

  const verify = () =>
    void run(async () => {
      const tok = await auth.verifyEmail(email.trim(), code.trim());
      if (tok) await onToken(tok);
    }, (message) => {
      // Am Feld statt oben auf der Seite, und gleich bereit für den nächsten Versuch
      setCodeError(message);
      setCode('');
      codeRef.current?.focus();
    });
  return (
    <View style={styles.list}>
      <View accessibilityRole="summary" style={{ gap: 4 }}>
        <Text style={[styles.sentTitle, { color: fg }]}>{tr('auth.login.emailSentTitle')}</Text>
        <Text testID="login-email-sent" style={[styles.sent, { color: muted }]}>
          {tr('auth.login.emailSent', { email: email.trim() })}
        </Text>
      </View>
      {input({ value: code, onChange: (v) => setCode(v.replace(/\D/g, '')), testID: 'login-code-input', label: tr('auth.login.codeLabel'), code: true, onSubmit: verify })}
      {codeError ? <Text testID="login-code-error" accessibilityRole="alert" style={{ fontSize: FS.sm + 1, lineHeight: 20, color: onNavy ? fg : t.danger }}>{codeError}</Text> : null}
      <KeyboardAction>
        <Button testID="login-code-submit" label={tr('auth.login.codeSubmit')} color={accent} disabled={busy || code.length !== 6} style={{ minHeight: 52 }} onPress={verify} />
      </KeyboardAction>
      <Text accessibilityRole="button" testID="login-other-address" style={linkStyle} onPress={() => setPhase('email')}>
        {tr('auth.login.otherAddress')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 12 },
  input: { borderWidth: 1, borderRadius: INPUT_RADIUS, paddingHorizontal: 14, paddingVertical: 12, fontSize: FS.md, minHeight: 48 },
  code: { fontSize: FS.xl, letterSpacing: 6, textAlign: 'center' },
  sentTitle: { fontSize: FS.lg - 1, fontWeight: '700', lineHeight: 22 },
  sent: { fontSize: FS.md - 1, lineHeight: 21 },
  // Tippfläche 44 px hoch (NF-A11Y-01)
  link: { fontSize: FS.sm, lineHeight: 20, textDecorationLine: 'underline', textAlign: 'center', paddingVertical: 12 },
});
