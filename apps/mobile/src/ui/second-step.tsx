/**
 * Zweiter Schritt beim Anmelden (Server: second_factor.py): bestätigen, einrichten, Ersatzcodes. Als Seite vor der App
 * (`SecondStepScreen`, ohne Datenbank und Vereinskonfiguration) und unter Profil › Anmeldewege (`SecondStepPanel`).
 */
import { dateLocale, fmtNear, secondStepDaysLeft } from '@clubforge/core';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { passkeysHere } from '../auth/passkey';
import { ApiError } from '../auth/types';
import { copyToClipboard } from '../clipboard';
import { SAME_ORIGIN } from '../config';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { LogoTile } from './brand';
import { FS } from './fonts';
import { KeyRound, ShieldCheck, Smartphone } from './icons';
import { useSafeAreaInsets } from './insets';
import { Button, ConfirmButton, KeyboardAction, KeyboardFormScroll, KeyboardRoom, Skeleton, Text, TextField } from './kit';
import { useWidthClass } from './layout';
import { LogoutGuard } from './logout-guard';
import { IconTile, Panel } from './profile-kit';
import { SignInAgain } from './sign-in-again';
import { FONT, useTheme } from './theme';

type Kind = 'passkey' | 'totp';
interface Status {
  required: boolean;
  /** Anmeldung neu genug zum Einrichten und Ändern */
  fresh: boolean;
  kinds: Kind[];
  codes_left: number;
  methods: { id: string; kind: Kind; name: string; created_at: string; last_used_at: string | null }[];
}
const BASE = '/api/v1/auth/second-factor';
const canUsePasskeys = () => !SAME_ORIGIN || passkeysHere();

/** Aufrufe mit Fehlertext und Sperre gegen doppeltes Tippen. */
function useAct() {
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error && !('status' in e) && !('msg' in e) ? e.message : errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, act };
}

function Problem({ children }: { children: string | null }) {
  const t = useTheme();
  return children ? (
    <Text testID="second-error" accessibilityRole="alert" style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.danger }}>
      {children}
    </Text>
  ) : null;
}

/** Seite vor der App. `due`: noch freiwillig, mit „Später“. */
export function SecondStepScreen({ step, due, onLater }: { step: 'verify' | 'setup'; due?: string; onLater?: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { logout, secondStepDone } = useSession();
  const insets = useSafeAreaInsets();
  const wide = useWidthClass() !== 'phone';
  const { busy, error, act } = useAct();
  const [added, setAdded] = useState(false); // eingerichtet, es fehlt nur noch „Fertig“ unter den Ersatzcodes
  const done = () => act(secondStepDone);
  return (
    <KeyboardRoom style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top }}>
      <StatusBar style={t.dark ? 'light' : 'dark'} />
      <KeyboardFormScroll testID={`second-${step}`} contentContainerStyle={[styles.page, { paddingTop: wide ? 64 : 24, paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.inner}>
          <LogoTile size={48} />
          {step === 'verify' ? <Verify onDone={done} /> : <SetUp gate due={due} onDone={done} onAdded={() => setAdded(true)} />}
          <Problem>{error}</Problem>
          {added ? null : due && onLater ? (
            <Button testID="second-later" kind="ghost" label={tr('auth.second.later', { count: secondStepDaysLeft(due) })} disabled={busy} onPress={onLater} />
          ) : (
            <Button testID="second-logout" kind="ghost" label={tr('auth.second.logout')} disabled={busy} onPress={() => void act(() => logout())} />
          )}
        </View>
      </KeyboardFormScroll>
      <LogoutGuard />
    </KeyboardRoom>
  );
}

function Head({ title, body }: { title: string; body: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.xxl, lineHeight: 34, color: t.text }]}>
        {title}
      </Text>
      <Text style={{ fontSize: FS.md, lineHeight: 23, color: t.muted }}>{body}</Text>
    </View>
  );
}

/** Sechs Ziffern gehen von selbst los: Die Zifferntastatur hat keine Eingabetaste. Derselbe Code nur einmal, sonst über den Knopf. */
function CodeField({ value, onChange, onSubmit, backup, autoFocus }: { value: string; onChange: (v: string) => void; onSubmit: () => void; backup?: boolean; autoFocus?: boolean }) {
  const { t: tr } = useI18n();
  const submit = useRef(onSubmit);
  submit.current = onSubmit;
  const sent = useRef('');
  const digits = backup ? '' : value.replace(/\s/g, '');
  useEffect(() => {
    if (!/^\d{6}$/.test(digits) || sent.current === digits) return;
    sent.current = digits;
    submit.current();
  }, [digits]);
  return (
    <TextField
      key={backup ? 'backup' : 'app'}
      testID="second-code"
      label={tr(backup ? 'auth.second.backupCode' : 'auth.second.appCode')}
      value={value}
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
      autoFocus={autoFocus}
      autoCapitalize={backup ? 'characters' : 'none'}
      autoCorrect={false}
      placeholder={backup ? 'ABCD-2345' : '123456'}
      keyboardType={backup ? 'default' : 'number-pad'}
      textContentType={backup ? 'none' : 'oneTimeCode'}
      autoComplete={backup ? 'off' : 'one-time-code'}
      maxLength={backup ? 12 : 7}
    />
  );
}

