/**
 * Verwaltung › Suche (F-ADM-08): Synonyme des Vereins (Gruppen von Wörtern zum Antippen und Ergänzen), semantische Suche
 * (F-SRCH-02, nur wenn der Server einen Embedding-Dienst hat) und Neuindizierung.
 * Synonyme erweitern die Suche auf Server und Gerät: „rad“ findet mit „rad, fahrrad, radsport“ auch „Fahrrad“.
 * Neu indiziert der Worker (Auftrag und Erledigung stehen im Audit-Log, daraus die Statusanzeige).
 * `search` wird als Ganzes gespeichert: Synonyme und Schalter gehen immer zusammen.
 */
import { dateLocale, fmtNear, type Locale } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { UnsavedBar, useDraft } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { Trash2, X } from '../../src/ui/icons';
import { Button, IconButton, Section, SwitchRow, Text, TextInput } from '../../src/ui/kit';
import { focusRing, useTheme } from '../../src/ui/theme';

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

const MAX_WORDS = 10;
const MAX_GROUPS = 200;

/** Eine Gruppe beim Bearbeiten; `id` hält Zeile und Eingabefeld zusammen, wenn darüber eine gelöscht wird. */
interface Synonyms {
  id: number;
  words: string[];
}

/** Gruppen zum Speichern: leere fallen weg; `null`, solange eine nur ein Wort hat. */
function toSave(list: Synonyms[]): string[][] | null {
  const groups = list.map((g) => g.words).filter((w) => w.length);
  return groups.length > MAX_GROUPS || groups.some((w) => w.length < 2) ? null : groups;
}

/** Eine Gruppe: Wörter mit × zum Entfernen, dahinter ein Feld für weitere (Enter, Komma oder Verlassen übernimmt). */
function SynonymGroup({ n, words, onChange, onRemove, autoFocus }: { n: number; words: string[]; onChange: (words: string[]) => void; onRemove: () => void; autoFocus: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const add = (input: string) => {
    const typed = input.split(/[,;\s]+/).map((w) => w.toLowerCase()).filter(Boolean);
    const wrong = typed.find((w) => !WORD.test(w));
    const next = [...new Set([...words, ...typed.filter((w) => w !== wrong)])];
    setText(wrong ?? '');
    setError(wrong ? tr('admin.search.badWord', { word: wrong }) : next.length > MAX_WORDS ? tr('admin.search.tooMany') : null);
    if (next.length > words.length) onChange(next.slice(0, MAX_WORDS));
  };
  const note = error ?? (words.length === 1 && !focused ? tr('admin.search.tooFew') : null);
  return (
    <View testID={`synonyms-group-${n}`} role="group" aria-label={tr('admin.search.group', { n })} style={{ gap: 4, borderBottomWidth: 1, borderBottomColor: t.divider, paddingVertical: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
          {words.map((w) => (
            <Pressable
              key={w}
              testID={`synonym-${w}`}
              accessibilityRole="button"
              accessibilityLabel={tr('admin.search.removeWord', { word: w })}
              onPress={() => {
                setError(null);
                onChange(words.filter((x) => x !== w));
              }}
              style={(s) => [{ minHeight: 44, justifyContent: 'center', maxWidth: '100%' }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.7 }]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: t.chip }}>
                <Text style={{ flexShrink: 1, fontSize: FS.md, fontWeight: '600', color: t.onChip }}>{w}</Text>
                <X size={14} color={t.onChip} strokeWidth={2.4} />
              </View>
            </Pressable>
          ))}
          {words.length < MAX_WORDS ? (
            <TextInput
              testID={`synonyms-add-${n}`}
              accessibilityLabel={tr('admin.search.addWordLabel', { n })}
              accessibilityHint={tr('admin.search.inputHint')}
              value={text}
              onChangeText={(v) => (/[,;\s]/.test(v) ? add(v) : (setText(v), setError(null)))}
              onSubmitEditing={() => add(text)}
              submitBehavior="submit"
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false);
                if (text) add(text);
              }}
              onKeyPress={(e) => {
                if (e.nativeEvent.key === 'Backspace' && !text && words.length) onChange(words.slice(0, -1));
              }}
              autoFocus={autoFocus}
              placeholder={tr('admin.search.addWord')}
              placeholderTextColor={t.faint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              style={{ flexGrow: 1, flexBasis: 150, minHeight: 44, paddingHorizontal: 4, fontSize: FS.lg, color: t.text }}
            />
          ) : null}
        </View>
        <IconButton icon={Trash2} size={18} testID={`synonyms-remove-${n}`} label={tr('admin.search.removeGroup', { n })} onPress={onRemove} />
      </View>
      {note ? (
        <Text testID="synonyms-error" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm, color: error ? t.danger : t.muted }}>
          {note}
        </Text>
      ) : null}
    </View>
  );
}

