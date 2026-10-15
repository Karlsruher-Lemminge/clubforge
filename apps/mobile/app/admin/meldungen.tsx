/** Vereins-Admin › Meldungen (F-CHAT-08, F-ADM-06): Warteschlange aller Meldungen und Verhaltensregeln. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useIsClubAdmin, useRules } from '../../src/data';
import { errorText, runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Muted, Section, Text, TextField } from '../../src/ui/kit';
import { ReportQueue } from '../../src/ui/report-queue';
import { useTheme } from '../../src/ui/theme';

export default function AdminReports() {
  const t = useTheme();
  const { auth } = useSession();
  const isClubAdmin = useIsClubAdmin();
  const { rules } = useRules();
  const [body, setBody] = useState('');
  const [contact, setContact] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ version: number; changed: boolean; before: number } | null>(null);

  // Einmal vorbelegen, sobald die Regeln da sind – spätere Sync-Änderungen überschreiben keine Eingabe
  useEffect(() => {
    if (rules && !loaded) {
      setBody(rules.body);
      setContact(rules.contact ?? '');
      setLoaded(true);
    }
  }, [rules, loaded]);

  const save = async () => {
    setBusy(true);
    try {
      const res = await runOnline<{ version: number; changed: boolean }>(auth, 'rules.update', { body, contact });
      setSaved({ ...res, before: rules?.version ?? 0 });
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DetailScreen testID="admin-reports" title="Meldungen" back="/">
      {!isClubAdmin ? (
        <Muted>Nur für Vereins-Admins</Muted>
      ) : (
        <View style={{ maxWidth: 720, gap: 24 }}>
          <ReportQueue />
          <Section title="Verhaltensregeln" testID="rules">
            <TextField testID="rules-body" label="Regeln" value={body} onChangeText={setBody} multiline />
            <TextField testID="rules-contact" label="Kontakt für Rückfragen" value={contact} onChangeText={setContact} />
            <Muted testID="rules-version">{`Version ${saved?.version ?? rules?.version ?? 0}`}</Muted>
            {saved?.changed ? (
              <Text testID="rules-saved" style={{ fontSize: FS.sm, color: t.text }}>
                {saved.version > saved.before ? `Gespeichert als Version ${saved.version}: alle bestätigen die neue Fassung.` : 'Gespeichert.'}
              </Text>
            ) : saved ? (
              <Text testID="rules-saved" style={{ fontSize: FS.sm, color: t.muted }}>
                Keine Änderung, Version {saved.version} bleibt.
              </Text>
            ) : null}
            {error ? (
              <Text testID="rules-error" style={{ fontSize: FS.sm, color: t.danger }}>
                {error}
              </Text>
            ) : null}
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="rules-save" label="Speichern" disabled={busy || !body.trim()} onPress={() => void save()} />
            </View>
          </Section>
        </View>
      )}
    </DetailScreen>
  );
}