function Verify({ onDone }: { onDone: () => Promise<void> }) {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const { busy, error, act } = useAct();
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(0);
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    void actRef.current(async () => setStatus(await auth.apiGet<Status>(BASE)));
  }, [auth, failed]);
  if (!status) {
    return (
      <>
        <Head title={tr('auth.second.verifyTitle')} body={tr('auth.second.verifyBody')} />
        <Problem>{error}</Problem>
        {error ? <Button testID="second-retry" label={tr('auth.second.retry')} onPress={() => setFailed(failed + 1)} /> : <Skeleton rows={2} />}
      </>
    );
  }
  const passkey = status.kinds.includes('passkey') && canUsePasskeys();
  // Nur ein Passkey, und hier geht keiner: gleich nach dem Ersatzcode fragen
  const app = status.kinds.includes('totp');
  const asBackup = backup || !app;
  const showCode = app || backup || !passkey;
  const enough = asBackup ? code.replace(/[\s-]/g, '').length === 8 : /^\d{6}$/.test(code.replace(/\s/g, ''));
  const send = () => {
    if (enough && !busy)
      void act(async () => {
        await auth.apiSend('POST', `${BASE}/verify`, { code });
        await onDone();
      });
  };
  return (
    <>
      <Head title={tr('auth.second.verifyTitle')} body={tr('auth.second.verifyBody')} />
      {passkey ? (
        <Button testID="second-passkey" icon={KeyRound} label={tr('auth.second.usePasskey')} disabled={busy} onPress={() => void act(async () => (await auth.passkey('verify')) && (await onDone()))} style={{ minHeight: 52 }} />
      ) : null}
      {showCode ? (
        <View style={{ gap: 12 }}>
          <CodeField value={code} onChange={setCode} onSubmit={send} backup={asBackup} autoFocus={!passkey || backup} />
          <KeyboardAction>
            <Button testID="second-confirm" kind={passkey ? 'secondary' : undefined} label={tr('auth.second.confirm')} disabled={busy || !enough} onPress={send} style={{ minHeight: 48 }} />
          </KeyboardAction>
        </View>
      ) : null}
      <Problem>{error}</Problem>
      {backup || app || passkey ? (
        <Button
          testID="second-backup"
          kind="ghost"
          label={tr(backup ? 'auth.second.backToCode' : 'auth.second.useBackup')}
          disabled={busy || (!app && !passkey)}
          onPress={() => {
            setCode('');
            setBackup(!backup);
          }}
        />
      ) : null}
    </>
  );
}

interface TotpStart {
  secret: string;
  uri: string;
  qr: string[];
  setup: string;
}

