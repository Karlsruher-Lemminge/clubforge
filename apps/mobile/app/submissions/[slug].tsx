/**
 * Einsendungen aus den öffentlichen Formularen eines Plugins prüfen (Server `plugins/public_form.py`): übernehmen macht
 * daraus einen Eintrag, ablehnen löscht. Nur online: Was Leute ohne Konto schreiben, kommt vorher auf kein Gerät.
 */
import { dateLocale, fmtDay, manifestText, type ManifestText, pluginCell, type PluginColumn } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';

import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { Hint } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Check } from '../../src/ui/icons';
import { whenText } from '../../src/ui/integrations-admin';
import { Button, Card, ConfirmButton, EmptyState, Loading, NavyHeader, Section, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface Submission {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
  expires_at: string;
}
interface FormSubmissions {
  id: string;
  title: ManifestText;
  fields: PluginColumn[];
  waiting: Submission[];
}

const NOBODY: ReadonlyMap<string, string> = new Map();

export default function SubmissionsScreen() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const base = `/api/v1/plugins/${encodeURIComponent(slug)}/submissions`;
  const [forms, setForms] = useState<FormSubmissions[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setForms(await auth.apiGet<FormSubmissions[]>(base));
      setError(null);
    } catch (e) {
      setError(showError(e));
    }
  }, [auth, base, showError]);
  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (s: Submission, accept: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      await (accept ? auth.apiSend('POST', `${base}/${s.id}/accept`, {}) : auth.apiSend('DELETE', `${base}/${s.id}`));
      setNote(tr(accept ? 'plugins.submissions.accepted' : 'plugins.submissions.rejected'));
      await load();
    } catch (e) {
      setError(showError(e));
    } finally {
      setBusy(false);
    }
  };

  const open = forms?.filter((f) => f.waiting.length) ?? [];
  return (
    <View testID="submissions-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader title={tr('plugins.submissions.title')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 16, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
        <Hint>{tr('plugins.submissions.intro')}</Hint>
        {error ? <Text accessibilityRole="alert" testID="submissions-error" style={{ color: t.signal, fontSize: FS.md }}>{error}</Text> : null}
        {note ? <Text accessibilityLiveRegion="polite" testID="submissions-note" style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>{note}</Text> : null}
        {!forms ? (
          error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Loading />
        ) : !open.length ? (
          <EmptyState testID="submissions-empty" icon={Check} title={tr(forms.length ? 'plugins.submissions.empty' : 'plugins.submissions.none')} />
        ) : (
          open.map((f) => (
            <Section key={f.id} title={manifestText(f.title, locale)}>
              <View style={{ gap: 12 }}>
                {f.waiting.map((s) => (
                  <Card key={s.id} testID={`submission-${s.id}`}>
                    <View style={{ gap: 12 }}>
                      {f.fields.map((c) => (
                        <View key={c.field} style={{ gap: 2 }}>
                          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{manifestText(c.label, locale)}</Text>
                          <Text selectable style={{ fontSize: FS.md, color: t.text }}>{pluginCell(c, s.data[c.field], { locale, names: NOBODY }).text || tr('plugins.submissions.empty_value')}</Text>
                        </View>
                      ))}
                      <Hint>{tr('plugins.submissions.at', { when: whenText(s.created_at, tr, locale), until: fmtDay(s.expires_at, dateLocale(locale)) })}</Hint>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <Button testID={`submission-accept-${s.id}`} kind={open[0].waiting[0].id === s.id ? 'primary' : 'secondary'} label={tr('plugins.submissions.accept')} disabled={busy} onPress={() => void decide(s, true)} />
                        <ConfirmButton testID={`submission-reject-${s.id}`} label={tr('plugins.submissions.reject')} confirm={tr('plugins.submissions.rejectConfirm')} disabled={busy} onPress={() => void decide(s, false)} />
                      </View>
                    </View>
                  </Card>
                ))}
              </View>
            </Section>
          ))
        )}
      </ScrollView>
    </View>
  );
}
