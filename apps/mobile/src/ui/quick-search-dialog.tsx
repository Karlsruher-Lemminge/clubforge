/**
 * Fenster der Schnellsuche: ein Feld, darunter die Treffer in fester Reihenfolge (core `quick-search.ts`). Seiten, Apps und
 * Verwaltung stehen beim Tippen sofort da, Personen, Gruppen, Termine, Nachrichten und Neuigkeiten kommen aus der lokalen
 * Datenbank (auch offline), zuletzt hängt an, was nur der Server findet.
 *
 * Bedienung nach dem Muster „Combobox mit Liste“: Der Fokus bleibt im Feld, `aria-activedescendant` nennt die gewählte Zeile.
 * So greifen weder die Tasten des Kalenders noch die der Seite „Suche“ dahinter.
 */
import {
  cap,
  currentKey,
  dateLocale,
  extMenus,
  type ExtRecordRow,
  fmtNear,
  fmtWhen,
  foldedHit,
  matchEntries,
  moveKey,
  Q_EXT_MENU,
  QUICK_LIMIT,
  QUICK_PAGES,
  type QuickKind,
  type QuickRow,
  type QuickSection,
  quickSections,
  searchWords,
} from '@clubforge/core';
import { useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type NativeSyntheticEvent, Pressable, ScrollView, StyleSheet, type TextInputKeyPressEventData, useWindowDimensions, View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../club-config';
import { type DirectoryRow, useDirectory, useDiscoverRudel, useIsClubAdmin, useLocalSearch, useMyRudel, useSearchContext } from '../data';
import { useGroupTone } from '../group-tones';
import { useI18n } from '../i18n';
import { bestFirst, deviceHits, type Hit, hitTarget, useServerSearch, useWordGroups } from '../search';
import { useMe } from '../session';
import { useAdminAreas } from './admin';
import { leaveFromSheet } from './back';
import { openLink } from './club-links';
import { FS } from './fonts';
import { CalendarDays, Car, ChevronRight, ExternalLink, FileText, type IconType, MessageCircle, Newspaper, Plug, Search, Settings, User, Users, X } from './icons';
import { GroupAvatar } from './group-icon';
import { Avatar, IconButton, Text, TextInput } from './kit';
import { AppModal } from './modal';
import { CARD_RADIUS, useTheme } from './theme';

/** Wartezeit nach dem letzten Buchstaben, bevor die lokale Datenbank gefragt wird. */
const SETTLE_MS = 80;
/** Ohne Begriff stehen die ersten Seiten da: Die Schnellsuche ist auch ein Sprungmenü. */
const START_PAGES = 8;
const NONE = '\u0000';
const NO_FILTERS = {};
const NO_HITS: Hit[] = [];
const ALL = 'all';

const ICONS: Record<QuickKind, IconType> = {
  page: ChevronRight,
  person: User,
  group: Users,
  event: CalendarDays,
  app: Plug,
  club: FileText,
  admin: Settings,
  message: MessageCircle,
  news: Newspaper,
  ride: Car,
  file: FileText,
};

const optionId = (key: string) => `quick-option-${key}`;
const hostOf = (url: string) => url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];

/** Voller Name dazu, wenn der Anzeigename (oft nur der Vorname) Personen nicht unterscheidet. */
const personSub = (p: DirectoryRow) => {
  const full = [p.first_name, p.last_name].filter(Boolean).join(' ');
  return [full === p.display_name ? '' : full, p.departments].filter(Boolean).join(', ') || undefined;
};

function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), SETTLE_MS);
    return () => clearTimeout(id);
  }, [value]);
  return settled;
}

type Entry = QuickRow & { words?: string };