/** Einrichten: Art wählen, bei der App Code scannen und bestätigen, beim ersten Mal die Ersatzcodes zeigen. */
function SetUp({ gate, due, onDone, onAdded, onCancel }: { gate?: boolean; due?: string; onDone: () => Promise<void>; onAdded?: () => void; onCancel?: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const { busy, error, act } = useAct();
  const phone = useWidthClass() === 'phone';
  const [fresh, setFresh] = useState<boolean | null>(null);
  const [totp, setTotp] = useState<TotpStart | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState<'copy' | 'copied' | 'copyFailed'>('copy');
  const [linkFailed, setLinkFailed] = useState(false);
  const actRef = useRef(act);
  actRef.current = act;
  const load = useCallback(async () => setFresh((await auth.apiGet<Status>(BASE)).fresh), [auth]);
  useEffect(() => {
    void actRef.current(load);
  }, [load]);

  const added = async (r: { codes: string[] | null } | null) => {
    if (!r) return; // abgebrochen
    if (r.codes) {
      setCodes(r.codes);
      onAdded?.();
    } else await onDone();
  };
  // Die Anmeldung kann inzwischen zu alt sein: dann hier neu anmelden, statt nur den Fehler zu zeigen
  const guarded = (fn: () => Promise<void>) =>
    void act(async () => {
      try {
        await fn();
      } catch (e) {
        if (e instanceof ApiError && e.code === 'login_required') setFresh(false);
        else throw e;
      }
    });

  if (codes) return <Codes codes={codes} onDone={onDone} />;
  if (totp) {
    const enough = /^\d{6}$/.test(code.replace(/\s/g, ''));
    const send = () => enough && !busy && guarded(async () => added(await auth.apiSend('POST', `${BASE}/totp/confirm`, { setup: totp.setup, code })));
    return (
      <View testID="second-totp" style={{ gap: 16 }}>
        <Head title={tr('auth.second.scanTitle')} body={tr('auth.second.scanBody')} />
        <Qr rows={totp.qr} />
        <View style={{ gap: 8 }}>
          {phone ? <Button testID="second-open-app" kind="secondary" label={tr('auth.second.openApp')} onPress={() => void Linking.openURL(totp.uri).catch(() => setLinkFailed(true))} /> : null}
          {linkFailed ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('auth.second.openAppFailed')}</Text> : null}
          <Text testID="second-secret" selectable style={{ fontSize: FS.md, lineHeight: 24, letterSpacing: 1, color: t.text, textAlign: 'center' }}>
            {totp.secret.replace(/(.{4})(?=.)/g, '$1 ')}
          </Text>
          <Button testID="second-copy-secret" kind="ghost" label={tr(copied === 'copy' ? 'auth.second.copySecret' : `chat.message.${copied}`)} onPress={() => void copyToClipboard(totp.secret).then(() => setCopied('copied'), () => setCopied('copyFailed'))} />
        </View>
        <CodeField value={code} onChange={setCode} onSubmit={send} />
        <Problem>{error}</Problem>
        <KeyboardAction>
          <Button testID="second-confirm" label={tr('auth.second.confirm')} disabled={busy || !enough} onPress={send} style={{ minHeight: 52 }} />
        </KeyboardAction>
        <Button testID="second-back" kind="ghost" label={tr('auth.second.otherWay')} disabled={busy} onPress={() => { setTotp(null); setCode(''); }} />
      </View>
    );
  }
  return (
    <View testID="second-choose" style={{ gap: 16 }}>
      {gate ? <Head title={tr('auth.second.setupTitle')} body={tr(due ? 'auth.second.setupBodySoon' : 'auth.second.setupBody')} /> : null}
      {fresh === null && !error ? <Skeleton rows={2} /> : null}
      {fresh === false ? (
        <SignInAgain testID="second-sign-in" body={tr('auth.second.signInBody')} onDone={() => act(load)} />
      ) : null}
      {fresh ? (
        <>
          {canUsePasskeys() ? (
            <Panel testID="second-choice-passkey">
              <Way icon={KeyRound} title={tr('auth.second.passkey')} body={tr('auth.second.passkeyBody')} />
              <Button testID="second-add-passkey" label={tr('auth.second.addPasskey')} disabled={busy} onPress={() => guarded(async () => added(await auth.passkey('register')))} />
            </Panel>
          ) : null}
          <Panel testID="second-choice-totp">
            <Way icon={Smartphone} title={tr('auth.second.totp')} body={tr('auth.second.totpBody')} />
            <Button testID="second-add-totp" kind={canUsePasskeys() ? 'secondary' : undefined} label={tr('auth.second.addTotp')} disabled={busy} onPress={() => guarded(async () => setTotp(await auth.apiSend<TotpStart>('POST', `${BASE}/totp/start`)))} />
          </Panel>
        </>
      ) : null}
      <Problem>{error}</Problem>
      {fresh === null && error ? <Button testID="second-retry" label={tr('auth.second.retry')} onPress={() => void act(load)} /> : null}
      {onCancel ? <Button testID="second-cancel" kind="ghost" label={tr('common.cancel')} disabled={busy} onPress={onCancel} /> : null}
    </View>
  );
}

function Way({ icon, title, body, children }: { icon: typeof KeyRound; title: string; body: string; children?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <IconTile icon={icon} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{title}</Text>
        <Text style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.muted }}>{body}</Text>
      </View>
      {children}
    </View>
  );
}

