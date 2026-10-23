/**
 * Suche (SPEC-v2 § 6, Entwurf „Startblock“): Termine, Nachrichten und Neuigkeiten über den Server (pg_search, Rechte per
 * RLS, braucht eine Verbindung), Personen und Gruppen aus der lokalen Datenbank (auch offline). Ergebnisse nach Art
 * gruppiert, oben ein Filter mit Anzahl.
 */
import { useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms } from '../src/club-config';
import { useDirectory, useDiscoverRudel, useMyRudel } from '../src/data';
import { useI18n } from '../src/i18n';
import { useSession } from '../src/session';
import { FAMILY, FS } from '../src/ui/fonts';
import { CalendarDays, type IconType, MessageCircle, Newspaper, Search as SearchIcon, User, Users, WifiOff, X } from '../src/ui/icons';
import { EmptyState, Loading, Screen, ScreenHeader, Segmented, Text, TextInput } from '../src/ui/kit';
import { accentText, focusRing, RADIUS, useTheme } from '../src/ui/theme';

interface Hit {
  type: 'event' | 'message' | 'news';
  id: string;
  title: string;
  snippet: string;
}

type Kind = 'event' | 'message' | 'news' | 'person' | 'rudel';
const ORDER: Kind[] = ['event', 'message', 'news', 'person', 'rudel'];
const SERVER: Kind[] = ['event', 'message', 'news'];
const ICON: Record<Kind, IconType> = { event: CalendarDays, message: MessageCircle, news: Newspaper, person: User, rudel: Users };

interface Row {
  kind: Kind;
  key: string;
  title: string;
  sub: string;
  testID: string;
  onPress?: () => void;
}

/** Treffer im Titel hervorheben, wenn er wörtlich vorkommt (die Server-Suche findet auch Ähnliches). */
function Highlighted({ text, q }: { text: string; q: string }) {
  const t = useTheme();
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  const style = { fontSize: FS.lg - 1, lineHeight: 21, fontWeight: '700' as const, color: t.text };
  if (i < 0) return <Text style={style}>{text}</Text>;
  return (
    <Text style={style}>
      {text.slice(0, i)}
      <Text style={{ backgroundColor: t.primary, color: t.onPrimary }}>{text.slice(i, i + q.length)}</Text>
      {text.slice(i + q.length)}
    </Text>
  );
}