/** Seiten, Apps, Seiten und Links des Vereins, Verwaltung (nur Vereins-Admins); alles schon auf dem Gerät. */
function useEntries(): Entry[] {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const modules = useModules();
  const cfg = useClubConfig();
  const admin = useIsClubAdmin();
  const areas = useAdminAreas();
  const { data: ext } = useQuery<ExtRecordRow>(Q_EXT_MENU, [useMe()]);
  const out: Entry[] = [];
  for (const p of QUICK_PAGES)
    if (!p.module || modules[p.module])
      out.push({ key: `page-${p.id}`, kind: 'page', title: p.term ? terms[p.term].other : tr(p.label!), words: p.hint ? tr(p.hint) : undefined, href: p.href });
  if (modules.integrations)
    for (const m of extMenus(ext)) out.push({ key: `app-${m.id}`, kind: 'app', title: m.title, words: m.source, sub: tr('quick.external', { host: hostOf(m.url) }), url: m.url });
  for (const p of cfg.info_pages?.pages ?? []) out.push({ key: `info-${p.id}`, kind: 'club', title: p.title, words: p.hint ?? undefined, href: `/info/${p.id}` });
  (cfg.menu_links?.links ?? []).forEach((l, i) => out.push({ key: `link-${i}`, kind: 'club', title: l.title, words: l.hint ?? undefined, sub: tr('quick.external', { host: hostOf(l.url) }), url: l.url }));
  if (admin) {
    const label = tr('quick.kind.admin');
    out.push({ key: 'admin-home', kind: 'admin', title: label, href: '/admin' });
    // Der Name des Bereichs findet auch seine Seiten („Verwaltung prot“)
    for (const g of areas) for (const a of g.items) out.push({ key: a.testID, kind: 'admin', title: a.label, sub: a.help, words: `${label} ${g.title} ${a.help}`, href: a.href });
  }
  return out;
}

/** Zeilen zum Begriff; `pending`, solange die lokale Datenbank noch zum vorigen Begriff antwortet. */
function useQuickResults(typed: string): { sections: QuickSection[]; pending: boolean; searching: boolean; failed: boolean; offline: boolean } {
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const modules = useModules();
  const online = useStatus().connected;
  const entries = useEntries();
  const settled = useSettled(typed);
  const deep = typed.length >= 2;
  const ask = settled.length >= 2 ? settled : '';

  const words = useMemo(() => searchWords(ask).filter((w) => w.length >= 2), [ask]);
  const groups = useWordGroups(words);
  const local = useLocalSearch(groups, NO_FILTERS);
  const people = useDirectory(ask && modules.directory ? ask : NONE, '', '', '');
  const mine = useMyRudel().data;
  const discover = useDiscoverRudel().data;
  const server = useServerSearch(online ? typed : '', NO_FILTERS);
  const remote = deep && server.answered === typed ? server.hits : NO_HITS;

  const device = useMemo(() => {
    const hits = bestFirst(deviceHits(local, groups), groups, new Date().toISOString());
    const first = (type: Hit['type'], n: number) => hits.filter((h) => h.type === type).slice(0, n);
    return { shown: [...first('event', QUICK_LIMIT.event), ...first('message', QUICK_LIMIT.message), ...first('news', QUICK_LIMIT.news)], keys: new Set(hits.map((h) => `${h.type}-${h.id}`)) };
  }, [local, groups]);
  // Was das Gerät auch hat, aber wegen der Grenze nicht zeigt, soll nicht als Fund des Servers erscheinen
  const extra = useMemo(() => remote.filter((h) => !device.keys.has(`${h.type}-${h.id}`)), [remote, device]);
  const ids = useMemo(() => {
    const all = [...device.shown, ...extra];
    return { occurrences: [], conversations: [], rides: [], files: all.filter((h) => h.type === 'file').map((h) => h.id), members: [...new Set(all.map((h) => h.author_id).filter((x): x is string => !!x))] };
  }, [device, extra]);
  const ctx = useSearchContext(ids);

  const row = (h: Hit): QuickRow | null => {
    const href = hitTarget(h);
    if (!href) return null;
    const key = `${h.type}-${h.id}`;
    const folded = foldedHit(h, ctx.files.get(h.id), ctx);
    if (folded) return { key, kind: h.type, title: tr(folded), href };
    const by = h.author_id ? ctx.members.get(h.author_id)?.display_name : (h.source_name ?? undefined);
    const day = h.at ? (h.type === 'event' ? fmtWhen(h.at, dl) : fmtNear(h.at, dl)) : '';
    // Der Server nennt jede Nachricht nur „Nachricht“, der Ausschnitt sagt mehr
    return { key, kind: h.type, title: (h.type === 'message' ? h.snippet : '') || h.title || h.snippet, sub: by && day ? tr('quick.by', { name: by, day }) : by || day || undefined, href };
  };
  const rowsOf = (hits: Hit[]) => hits.map(row).filter((r) => r !== null);

  if (!typed) return { sections: [{ kind: 'page', rows: entries.filter((e) => e.kind === 'page').slice(0, START_PAGES) }], pending: false, searching: false, failed: false, offline: !online };
  const clubGroups = [...mine, ...discover]
    .filter((r, i, a) => a.findIndex((x) => x.id === r.id) === i && r.kind !== 'all_members' && !r.archived_at)
    .map((r): Entry => ({ key: `rudel-${r.id}`, kind: 'group', title: r.name, face: { id: r.id, name: r.name, color: r.color }, href: `/groups/${r.id}` }));
  const fixed = (['page', 'app', 'club', 'admin'] as const).flatMap((kind) => matchEntries(typed, entries.filter((e) => e.kind === kind), QUICK_LIMIT[kind]));
  const rows: QuickRow[] = [
    ...fixed,
    ...matchEntries(typed, clubGroups, QUICK_LIMIT.group),
    ...(deep && ask ? [...people.data.map((p): QuickRow => ({ key: `person-${p.id}`, kind: 'person', title: p.display_name, sub: personSub(p), face: { id: p.id, name: p.display_name, color: p.avatar_color }, href: `/members/${p.id}` })), ...rowsOf(device.shown)] : []),
  ];
  return {
    sections: quickSections(rows, rowsOf(extra)),
    pending: deep && (settled !== typed || local.fetching || people.isFetching),
    searching: deep && server.searching,
    failed: deep && online && server.failed && !server.searching,
    offline: !online,
  };
}