function reindexStatus(job: { running: boolean; done: Job | undefined } | null, tr: Tr, locale: Locale): string {
  if (job?.running) return tr('admin.search.running');
  if (job?.done) {
    const actor = job.done.actor_name ? tr('admin.search.actor', { name: job.done.actor_name }) : '';
    const ms = job.done.after?.ms !== undefined ? tr('admin.search.ms', { ms: job.done.after.ms }) : '';
    return tr('admin.search.last', { when: fmtNear(job.done.at, dateLocale(locale)), actor, ms });
  }
  return job ? tr('admin.search.never') : '';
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
  const draft = useDraft<Synonyms[]>((cfg.search?.synonyms ?? []).map((words, id) => ({ id, words })));
  const [added, setAdded] = useState<number | null>(null);
  const groups = toSave(draft.value);
  const setWords = (id: number, words: string[]) => draft.set((cur) => cur.map((g) => (g.id === id ? { ...g, words } : g)));
  const addGroup = () => {
    const id = Math.max(-1, ...draft.value.map((g) => g.id)) + 1;
    setAdded(id);
    draft.set((cur) => [...cur, { id, words: [] }]);
  };
  const running = !!job?.running;
  const available = !!useClubs().active?.manifest?.semantic_search;
  const semantic = cfg.search?.semantic !== false;
  const searchValue = (synonyms: string[][], on: boolean) => ({ synonyms, ...(on ? {} : { semantic: false }) });
  return (
    <AdminPage testID="admin-search" title={tr('nav.search')} subtitle={tr('admin.home.searchSub')} action={a}>
      <Section title={tr('admin.search.synonyms')} testID="synonyms">
        <View style={{ gap: 12 }}>
          <Hint>{tr('admin.search.intro')}</Hint>
          <View testID="synonyms-list">
            {draft.value.length ? null : <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.search.none')}</Text>}
            {draft.value.map((g, i) => (
              <SynonymGroup
                key={g.id}
                n={i + 1}
                words={g.words}
                autoFocus={g.id === added}
                onChange={(words) => setWords(g.id, words)}
                onRemove={() => draft.set((cur) => cur.filter((x) => x.id !== g.id))}
              />
            ))}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Button testID="synonyms-add" kind="secondary" label={tr('admin.search.addGroup')} disabled={draft.value.length >= MAX_GROUPS} onPress={addGroup} />
            {draft.value.length >= MAX_GROUPS ? <Text style={{ flexShrink: 1, fontSize: FS.sm, color: t.muted }}>{tr('admin.search.badLimit')}</Text> : null}
          </View>
          <UnsavedBar
            testID="synonyms-save"
            dirty={draft.dirty}
            invalid={!groups}
            busy={a.busy}
            onDiscard={draft.reset}
            onSave={() => groups && void a.save('search', searchValue(groups, semantic), tr('admin.search.saved')).then((ok) => ok && draft.reset())}
          />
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
