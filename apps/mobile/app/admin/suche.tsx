/**
 * Verwaltung › Suche (F-ADM-08): Synonyme des Vereins (eine Gruppe je Zeile, Wörter mit Komma), semantische Suche
 * (F-SRCH-02, nur wenn der Server einen Embedding-Dienst hat) und Neuindizierung.
 * Synonyme erweitern die Suchanfrage auf dem Server: „rad“ findet mit „rad, fahrrad, radsport“ auch „Fahrrad“.
 * Neu indiziert der Worker (Auftrag und Erledigung stehen im Audit-Log, daraus die Statusanzeige).
 * `search` wird als Ganzes gespeichert: Synonyme und Schalter gehen immer zusammen.
 */
import { dateLocale, fmtDay, fmtTime, type Locale } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { UnsavedBar, useDraft } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { Button, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface Job {
  action: string;
  at: string;
  actor_name: string | null;
  after: { requested_at?: string; ms?: number } | null;
}

type Tr = ReturnType<typeof useI18n>['t'];

/** Stand der Neuindizierung aus den letzten Einträgen `search.reindex` (Auftrag) und `search.reindexed` (erledigt). */
function jobState(entries: Job[]): { running: boolean; done: Job | undefined } {
  const req = entries.find((e) => e.action === 'search.reindex');
  const done = entries.find((e) => e.action === 'search.reindexed');
  const doneFor = done?.after?.requested_at ? new Date(done.after.requested_at).getTime() : -Infinity;
  return { running: !!req && new Date(req.at).getTime() > doneFor, done };
}

const WORD = /^[\wäöüß-]{2,40}$/;

type SearchIssue = { kind: 'word'; word: string } | { kind: 'count'; line: string } | { kind: 'limit' };

function parse(text: string): { groups: string[][]; issue: SearchIssue | null } {
  const groups: string[][] = [];
  for (const line of text.split('\n')) {
    const words = [...new Set(line.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean))];
    if (!words.length) continue;
    const wrong = words.find((w) => !WORD.test(w));
    if (wrong) return { groups, issue: { kind: 'word', word: wrong } };
    if (words.length < 2 || words.length > 10) return { groups, issue: { kind: 'count', line: line.trim() } };
    groups.push(words);
  }
  return { groups, issue: groups.length > 200 ? { kind: 'limit' } : null };
}

function issueText(issue: SearchIssue | null, tr: Tr): string | null {
  if (!issue) return null;
  if (issue.kind === 'word') return tr('admin.search.badWord', { word: issue.word });
  if (issue.kind === 'count') return tr('admin.search.badCount', { line: issue.line });
  return tr('admin.search.badLimit');
}

function reindexStatus(job: { running: boolean; done: Job | undefined } | null, tr: Tr, locale: Locale): string {
  if (job?.running) return tr('admin.search.running');
  if (job?.done) {
    const dl = dateLocale(locale);
    const actor = job.done.actor_name ? tr('admin.search.actor', { name: job.done.actor_name }) : '';
    const ms = job.done.after?.ms !== undefined ? tr('admin.search.ms', { ms: job.done.after.ms }) : '';
    return tr('admin.search.last', { day: fmtDay(job.done.at, dl), time: fmtTime(job.done.at, dl), actor, ms });
  }
  return tr('admin.search.never');
}

export default function AdminSearch() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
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
  const draft = useDraft((cfg.search?.synonyms ?? []).map((g) => g.join(', ')).join('\n'));
  const text = draft.value;
  const { groups, issue } = parse(text);
  const bad = issueText(issue, tr);
  const words = groups.reduce((n, g) => n + g.length, 0);
  const running = !!job?.running;
  const available = !!useClubs().active?.manifest?.semantic_search;
  const semantic = cfg.search?.semantic !== false;
  const searchValue = (synonyms: string[][], on: boolean) => ({ synonyms, ...(on ? {} : { semantic: false }) });
  return (
    <AdminPage testID="admin-search" title={tr('nav.search')} subtitle={tr('admin.home.searchSub')} action={a}>
      <Section title={tr('admin.search.synonyms')} testID="synonyms">
        <View style={{ gap: 12 }}>
          <Hint>{tr('admin.search.intro')}</Hint>
          <TextField
            testID="synonyms-text"
            label={tr('admin.search.label')}
            value={text}
            onChangeText={draft.set}
            multiline
            placeholder={tr('admin.search.placeholder')}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            error={bad}
            errorTestID="synonyms-error"
            help={tr('admin.search.count', { count: groups.length, words })}
            style={{ minHeight: 200, lineHeight: 26 }}
          />
          <UnsavedBar testID="synonyms-save" dirty={draft.dirty} invalid={!!bad} busy={a.busy} onDiscard={draft.reset} onSave={() => void a.save('search', searchValue(groups, semantic), tr('admin.search.saved')).then((ok) => ok && draft.reset())} />
        </View>
      </Section>
      <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 20 }}>
        <Section title={tr('admin.search.semantic')} testID="semantic">
          <View style={{ gap: 12 }}>
            <Hint>{tr('admin.search.semanticIntro', { events: E.other })}</Hint>
            {available ? (
              <SwitchRow
                testID="semantic-switch"
                label={tr('admin.search.semanticOn')}
                value={semantic}
                onChange={(on) => void a.save('search', searchValue(cfg.search?.synonyms ?? [], on), on ? tr('admin.search.semanticSavedOn') : tr('admin.search.semanticSavedOff'))}
              />
            ) : (
              <Text testID="semantic-unavailable" style={{ fontSize: FS.sm + 1, color: t.muted }}>
                {tr('admin.search.semanticUnavailable')}
              </Text>
            )}
          </View>
        </Section>
      </View>
      <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 20 }}>
        <Section title={tr('admin.search.reindex')} testID="reindex">
          <View style={{ gap: 12 }}>
            <Hint>{tr('admin.search.reindexHint', { events: E.other })}</Hint>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
              <Button
                testID="reindex-run"
                kind="secondary"
                label={tr('admin.search.reindexNow')}
                disabled={a.busy || running}
                onPress={() => void a.run('search.reindex', {}, tr('admin.search.accepted')).then((r) => r && status())}
              />
              <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}>
                {running ? (
                  <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', gap: 3 }}>
                    {[1, 0.6, 0.3].map((o) => (
                      <View key={o} style={{ width: 6, height: 6, borderRadius: 1, backgroundColor: t.text, opacity: o }} />
                    ))}
                  </View>
                ) : null}
                <Text testID="reindex-status" style={{ fontSize: FS.sm + 1, color: t.muted, flexShrink: 1 }}>
                  {reindexStatus(job, tr, locale)}
                </Text>
              </View>
            </View>
          </View>
        </Section>
      </View>
    </AdminPage>
  );
}
