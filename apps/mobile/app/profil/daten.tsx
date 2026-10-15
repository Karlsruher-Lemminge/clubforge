/**
 * Profil › Meine Daten herunterladen (SPEC.md § 10.5): Export als ZIP mit JSON. Der Server baut ihn im Worker; kleine
 * Exporte sind nach wenigen Sekunden fertig, große melden sich über die Glocke. Der Download-Link ist 48 Stunden gültig
 * und braucht keine Anmeldung, damit ihn auch die App im Browser öffnen kann. Nur online.
 */
import { EXPORT_STATUS, type ExportJob, fmtBytes, fmtDay, fmtTime } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, View } from 'react-native';

import { errorText } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Group, ListRow, Loading, Section, StatusPill, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const when = (iso: string | null) => (iso ? `${fmtDay(iso)}, ${fmtTime(iso)} Uhr` : '–');

export default function MyData() {
  const t = useTheme();
  const { auth } = useSession();
  const [jobs, setJobs] = useState<ExportJob[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      auth
        .apiGet<{ exports: ExportJob[] }>('/api/v1/me/export')
        .then((r) => setJobs(r.exports))
        .catch((e) => {
          setJobs([]);
          setError(errorText(e));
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
      setError(errorText(e));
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
    <DetailScreen testID="my-data" title="Meine Daten" back="/profil">
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Section title="Datenexport">
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
            Alles, was die App über dich gespeichert hat, als ZIP-Datei mit JSON: Profil, Zusagen, deine Nachrichten,
            Reaktionen, Stimmen, Mitfahrten, Neuigkeiten, Einstellungen und Geräte. Inhalte anderer sind nicht dabei.
          </Text>
          <Button testID="export-start" label="Export anfordern" disabled={busy || pending} onPress={() => void start()} />
          {error ? (
            <Text testID="export-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
              {error}
            </Text>
          ) : null}
        </Section>
        <Section title="Deine Exporte">
          {jobs === null ? (
            <Loading />
          ) : !jobs.length ? (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>Noch kein Export.</Text>
          ) : (
            <Group testID="export-list">
              {jobs.map((j) => (
                <ListRow
                  key={j.id}
                  testID={`export-${j.status}`}
                  chevron={false}
                  title={`Export vom ${when(j.created_at)}`}
                  subtitle={j.status === 'ready' ? `${j.size == null ? '–' : fmtBytes(j.size)} · bis ${when(j.expires_at)}` : undefined}
                  trailing={
                    j.download_url ? (
                      <Button testID="export-download" kind="secondary" label="Herunterladen" onPress={() => download(j)} />
                    ) : (
                      <StatusPill label={EXPORT_STATUS[j.status]} color={j.status === 'failed' ? t.danger : t.muted} />
                    )
                  }
                />
              ))}
            </Group>
          )}
          <Text style={{ fontSize: FS.sm, color: t.muted }}>Höchstens drei Exporte in 24 Stunden; jeder ist 48 Stunden abrufbar.</Text>
        </Section>
      </View>
    </DetailScreen>
  );
}
