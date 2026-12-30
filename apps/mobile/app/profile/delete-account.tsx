/**
 * Ich › Konto und Daten löschen (SPEC-v2 § 3.7, Store-Vorgabe; SPEC.md § 10.4). Oben löscht die Person ihr App-Konto
 * selbst und bleibt im Verein (30 Tage Bedenkzeit, Migration 0050). Darunter der Weg über den Verein: Die Seite erklärt das und schickt auf Wunsch eine Löschanfrage an die Vereins-Admins (Glocke und Mail). Optional
 * mit dem Wunsch, auch die Inhalte eigener Nachrichten zu löschen (Art. 17). Nur online. Später auch unter „Hilfe & Regeln“.
 */
import { dateLocale, type DeletionRequest, fmtDay, fmtTerms, msg } from '@clubforge/core';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';

import { StepHeading } from '../../src/ui/event-form';
import { useTerms } from '../../src/clubs/branding';
import { useClubs } from '../../src/clubs/context';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { useLeaveGuard } from '../../src/ui/back';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Check, Download } from '../../src/ui/icons';
import { Button, DetailScreen, Loading, Tag, Text, TextField } from '../../src/ui/kit';
import { Panel } from '../../src/ui/profile-kit';
import { focusRing, onFill, RADIUS, useTheme } from '../../src/ui/theme';

export default function DeleteAccount() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const { active } = useClubs();
  const [req, setReq] = useState<DeletionRequest | null | undefined>(undefined);
  const [erase, setErase] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const publicPage = active?.manifest?.legal?.account_deletion ?? null;
  const dl = dateLocale(locale);
  const g = useTerms();

  useEffect(() => {
    auth
      .apiGet<{ request: DeletionRequest | null }>('/api/v1/me/deletion-request')
      .then((r) => {
        setReq(r.request);
        if (r.request?.status === 'open') {
          setErase(r.request.erase_messages);
          setNote(r.request.note ?? '');
        }
      })
      .catch((e) => {
        setReq(null);
        setError(e);
      });
  }, [auth]);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await auth.apiSend<{ request: DeletionRequest }>('POST', '/api/v1/me/deletion-request', { erase_messages: erase, note: note.trim() || null });
      setReq(r.request);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const withdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await auth.apiSend('DELETE', '/api/v1/me/deletion-request');
      setReq((r) => (r ? { ...r, status: 'withdrawn' } : r));
      setNote('');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const open = req?.status === 'open';
  const noteChanged = note.trim() !== ((open && req.note) || '');
  useLeaveGuard(noteChanged);
  const statusLabel = (status: DeletionRequest['status']) => tr(`profile.deletionStatus.${status}`);
  const steps = [1, 2, 3, 4].map((n) => ({ n, title: tr(`profile.delete.step${n}`), text: fmtTerms(tr(`profile.delete.step${n}Text`), g) }));
  return (
    <DetailScreen testID="delete-account" title={tr('profile.deleteOpen')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 16 }}>
        <OwnAccount />
        <StepHeading>{tr('appAccount.viaClub')}</StepHeading>
        <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('profile.delete.intro')}</Text>
        <View testID="delete-steps">
          {steps.map((st) => {
            const done = open && st.n === 1;
            return (
              <View key={st.n} style={{ flexDirection: 'row', gap: 12, paddingBottom: 12 }}>
                <View style={{ width: 30, height: 30, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', backgroundColor: done ? onFill(t).bg : t.divider }}>
                  <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, lineHeight: 20, color: done ? onFill(t).fg : t.text }}>{String(st.n)}</Text>
                </View>
                <View style={{ flex: 1, gap: 2, paddingTop: 3 }}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{st.title}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{st.text}</Text>
                </View>
              </View>
            );
          })}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button kind="secondary" testID="delete-export-open" icon={Download} label={tr('profile.delete.downloadFirst')} onPress={() => router.push('/profile/data')} />
          {publicPage ? <Button kind="ghost" label={tr('profile.delete.more')} onPress={() => void Linking.openURL(publicPage)} /> : null}
        </View>

        {req === undefined ? (
          <Loading />
        ) : open ? (
          <Panel testID="delete-request-open" style={{ borderWidth: 1, borderColor: t.signal }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Text accessibilityRole="header" style={{ fontSize: FS.lg + 1, fontWeight: '700', color: t.text }}>
                {tr('profile.delete.yours')}
              </Text>
              <Tag tone="signal" label={statusLabel(req.status)} />
            </View>
            <Text testID="delete-request-status" style={{ fontSize: FS.md - 1, color: t.text, lineHeight: 21 }}>
              {tr('profile.delete.status', {
                day: fmtDay(req.created_at, dl),
                status: statusLabel(req.status),
                extra: req.erase_messages ? tr('profile.delete.eraseExtra') : '',
              })}
            </Text>
            <EraseBox value={erase} onChange={setErase} help={tr('profile.delete.eraseHelpOpen')} />
            <TextField testID="delete-note" label={tr('profile.delete.note')} multiline value={note} onChangeText={setNote} maxLength={1000} style={{ backgroundColor: t.bg }} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {erase !== req.erase_messages || noteChanged ? <Button testID="delete-update" kind="secondary" style={{ flexGrow: 1 }} label={tr('profile.delete.update')} disabled={busy} onPress={() => void send()} /> : null}
              <Button testID="delete-withdraw" kind="secondary" style={{ flexGrow: 1 }} label={tr('profile.delete.withdraw')} disabled={busy} onPress={() => void withdraw()} />
            </View>
          </Panel>
        ) : (
          <Panel testID="delete-request-form" style={{ gap: 14 }}>
            <Text accessibilityRole="header" style={{ fontSize: FS.lg + 1, fontWeight: '700', color: t.text }}>
              {tr('profile.delete.form')}
            </Text>
            {req?.status === 'done' ? (
              <Text style={{ fontSize: FS.sm, color: t.muted }}>
                {tr('profile.delete.done', {
                  day: fmtDay(req.created_at, dl),
                  tail: req.admin_note ? `: ${req.admin_note}` : '.',
                })}
              </Text>
            ) : null}
            <EraseBox value={erase} onChange={setErase} help={tr('profile.delete.eraseHelp')} />
            <TextField testID="delete-note" label={tr('profile.delete.note')} multiline value={note} onChangeText={setNote} maxLength={1000} style={{ backgroundColor: t.bg }} />
            <Button testID="delete-send" kind="secondary" color={t.danger} style={{ minHeight: 52 }} label={tr('profile.delete.send')} disabled={busy} onPress={() => void send()} />
          </Panel>
        )}
        {error ? (
          <Text testID="delete-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {showError(error)}
          </Text>
        ) : null}
      </View>
    </DetailScreen>
  );
}

