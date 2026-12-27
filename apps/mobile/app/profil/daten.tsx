/**
 * Profil › Meine Daten herunterladen (SPEC.md § 10.5): Export als ZIP mit JSON. Der Server baut ihn im Worker; kleine
 * Exporte sind nach wenigen Sekunden fertig, große melden sich über die Glocke. Der Download-Link ist 48 Stunden gültig
 * und braucht keine Anmeldung, damit ihn auch die App im Browser öffnen kann. Nur online.
 */
import { dateLocale, type ExportJob, fmtBytes, fmtDay, fmtTime } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';

import { StepHeading } from '../../src/ui/event-form';
import { saveFile } from '../../src/files';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Loading, Tag, Text } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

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
  // Der Link ist relativ zur API des Vereins und gilt nur 10 Minuten: beim Tippen frisch holen. Im Web lädt der Browser
  // die Datei direkt (Anhang, die Seite bleibt), iOS bietet sie im Teilen-Blatt an, Android öffnet den Browser.
  const download = async (j: ExportJob) => {
    setError(null);
    try {
      const r = await auth.apiGet<{ exports: ExportJob[] }>('/api/v1/me/export');
      setJobs(r.exports);
      const link = r.exports.find((x) => x.id === j.id)?.download_url;
      if (!link) return;
      const url = `${auth.apiBase}${link}`;
      if (Platform.OS === 'web') window.location.assign(url);
      else await saveFile(url, `datenexport-${j.created_at.slice(0, 10)}.zip`);
    } catch (e) {
      setError(e);
    }
  };

  const stats: [string, string][] = [
    [tr('profile.export.statHours'), tr('profile.export.statHoursLabel')],
    [tr('profile.export.statCount'), tr('profile.export.statCountLabel')],
    [tr('profile.export.statZip'), tr('profile.export.statZipLabel')],
  ];

  return (
    <DetailScreen testID="my-data" title={tr('profile.export.title')} back="/profil">
      <View style={{ maxWidth: 720, width: '100%', gap: 18 }}>
        <StepHeading>{tr('profile.export.headline')}</StepHeading>
        <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('profile.export.body')}</Text>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {stats.map(([big, small]) => (
            <View key={small} style={{ flex: 1, padding: 10, gap: 2, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }}>
              <Text style={{ fontFamily: FAMILY.display, fontSize: 26, lineHeight: 28, color: t.text }}>{big}</Text>
              <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{small}</Text>
            </View>
          ))}
        </View>

        <Button testID="export-start" style={{ minHeight: 52 }} label={tr('profile.export.start')} disabled={busy || pending} onPress={() => void start()} />
        {pending ? <Text style={{ fontSize: FS.md - 1, color: t.text, lineHeight: 21 }}>{tr('profile.export.pending')}</Text> : null}
        {error ? (
          <Text testID="export-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {showError(error)}
          </Text>
        ) : null}

        <View>
          <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted, marginBottom: 4 }}>
            {tr('profile.export.yours')}
          </Text>
          {jobs === null ? (
            <Loading />
          ) : !jobs.length ? (
            <Text style={{ fontSize: FS.md - 1, color: t.muted, marginTop: 8 }}>{tr('profile.export.empty')}</Text>
          ) : (
            <View testID="export-list">
              {jobs.map((j) => (
                <View key={j.id} testID={`export-${j.status}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.divider }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{tr('profile.export.row', { when: whenLabel(tr, j.created_at, locale) })}</Text>
                    {j.status === 'ready' ? (
                      <Text style={{ fontSize: FS.sm, color: t.muted }}>
                        {tr('profile.export.readyMeta', {
                          size: j.size == null ? '–' : fmtBytes(j.size, locale),
                          until: whenLabel(tr, j.expires_at, locale),
                        })}
                      </Text>
                    ) : null}
                  </View>
                  {j.download_url ? (
                    <Button testID="export-download" label={tr('profile.export.download')} onPress={() => void download(j)} />
                  ) : (
                    <Tag
                      label={tr(`profile.exportStatus.${j.status}`)}
                      tone={j.status === 'failed' ? 'signal' : j.status === 'queued' || j.status === 'running' ? 'dashed' : 'outline'}
                    />
                  )}
                </View>
              ))}
            </View>
          )}
        </View>
      </View>
    </DetailScreen>
  );
}
