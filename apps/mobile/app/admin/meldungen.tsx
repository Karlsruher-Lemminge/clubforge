/** Vereins-Admin › Meldungen (F-CHAT-08, F-ADM-06): Warteschlange aller Meldungen und Verhaltensregeln. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useIsClubAdmin, useRules } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Muted, Section, Text, TextField } from '../../src/ui/kit';
import { ReportQueue } from '../../src/ui/report-queue';
import { useTheme } from '../../src/ui/theme';

export default function AdminReports() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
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

  const version = saved?.version ?? rules?.version ?? 0;
  let savedText: string | null = null;
  if (saved?.changed && saved.version > saved.before) savedText = tr('admin.reports.savedVersion', { version: saved.version });
  else if (saved?.changed) savedText = tr('admin.saved');
  else if (saved) savedText = tr('admin.reports.unchanged', { version: saved.version });

  return (
    <DetailScreen testID="admin-reports" title={tr('admin.reports.title')} back="/">
      {!isClubAdmin ? (
        <Muted>{tr('admin.adminsOnlyShort')}</Muted>
      ) : (
        <View style={{ maxWidth: 720, gap: 24 }}>
          <ReportQueue />
          <Section title={tr('admin.reports.rules')} testID="rules">
            <TextField testID="rules-body" label={tr('admin.reports.rulesLabel')} value={body} onChangeText={setBody} multiline />
            <TextField testID="rules-contact" label={tr('admin.reports.contact')} value={contact} onChangeText={setContact} />
            <Muted testID="rules-version">{tr('admin.reports.version', { version })}</Muted>
            {savedText ? (
              <Text testID="rules-saved" style={{ fontSize: FS.sm, color: saved?.changed ? t.text : t.muted }}>
                {savedText}
              </Text>
            ) : null}
            {error ? (
              <Text testID="rules-error" style={{ fontSize: FS.sm, color: t.danger }}>
                {error}
              </Text>
            ) : null}
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="rules-save" label={tr('common.save')} disabled={busy || !body.trim()} onPress={() => void save()} />
            </View>
          </Section>
        </View>
      )}
    </DetailScreen>
  );
}