/** App-Konto selbst löschen: erst erklären, dann mit einem zweiten Knopf bestätigen. */
function OwnAccount() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth, deleteAccount } = useSession();
  const [lastAdmin, setLastAdmin] = useState(false);
  const [asking, setAsking] = useState(false);
  const [erase, setErase] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    // offline oder Fehler: der Server prüft beim Löschen ohnehin
    auth.apiGet<{ last_admin: boolean }>('/api/v1/me/app-deletion').then((r) => setLastAdmin(r.last_admin), () => undefined);
  }, [auth]);
  const [unsent, setUnsent] = useState(0);
  const confirm = async (discard = false) => {
    setBusy(true);
    setError(null);
    try {
      const left = await deleteAccount(erase, (at) => msg('appAccount.deleted', { day: fmtDay(at, dateLocale(locale)) }), discard);
      setUnsent(left);
      if (left) setBusy(false);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  const line = { fontSize: FS.md - 1, color: t.text, lineHeight: 21 };
  return (
    <Panel testID="app-account" style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg + 1, fontWeight: '700', color: t.text }}>
        {tr('appAccount.title')}
      </Text>
      <Text style={line}>{tr('appAccount.body')}</Text>
      {lastAdmin ? (
        <Text testID="app-account-last-admin" style={{ ...line, fontWeight: '700' }}>
          {tr('appAccount.lastAdmin')}
        </Text>
      ) : !asking ? (
        <Button testID="app-account-start" kind="secondary" label={tr('appAccount.start')} onPress={() => setAsking(true)} />
      ) : (
        <>
          <Text style={line}>{tr('appAccount.now')}</Text>
          <Text style={line}>{tr('appAccount.grace')}</Text>
          <Text style={line}>{tr('appAccount.after')}</Text>
          <Text testID="app-account-remains" style={line}>{tr('appAccount.remains')}</Text>
          <EraseBox testID="app-account-erase" value={erase} onChange={setErase} help={tr('appAccount.eraseHelp')} />
          {unsent ? (
            <>
              <Text testID="app-account-unsent" accessibilityRole="alert" style={{ ...line, fontWeight: '700' }}>{tr('appAccount.unsent', { count: unsent })}</Text>
              <Button testID="app-account-unsent-cancel" style={{ minHeight: 52 }} label={tr('appAccount.unsentCancel')} disabled={busy} onPress={() => { setUnsent(0); setAsking(false); }} />
              <Button testID="app-account-unsent-delete" kind="ghost" color={t.danger} label={tr('appAccount.unsentDelete')} disabled={busy} onPress={() => void confirm(true)} />
            </>
          ) : (
            <>
              <Button testID="app-account-confirm" kind="danger" style={{ minHeight: 52 }} label={tr('appAccount.confirm')} disabled={busy} onPress={() => void confirm()} />
              <Button testID="app-account-cancel" kind="ghost" label={tr('appAccount.cancel')} disabled={busy} onPress={() => setAsking(false)} />
            </>
          )}
        </>
      )}
      {error ? (
        <Text testID="app-account-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
          {showError(error)}
        </Text>
      ) : null}
    </Panel>
  );
}

/** Ankreuzfeld „Auch meine Nachrichten-Inhalte löschen“ (Entwurf: Kästchen mit Haken). */
function EraseBox({ value, onChange, help, testID = 'delete-erase' }: { value: boolean; onChange: (v: boolean) => void; help: string; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <Pressable
      testID={testID}
      onPress={() => onChange(!value)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: value }}
      // react-native-web gibt accessibilityState nicht als aria-checked aus
      aria-checked={value}
      style={(s) => {
        const st = s as { pressed: boolean; focused?: boolean };
        return [{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }, st.focused ? focusRing(t) : null, { opacity: st.pressed ? 0.8 : 1 }];
      }}
    >
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: RADIUS,
          alignItems: 'center',
          justifyContent: 'center',
          ...(value ? { backgroundColor: onFill(t).bg } : { borderWidth: 2, borderColor: t.faint }),
        }}
      >
        {value ? <Check size={16} color={onFill(t).fg} strokeWidth={3} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('profile.delete.erase')}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{help}</Text>
      </View>
    </Pressable>
  );
}
