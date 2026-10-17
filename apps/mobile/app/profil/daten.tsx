/**
 * Profil › Meine Daten herunterladen (SPEC.md § 10.5): Export als ZIP mit JSON. Der Server baut ihn im Worker; kleine
 * Exporte sind nach wenigen Sekunden fertig, große melden sich über die Glocke. Der Download-Link ist 48 Stunden gültig
 * und braucht keine Anmeldung, damit ihn auch die App im Browser öffnen kann. Nur online.
 */
import { dateLocale, EXPORT_STATUS, type ExportJob, fmtBytes, fmtDay, fmtTime } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, View } from 'react-native';

import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Group, ListRow, Loading, Section, StatusPill, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

type Tr = ReturnType<typeof useI18n>['t'];

function whenLabel(tr: Tr, iso: string | null, locale: 'de' | 'en'): string {
  if (!iso) return '–';
  const dl = dateLocale(locale);
  return tr('profile.export.when', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

export default function MyData() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const [jobs, setJobs] = useState<ExportJob[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    () =>
      auth
        .apiGet<{ exports: ExportJob[] }>('/api/v1/me/export')
        .then((r) => setJobs(r.exports))
        .catch((e) => {
          setJobs([]);
          setError(e);
        }),
    [auth],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // Wird noch gebaut: alle 2 Sekunden nachsehen
  const pending = jobs?.some((j) => j.status === 'queued' || j.status === 'running');
  useEffect(() => {
    if (!pending) return;
    const id = setInterval(() => void load(), 2000);
    return () => clearInterval(id);
  }, [pending, load]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await auth.apiSend<ExportJob>('POST', '/api/v1/me/export');
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  // Der Link ist relativ zur API des Vereins. Im Web lädt der Browser die Datei direkt (Anhang, die Seite bleibt),
  // in der App öffnet ihn der System-Browser.
  const download = (j: ExportJob) => {
    const url = `${auth.apiBase}${j.download_url}`;
    if (Platform.OS === 'web') window.location.assign(url);
    else void Linking.openURL(url);
  };

  return (
    <DetailScreen testID="my-data" title={tr('profile.export.title')} back="/profil">
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Section title={tr('profile.export.section')}>
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('profile.export.body')}</Text>
          <Button testID="export-start" label={tr('profile.export.start')} disabled={busy || pending} onPress={() => void start()} />
          {error ? (
            <Text testID="export-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
              {showError(error)}
            </Text>
          ) : null}
        </Section>
        <Section title={tr('profile.export.yours')}>
          {jobs === null ? (
            <Loading />
          ) : !jobs.length ? (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.export.empty')}</Text>
          ) : (
            <Group testID="export-list">
              {jobs.map((j) => (
                <ListRow
                  key={j.id}
                  testID={`export-${j.status}`}
                  chevron={false}
                  title={tr('profile.export.row', { when: whenLabel(tr, j.created_at, locale) })}
                  subtitle={
                    j.status === 'ready'
                      ? tr('profile.export.readyMeta', {
                          size: j.size == null ? '–' : fmtBytes(j.size),
                          until: whenLabel(tr, j.expires_at, locale),
                        })
                      : undefined
                  }
                  trailing={
                    j.download_url ? (
                      <Button testID="export-download" kind="secondary" label={tr('profile.export.download')} onPress={() => download(j)} />
                    ) : (
                      <StatusPill label={tr(`profile.exportStatus.${j.status}`, undefined, EXPORT_STATUS[j.status])} color={j.status === 'failed' ? t.danger : t.muted} />
                    )
                  }
                />
              ))}
            </Group>
          )}
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.export.limit')}</Text>
        </Section>
      </View>
    </DetailScreen>
  );
}
