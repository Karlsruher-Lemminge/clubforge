/**
 * Profil › Konto und Daten löschen (SPEC-v2 § 3.7, Store-Vorgabe; SPEC.md § 10.4). Konten legt der Verein an, nicht die
 * App: Die Seite erklärt das und schickt auf Wunsch eine Löschanfrage an die Vereins-Admins (Glocke und Mail). Optional
 * mit dem Wunsch, auch die Inhalte eigener Nachrichten zu löschen (Art. 17). Nur online. Später auch unter „Hilfe & Regeln“.
 */
import { DELETION_STATUS, type DeletionRequest, fmtDay } from '@clubforge/core';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { useClubs } from '../../src/clubs/context';
import { errorText } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Loading, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function DeleteAccount() {
  const t = useTheme();
  const { auth } = useSession();
  const { active } = useClubs();
  const [req, setReq] = useState<DeletionRequest | null | undefined>(undefined);
  const [erase, setErase] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const publicPage = active?.manifest?.legal?.account_deletion ?? null;

  useEffect(() => {
    auth
      .apiGet<{ request: DeletionRequest | null }>('/api/v1/me/deletion-request')
      .then((r) => {
        setReq(r.request);
        if (r.request?.status === 'open') setErase(r.request.erase_messages);
      })
      .catch((e) => {
        setReq(null);
        setError(errorText(e));
      });
  }, [auth]);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await auth.apiSend<{ request: DeletionRequest }>('POST', '/api/v1/me/deletion-request', { erase_messages: erase, note: note.trim() || null });
      setReq(r.request);
    } catch (e) {
      setError(errorText(e));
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
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const open = req?.status === 'open';
  return (
    <DetailScreen testID="delete-account" title="Konto und Daten löschen" back="/profil">
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Section title="So funktioniert es">
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
            Dein Konto gehört zu deiner Mitgliedschaft im Verein. Gelöscht wird es, wenn der Verein dich austragen lässt: Dann
            endet der Zugang sofort, und nach 30 Tagen werden Name, Profil, Adressen, Einstellungen, Gruppen, künftige Zusagen
            und Mitfahrten sowie das Anmeldekonto entfernt. Nachrichten bleiben ohne deinen Namen erhalten.
          </Text>
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
            Mit der Anfrage unten erfahren die Admins des Vereins davon. Vorher kannst du deine Daten herunterladen.
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button kind="secondary" label="Meine Daten herunterladen" onPress={() => router.push('/profil/daten')} />
            {publicPage ? <Button kind="secondary" label="Mehr dazu" onPress={() => void Linking.openURL(publicPage)} /> : null}
          </View>
        </Section>

        {req === undefined ? (
          <Loading />
        ) : open ? (
          <Section title="Deine Anfrage" testID="delete-request-open">
            <Text testID="delete-request-status" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              Gestellt am {fmtDay(req.created_at)}, Stand: {DELETION_STATUS[req.status]}.
              {req.erase_messages ? ' Auch die Inhalte deiner Nachrichten sollen gelöscht werden.' : ''}
            </Text>
            <SwitchRow
              testID="delete-erase"
              label="Auch meine Nachrichten-Inhalte löschen"
              help="An ihrer Stelle steht dann „Nachricht gelöscht“."
              value={erase}
              onChange={setErase}
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {erase !== req.erase_messages ? <Button testID="delete-update" label="Wunsch ändern" disabled={busy} onPress={() => void send()} /> : null}
              <Button testID="delete-withdraw" kind="secondary" label="Anfrage zurückziehen" disabled={busy} onPress={() => void withdraw()} />
            </View>
          </Section>
        ) : (
          <Section title="Löschung beantragen" testID="delete-request-form">
            {req?.status === 'done' ? (
              <Text style={{ fontSize: FS.sm, color: t.muted }}>
                Deine letzte Anfrage vom {fmtDay(req.created_at)} ist erledigt{req.admin_note ? `: ${req.admin_note}` : '.'}
              </Text>
            ) : null}
            <SwitchRow
              testID="delete-erase"
              label="Auch meine Nachrichten-Inhalte löschen"
              help="An ihrer Stelle steht dann „Nachricht gelöscht“ (Recht auf Löschung, Art. 17 DSGVO)."
              value={erase}
              onChange={setErase}
            />
            <TextField testID="delete-note" label="Nachricht an die Admins (optional)" multiline value={note} onChangeText={setNote} maxLength={1000} />
            <Button testID="delete-send" label="Löschanfrage senden" disabled={busy} onPress={() => void send()} />
          </Section>
        )}
        {error ? (
          <Text testID="delete-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {error}
          </Text>
        ) : null}
      </View>
    </DetailScreen>
  );
}