/** QR-Code immer dunkel auf weiß, mit Rand: sonst lesen ihn manche Kameras im dunklen Design nicht. */
function Qr({ rows }: { rows: string[] }) {
  const { t: tr } = useI18n();
  const n = rows.length + 8;
  const d = rows.flatMap((r, y) => [...r].map((c, x) => (c === '1' ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return (
    <View testID="second-qr" accessible accessibilityRole="image" accessibilityLabel={tr('auth.second.qrLabel')} style={styles.qr}>
      <Svg width={208} height={208} viewBox={`0 0 ${n} ${n}`}>
        <Path d={d} fill="#000000" />
      </Svg>
    </View>
  );
}

function Codes({ codes, onDone }: { codes: string[]; onDone: () => Promise<void> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [copied, setCopied] = useState<'copy' | 'copied' | 'copyFailed'>('copy');
  const { busy, error, act } = useAct();
  return (
    <View testID="second-codes" style={{ gap: 16 }}>
      <Head title={tr('auth.second.codesTitle')} body={tr('auth.second.codesBody')} />
      <Panel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 12 }}>
          {codes.map((c) => (
            <Text key={c} testID="second-code-line" selectable style={{ width: '50%', textAlign: 'center', fontSize: FS.lg, fontWeight: '700', letterSpacing: 1, fontVariant: ['tabular-nums'], color: t.text }}>
              {c}
            </Text>
          ))}
        </View>
      </Panel>
      <Button testID="second-copy-codes" kind="secondary" label={tr(copied === 'copy' ? 'auth.second.copyCodes' : `chat.message.${copied}`)} onPress={() => void copyToClipboard(codes.join('\n')).then(() => setCopied('copied'), () => setCopied('copyFailed'))} />
      <Problem>{error}</Problem>
      <Button testID="second-codes-done" label={tr('auth.second.codesDone')} disabled={busy} onPress={() => void act(onDone)} style={{ minHeight: 52 }} />
    </View>
  );
}

/** Profil › Anmeldewege: Stand, weitere Geräte, Ersatzcodes. Ältere Server kennen das nicht, dann steht hier nichts. */
export function SecondStepPanel() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth, secondStepDone } = useSession();
  const { busy, error, act } = useAct();
  const [status, setStatus] = useState<Status | null>(null);
  const [adding, setAdding] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const load = useCallback(async () => {
    setStatus(await auth.apiGet<Status>(BASE).catch(() => null));
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!status) return null;
  const has = status.methods.length > 0;
  const finish = async () => {
    setAdding(false);
    setCodes(null);
    await secondStepDone();
    await load();
  };
  const day = (iso: string) => fmtNear(iso, dateLocale(locale));
  return (
    <View testID="second-step" style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.xl, color: t.text }]}>
        {tr('auth.second.title')}
      </Text>
      <Text style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.muted }}>{tr(status.required ? 'auth.second.introRequired' : 'auth.second.intro')}</Text>
      {codes ? (
        <Codes codes={codes} onDone={finish} />
      ) : adding ? (
        <SetUp onDone={finish} onCancel={() => setAdding(false)} />
      ) : (
        <>
          {status.methods.map((m) => (
            <Panel key={m.id} testID={`second-method-${m.kind}`}>
              <Way
                icon={m.kind === 'passkey' ? KeyRound : Smartphone}
                title={m.kind === 'passkey' ? tr('auth.second.passkeyNamed', { name: m.name }) : tr('auth.second.totp')}
                body={m.last_used_at ? tr('profile.identities.lastUsed', { day: day(m.last_used_at) }) : tr('profile.identities.neverUsed')}
              />
              {status.fresh && !(status.required && status.methods.length === 1) ? (
                <View style={{ alignSelf: 'flex-start' }}>
                  <ConfirmButton testID={`second-remove-${m.kind}`} label={tr('auth.second.remove')} confirm={tr('auth.second.removeConfirm')} disabled={busy} onPress={() => void act(async () => { await auth.apiSend('DELETE', `${BASE}/${m.id}`); await finish(); })} />
                </View>
              ) : null}
            </Panel>
          ))}
          {has ? (
            <Panel testID="second-backup-codes">
              <Way icon={ShieldCheck} title={tr('auth.second.codes')} body={tr('auth.second.codesLeft', { count: status.codes_left })} />
              {status.fresh ? (
                <View style={{ alignSelf: 'flex-start' }}>
                  <ConfirmButton testID="second-new-codes" label={tr('auth.second.newCodes')} confirm={tr('auth.second.newCodesConfirm')} disabled={busy} onPress={() => void act(async () => setCodes((await auth.apiSend<{ codes: string[] }>('POST', `${BASE}/codes`)).codes))} />
                </View>
              ) : null}
            </Panel>
          ) : null}
          <Problem>{error}</Problem>
          {has && !status.fresh ? (
            <SignInAgain testID="second-change-sign-in" body={tr('auth.second.changeBody')} onDone={load} />
          ) : (
            <Button testID="second-add" kind={has ? 'secondary' : undefined} label={tr(has ? 'auth.second.addMore' : 'auth.second.start')} disabled={busy} onPress={() => setAdding(true)} />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 20 },
  inner: { width: '100%', maxWidth: 480, gap: 20 },
  qr: { alignSelf: 'center', backgroundColor: '#ffffff', borderRadius: 12, overflow: 'hidden' },
});