export default function Search() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const terms = useAllTerms();
  const status = useStatus();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [failed, setFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [tab, setTab] = useState<'all' | Kind>('all');
  const [focused, setFocused] = useState(false);
  const term = q.trim();
  const active = term.length >= 2;

  useEffect(() => {
    if (term.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    // Bis die Antwort da ist „Suche läuft“, nicht schon „Nichts gefunden“; veraltete Antworten verwerfen
    let live = true;
    setSearching(true);
    const id = setTimeout(() => {
      auth
        .apiGet<{ hits: Hit[] }>(`/api/v1/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (!live) return;
          setHits(r.hits);
          setFailed(false);
        })
        .catch(() => live && setFailed(true))
        .finally(() => live && setSearching(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, term, auth]);

  // Lokal: Personen über das Verzeichnis, Gruppen aus meinen und den offenen
  // Ohne Suchbegriff ein Wert, der nie passt: '' hieße „alle“ und hielte 200 Zeilen beobachtet
  const people = useDirectory(active ? term : '\u0000', '', '', '').data;
  const mine = useMyRudel().data;
  const discover = useDiscoverRudel().data;

  const rows = useMemo(() => {
    if (!active) return [] as Row[];
    const lower = term.toLowerCase();
    const out: Row[] = hits.map((h) => ({
      kind: h.type,
      key: `${h.type}-${h.id}`,
      // Nachrichten haben keinen eigenen Titel: der Text ist der Treffer
      title: h.type === 'message' ? h.snippet || h.title : h.title,
      sub: h.type === 'message' ? tr('search.message') : h.snippet || (h.type === 'event' ? terms.event.one : tr('search.news')),
      testID: 'search-hit',
      onPress: h.type === 'news' ? () => router.push(`/neuigkeiten/${h.id}`) : undefined,
    }));
    for (const p of people.slice(0, 20))
      out.push({
        kind: 'person',
        key: `person-${p.id}`,
        title: p.display_name,
        sub: [p.departments, p.roles].filter(Boolean).join(' · ') || terms.member.one,
        testID: 'search-hit-person',
        onPress: () => router.push(`/verzeichnis/${p.id}`),
      });
    const seen = new Set<string>();
    for (const r of [...mine, ...discover]) {
      if (seen.has(r.id) || r.kind === 'all_members' || r.archived_at || !r.name.toLowerCase().includes(lower)) continue;
      seen.add(r.id);
      out.push({
        kind: 'rudel',
        key: `rudel-${r.id}`,
        title: r.name,
        sub: tr('search.groupMembers', { count: r.member_count, group: terms.group.one, member: terms.member.one, members: terms.member.other }),
        testID: 'search-hit-rudel',
        onPress: () => router.push(`/rudel/${r.id}`),
      });
    }
    return out;
  }, [active, term, hits, people, mine, discover, terms, tr]);

  const offline = !status.connected;
  const label: Record<Kind, string> = {
    event: terms.event.other,
    message: tr('search.messages'),
    news: tr('search.newsOther'),
    person: terms.member.other,
    rudel: terms.group.other,
  };
  const count = (k: 'all' | Kind) => (k === 'all' ? rows.length : rows.filter((r) => r.kind === k).length);
  const groups = ORDER.filter((k) => tab === 'all' || tab === k)
    .map((k) => ({ k, items: rows.filter((r) => r.kind === k), needsNet: offline && active && SERVER.includes(k) }))
    .filter((g) => g.items.length > 0 || (g.needsNet && tab === g.k));
  const serverPending = active && searching && !hits.length;

  return (
    <Screen testID="search">
      <ScreenHeader title={tr('nav.search')} />
      <View style={styles.wrap}>
        <View style={[styles.field, { backgroundColor: t.surface, borderColor: focused ? accentText(t) : t.dark ? t.surface : t.border }, focused && focusRing(t)]}>
          <SearchIcon size={20} color={t.muted} strokeWidth={2} />
          <TextInput
            testID="search-input"
            accessibilityLabel={tr('search.term')}
            value={q}
            onChangeText={setQ}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={tr('search.placeholderAll', { events: terms.event.other, members: terms.member.other })}
            placeholderTextColor={t.faint}
            autoFocus
            style={[styles.input, { color: t.text }, { outlineStyle: 'none' } as object]}
          />
          {q ? (
            <Pressable testID="search-clear" accessibilityRole="button" accessibilityLabel={tr('search.clear')} onPress={() => setQ('')} style={styles.clear}>
              <X size={18} color={t.muted} strokeWidth={2} />
            </Pressable>
          ) : null}
        </View>

        {offline ? (
          <View testID="search-offline" accessibilityRole="alert" style={[styles.notice, { borderColor: t.signal }]}>
            <WifiOff size={18} color={t.signal} strokeWidth={2} />
            <Text style={{ flex: 1, fontSize: FS.md - 1, lineHeight: 20, color: t.text }}>
              {tr('search.offline', { events: terms.event.other, members: terms.member.other, groups: terms.group.other })}
            </Text>
          </View>
        ) : null}
        {failed && !offline ? (
          <Text testID="search-error" style={{ fontSize: FS.sm, color: t.danger }}>
            {tr('search.unavailable')}
          </Text>
        ) : null}

        {active && rows.length ? (
          <Segmented
            value={tab}
            onChange={setTab}
            options={(['all', ...ORDER] as const)
              .filter((k) => k === 'all' || count(k) > 0 || tab === k)
              .map((k) => ({ key: k, testID: `search-tab-${k}`, label: tr('search.tabCount', { label: k === 'all' ? tr('search.all') : label[k], count: count(k) }) }))}
          />
        ) : null}

        {!active ? <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('search.hint')}</Text> : null}

        <View accessibilityLiveRegion="polite">
          {groups.map((g) => (
            <View key={g.k} testID={`search-group-${g.k}`}>
              <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl - 2, color: t.text, marginTop: 14, marginBottom: 2 }}>
                {label[g.k]}
              </Text>
              {g.needsNet && !g.items.length ? <Text style={{ fontSize: FS.md - 1, color: t.muted, marginVertical: 4 }}>{tr('search.needsNet')}</Text> : null}
              {g.items.map((r) => {
                const Icon = ICON[r.kind];
                const body = (
                  <>
                    <View style={[styles.iconBox, { backgroundColor: t.surface }]}>
                      <Icon size={18} color={accentText(t)} strokeWidth={2} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Highlighted text={r.title} q={term} />
                      {r.sub ? (
                        <Text numberOfLines={2} style={{ fontSize: FS.sm, color: t.muted }}>
                          {r.sub}
                        </Text>
                      ) : null}
                    </View>
                  </>
                );
                return r.onPress ? (
                  <Pressable
                    key={r.key}
                    testID={r.testID}
                    accessibilityRole="button"
                    onPress={r.onPress}
                    style={(s) => [styles.hit, { borderBottomColor: t.divider }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
                  >
                    {body}
                  </Pressable>
                ) : (
                  <View key={r.key} testID={r.testID} style={[styles.hit, { borderBottomColor: t.divider }]}>
                    {body}
                  </View>
                );
              })}
            </View>
          ))}
        </View>

        {serverPending && !offline ? <Loading label={tr('search.running')} /> : null}
        {active && !searching && rows.length === 0 && !failed && !offline ? <EmptyState>{tr('search.emptyHint')}</EmptyState> : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { maxWidth: 720, width: '100%', gap: 12 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 14, paddingRight: 6, borderRadius: RADIUS, borderWidth: 1 },
  input: { flex: 1, minWidth: 0, fontSize: FS.lg, minHeight: 46 },
  clear: { width: 36, height: 36, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: RADIUS, borderWidth: 1 },
  hit: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 10, borderBottomWidth: 1 },
  iconBox: { width: 36, height: 36, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});