export function QuickSearchDialog({ onClose }: { onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const { height } = useWindowDimensions();
  const tone = useGroupTone();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  // Enter vor dem Ergebnis: geöffnet wird erst, was zum getippten Begriff gehört
  const [enter, setEnter] = useState(false);
  const typed = q.trim();
  const { sections, pending, searching, failed, offline } = useQuickResults(typed);

  const all: QuickRow | null = typed.length >= 2 ? { key: ALL, kind: 'page', title: tr('quick.all', { q: typed }), href: `/search?q=${encodeURIComponent(typed)}` } : null;
  const found = sections.flatMap((s) => s.rows);
  const rows = all ? [...found, all] : found;
  const keys = rows.map((r) => r.key);
  const current = currentKey(keys, picked);

  const go = (r: QuickRow | undefined) => {
    if (!r) return;
    onClose();
    if (r.url) openLink(r.url);
    // Bereiche wie über die Seitenleiste, Treffer mit eigenem Schritt im Verlauf
    else leaveFromSheet(() => (r.kind === 'page' && r.key !== ALL ? router.navigate(r.href as never) : router.push(r.href as never)));
  };

  useEffect(() => {
    if (!enter || pending) return;
    setEnter(false);
    go(rows.find((r) => r.key === current));
  }, [enter, pending]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (current) document.getElementById(optionId(current))?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  // Tab wechselt nur zwischen Feld und „Schließen“: Der Fokusfang nähme rückwärts die letzte Zeile, dort wirken die Pfeile nicht
  const input = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      const close = document.querySelector<HTMLElement>('[data-testid="quick-search-close"]');
      (document.activeElement === input.current ? close : input.current)?.focus();
    };
    window.addEventListener('keydown', onTab, true);
    return () => window.removeEventListener('keydown', onTab, true);
  }, []);

  const onKey = (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
    const { key, isComposing } = e.nativeEvent as TextInputKeyPressEventData & { isComposing?: boolean };
    if (isComposing) return;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      e.preventDefault();
      setPicked(moveKey(keys, current, key === 'ArrowDown' ? 1 : -1));
    } else if (key === 'Enter') {
      e.preventDefault();
      setEnter(true);
    }
  };

  const label = (kind: QuickSection['kind']) =>
    kind === 'person' ? cap(terms.member.other) : kind === 'group' ? cap(terms.group.other) : kind === 'event' ? cap(terms.event.other) : tr(`quick.kind.${kind}`);
  const busy = pending || searching;
  const status = found.length ? tr('quick.count', { count: found.length }) : busy ? tr('quick.searching') : failed ? '' : tr('quick.none');

  const option = (r: QuickRow) => {
    const on = r.key === current;
    const Icon = r.key === ALL ? Search : r.url ? ExternalLink : ICONS[r.kind];
    return (
      <Pressable
        key={r.key}
        id={optionId(r.key)}
        testID={r.key === ALL ? 'quick-search-all' : `quick-hit-${r.key}`}
        role="option"
        aria-selected={on}
        {...({ tabIndex: -1 } as object)}
        onPress={() => go(r)}
        style={(s) => [styles.row, on && { backgroundColor: t.surface2 }, s.pressed && { opacity: 0.8 }]}
      >
        {r.face && r.kind === 'person' ? (
          <Avatar id={r.face.id} name={r.face.name} color={r.face.color} size={28} />
        ) : r.face ? (
          <GroupAvatar id={r.face.id} name={r.face.name} color={tone(r.face.id, r.face.color)} size={28} />
        ) : (
          <View style={{ width: 28, alignItems: 'center' }}>
            <Icon size={20} color={on ? t.text : t.muted} strokeWidth={1.8} />
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
            {r.title}
          </Text>
          {r.sub ? (
            <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
              {r.sub}
            </Text>
          ) : null}
        </View>
      </Pressable>
    );
  };

  return (
    // Ohne Einblenden: Fokusfang und Dialogrolle gelten in react-native-web erst nach dem Ende der Animation
    <AppModal visible transparent animationType="none" onRequestClose={onClose} aria-label={tr('quick.title')}>
      <View style={[styles.wrap, { paddingTop: Math.min(90, Math.round(height * 0.1)) }]}>
        {/* Kein Pressable: Es wäre fokussierbar, der Fokusfang landete dann hier statt im Feld */}
        <View testID="quick-search-backdrop" aria-hidden {...({ onClick: onClose } as object)} style={styles.backdrop} />
        <View testID="quick-search" style={[styles.box, { backgroundColor: t.surface, borderColor: t.border, maxHeight: Math.round(height * 0.75) }, t.shadow as object]}>
          <View style={[styles.field, { borderBottomColor: t.divider }]}>
            <Search size={20} color={t.muted} strokeWidth={2} />
            <TextInput
              testID="quick-search-input"
              autoFocus
              value={q}
              onChangeText={(v) => {
                setQ(v);
                setPicked(null);
                setEnter(false);
              }}
              onKeyPress={onKey}
              autoComplete="off"
              autoCorrect={false}
              spellCheck={false}
              aria-label={tr('quick.title')}
              placeholder={tr('quick.placeholder', { member: terms.member.one, event: terms.event.one, group: terms.group.one })}
              placeholderTextColor={t.muted}
              role="combobox"
              aria-expanded={rows.length > 0}
              {...({ ref: input, 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox', 'aria-controls': 'quick-search-list', 'aria-activedescendant': current ? optionId(current) : undefined } as object)}
              style={[styles.input, { color: t.text }, { outlineStyle: 'none' } as object]}
            />
            <IconButton testID="quick-search-close" icon={X} label={tr('common.close')} onPress={onClose} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 8 }}>
            <View id="quick-search-list" testID="quick-search-list" {...({ role: 'listbox' } as object)} aria-label={tr('quick.results')} style={{ gap: 6 }}>
              {sections.map((s) => (
                <View key={s.kind} testID={`quick-section-${s.kind}`} role="group" aria-label={label(s.kind)}>
                  <Text aria-hidden style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 2, fontSize: FS.sm, fontWeight: '700', color: t.muted }}>
                    {label(s.kind)}
                  </Text>
                  {s.rows.map(option)}
                </View>
              ))}
              {all ? option(all) : null}
            </View>
            {failed ? (
              <Text testID="quick-search-failed" role="alert" style={[styles.note, { color: t.danger }]}>
                {tr('quick.failed')}
              </Text>
            ) : typed && !found.length && !busy ? (
              <Text testID="quick-search-none" style={styles.note}>
                {tr('quick.noneHint')}
              </Text>
            ) : null}
          </ScrollView>
          <View style={[styles.foot, { borderTopColor: t.divider }]}>
            <Text style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{offline ? tr('quick.offline') : tr('quick.hint')}</Text>
            <Text testID="quick-search-status" role="status" aria-live="polite" style={{ fontSize: FS.sm, color: t.muted }}>
              {typed ? status : ''}
            </Text>
          </View>
        </View>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', paddingHorizontal: 16 },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.5)' },
  box: { width: '100%', maxWidth: 640, borderRadius: 10, borderWidth: 1, overflow: 'hidden' },
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingLeft: 16, paddingRight: 6, borderBottomWidth: 1 },
  input: { flex: 1, minWidth: 0, minHeight: 54, fontSize: FS.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, paddingVertical: 6, borderRadius: CARD_RADIUS },
  note: { paddingHorizontal: 12, paddingVertical: 12, fontSize: FS.md },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: 1 },
});
