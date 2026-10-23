/** Vereins-Admin › Meldungen (F-CHAT-08, F-ADM-06): Warteschlange aller Meldungen und Verhaltensregeln. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin, useRules } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { AdminPage } from '../../src/ui/admin';
import { Button, Section, Tag, Text, TextField } from '../../src/ui/kit';
import { ReportQueue } from '../../src/ui/report-queue';
import { accentText, useTheme } from '../../src/ui/theme';

export default function AdminReports() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const isClubAdmin = useIsClubAdmin();
  const { rules } = useRules();
  const g = useTerms();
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

  const bumps = !!rules && loaded && body.trim() !== rules.body.trim() && !saved;
  return (
    <AdminPage testID="admin-reports" title={tr('admin.reports.title')} subtitle={isClubAdmin ? tr('admin.reports.subtitle', { compound: g.compound, groups: g.other }) : undefined}>
      <ReportQueue summary />
      <View style={{ maxWidth: 760, gap: 12, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 20 }}>
        <Section title={tr('admin.reports.rules')} testID="rules" action={<Tag testID="rules-version" tone="chip" label={tr('admin.reports.version', { version })} />}>
          <View style={{ gap: 12 }}>
            <TextField testID="rules-body" label={tr('admin.reports.rulesLabel')} value={body} onChangeText={(v) => (setBody(v), setSaved(null))} multiline style={{ minHeight: 200, lineHeight: 23 }} />
            <TextField testID="rules-contact" label={tr('admin.reports.contact')} value={contact} onChangeText={(v) => (setContact(v), setSaved(null))} />
            {bumps ? (
              <Text testID="rules-bump" style={{ fontSize: FS.sm + 1, color: t.signal }}>
                {tr('admin.reports.willBump', { version: version + 1 })}
              </Text>
            ) : null}
            {error ? (
              <Text testID="rules-error" style={{ fontSize: FS.sm, color: t.danger }}>
                {error}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
              <Button testID="rules-save" label={tr('common.save')} disabled={busy || !body.trim()} onPress={() => void save()} />
              {savedText ? (
                <Text testID="rules-saved" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: saved?.changed ? accentText(t) : t.muted, flexShrink: 1 }}>
                  {savedText}
                </Text>
              ) : null}
            </View>
          </View>
        </Section>
      </View>
    </AdminPage>
  );
}
