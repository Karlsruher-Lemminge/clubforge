/**
 * Verwaltung › Suche (F-ADM-08): Synonyme des Vereins (eine Gruppe je Zeile, Wörter mit Komma) und Neuindizierung.
 * Synonyme erweitern die Suchanfrage auf dem Server: „rad“ findet mit „rad, fahrrad, radsport“ auch „Fahrrad“.
 * Neu indiziert der Worker (Auftrag und Erledigung stehen im Audit-Log, daraus die Statusanzeige).
 */
import { fmtDay, fmtTime } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Section, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface Job {
  action: string;
  at: string;
  actor_name: string | null;
  after: { requested_at?: string; ms?: number } | null;
}

/** Stand der Neuindizierung aus den letzten Einträgen `search.reindex` (Auftrag) und `search.reindexed` (erledigt). */
function jobState(entries: Job[]): { running: boolean; done: Job | undefined } {
  const req = entries.find((e) => e.action === 'search.reindex');
  const done = entries.find((e) => e.action === 'search.reindexed');
  const doneFor = done?.after?.requested_at ? new Date(done.after.requested_at).getTime() : -Infinity;
  return { running: !!req && new Date(req.at).getTime() > doneFor, done };
}

const WORD = /^[\wäöüß-]{2,40}$/;

function parse(text: string): { groups: string[][]; bad: string | null } {
  const groups: string[][] = [];
  for (const line of text.split('\n')) {
    const words = [...new Set(line.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean))];
    if (!words.length) continue;
    const wrong = words.find((w) => !WORD.test(w));
    if (wrong) return { groups, bad: `„${wrong}“: nur ein Wort aus Buchstaben, Ziffern oder Bindestrich` };
    if (words.length < 2 || words.length > 10) return { groups, bad: `„${line.trim()}“: 2 bis 10 Wörter je Zeile` };
    groups.push(words);
  }
  return { groups, bad: groups.length > 200 ? 'Höchstens 200 Zeilen' : null };
}

export default function AdminSearch() {
  const t = useTheme();
  const E = useAllTerms().event;
  const cfg = useClubConfig();
  const a = useAdminAction();
  const { auth } = useSession();
  const [job, setJob] = useState<{ running: boolean; done: Job | undefined } | null>(null);
  const status = useCallback(
    () =>
      auth
        .apiGet<{ entries: Job[] }>('/api/v1/admin/audit?action=search.&limit=10')
        .then((r) => setJob(jobState(r.entries)))
        .catch(() => undefined),
    [auth],
  );
  useEffect(() => void status(), [status]);
  useEffect(() => {
    if (!job?.running) return;
    const h = setInterval(() => void status(), 3000);
    return () => clearInterval(h);
  }, [job?.running, status]);
  const [text, setText] = useState('');
  useEffect(() => setText((cfg.search?.synonyms ?? []).map((g) => g.join(', ')).join('\n')), [cfg.search]);
  const { groups, bad } = parse(text);
  return (
    <AdminPage testID="admin-search" title="Suche" subtitle="Synonyme und Neuindizierung" action={a}>
      <Section title="Synonyme" testID="synonyms">
        <TextField testID="synonyms-text" label="Eine Gruppe je Zeile, Wörter mit Komma getrennt" value={text} onChangeText={setText} multiline placeholder={'rad, fahrrad, radsport\nschwimmen, bahnen'} autoCapitalize="none" />
        {bad ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{bad}</Text> : null}
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="synonyms-save" label="Speichern" disabled={!!bad || a.busy} onPress={() => void a.save('search', { synonyms: groups }, 'Synonyme gespeichert.')} />
        </View>
      </Section>
      <Section title="Neuindizierung" testID="reindex">
        <Hint>Baut die Suchindizes für {E.other}, Nachrichten und Neuigkeiten im Hintergrund neu auf, ohne die App zu blockieren. Nur nötig, wenn Treffer fehlen.</Hint>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button
            testID="reindex-run"
            kind="secondary"
            label="Jetzt neu indizieren"
            disabled={a.busy || !!job?.running}
            onPress={() => void a.run('search.reindex', {}, 'Auftrag angenommen.').then((r) => r && status())}
          />
        </View>
        <Text testID="reindex-status" style={{ fontSize: FS.sm, color: t.muted }}>
          {job?.running
            ? 'Läuft gerade …'
            : job?.done
              ? `Zuletzt neu indiziert: ${fmtDay(job.done.at)}, ${fmtTime(job.done.at)}${job.done.actor_name ? ` (${job.done.actor_name})` : ''}${job.done.after?.ms !== undefined ? `, ${job.done.after.ms} ms` : ''}`
              : 'Noch nie neu indiziert.'}
        </Text>
      </Section>
    </AdminPage>
  );
}
