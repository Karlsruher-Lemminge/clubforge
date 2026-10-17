/**
 * Profil › Konto und Daten löschen (SPEC-v2 § 3.7, Store-Vorgabe; SPEC.md § 10.4). Konten legt der Verein an, nicht die
 * App: Die Seite erklärt das und schickt auf Wunsch eine Löschanfrage an die Vereins-Admins (Glocke und Mail). Optional
 * mit dem Wunsch, auch die Inhalte eigener Nachrichten zu löschen (Art. 17). Nur online. Später auch unter „Hilfe & Regeln“.
 */
import { dateLocale, DELETION_STATUS, type DeletionRequest, fmtDay } from '@clubforge/core';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { useClubs } from '../../src/clubs/context';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Loading, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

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

  useEffect(() => {
    auth
      .apiGet<{ request: DeletionRequest | null }>('/api/v1/me/deletion-request')
      .then((r) => {
        setReq(r.request);
        if (r.request?.status === 'open') setErase(r.request.erase_messages);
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
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const open = req?.status === 'open';
  const statusLabel = (status: DeletionRequest['status']) => tr(`profile.deletionStatus.${status}`, undefined, DELETION_STATUS[status]);
  return (
    <DetailScreen testID="delete-account" title={tr('profile.deleteOpen')} back="/profil">
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Section title={tr('profile.delete.how')}>
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('profile.delete.body1')}</Text>
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('profile.delete.body2')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button kind="secondary" label={tr('profile.exportOpen')} onPress={() => router.push('/profil/daten')} />
            {publicPage ? <Button kind="secondary" label={tr('profile.delete.more')} onPress={() => void Linking.openURL(publicPage)} /> : null}
          </View>
        </Section>

        {req === undefined ? (
          <Loading />
        ) : open ? (
          <Section title={tr('profile.delete.yours')} testID="delete-request-open">
            <Text testID="delete-request-status" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              {tr('profile.delete.status', {
                day: fmtDay(req.created_at, dl),
                status: statusLabel(req.status),
                extra: req.erase_messages ? tr('profile.delete.eraseExtra') : '',
              })}
            </Text>
            <SwitchRow
              testID="delete-erase"
              label={tr('profile.delete.erase')}
              help={tr('profile.delete.eraseHelpOpen')}
              value={erase}
              onChange={setErase}
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {erase !== req.erase_messages ? <Button testID="delete-update" label={tr('profile.delete.update')} disabled={busy} onPress={() => void send()} /> : null}
              <Button testID="delete-withdraw" kind="secondary" label={tr('profile.delete.withdraw')} disabled={busy} onPress={() => void withdraw()} />
            </View>
          </Section>
        ) : (
          <Section title={tr('profile.delete.form')} testID="delete-request-form">
            {req?.status === 'done' ? (
              <Text style={{ fontSize: FS.sm, color: t.muted }}>
                {tr('profile.delete.done', {
                  day: fmtDay(req.created_at, dl),
                  tail: req.admin_note ? `: ${req.admin_note}` : '.',
                })}
              </Text>
            ) : null}
            <SwitchRow
              testID="delete-erase"
              label={tr('profile.delete.erase')}
              help={tr('profile.delete.eraseHelp')}
              value={erase}
              onChange={setErase}
            />
            <TextField testID="delete-note" label={tr('profile.delete.note')} multiline value={note} onChangeText={setNote} maxLength={1000} />
            <Button testID="delete-send" label={tr('profile.delete.send')} disabled={busy} onPress={() => void send()} />
          </Section>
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
