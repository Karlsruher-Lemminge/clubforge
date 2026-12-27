/**
 * Chats (F-CHAT-02, Entwurf 0.8.3): Ungelesenes als eigener Abschnitt oben, darunter Gelesenes. Je Zeile Bild oder Symbol
 * (Gruppe in ihrer Farbe, Personen rund, Termin und Fahrt als Symbol), Titel, letzte Nachricht, Zeit und Zähler; die
 * Vereinsfarbe steht nur dort, wo jemand die Person erwähnt. Gesucht wird über die Lupe im Kopf, sie findet auch Nachrichten.
 */
import { cap, CHAT_SORTS, type ChatPlaces, CHATS_ARCHIVE, CHATS_POLLS, dateLocale, fmtDay, fmtStamp, fmtTerms, lastReadChat, markdownToPlain, muteToggle, placeChats, quietGroups, setNotifyLevel, showsArchive, sortChats } from '@clubforge/core';
import { usePowerSync, useStatus } from '@powersync/react';
import { router, usePathname } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useArchiveChat } from '../../src/archive-chat';
import { lastMessageLine } from '../../src/chat-preview';
import { useAllTerms, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type ChatRow, useArchivedChatCount, useChats, useNowIso, usePolls, useTopicGroups } from '../../src/data';
import { useDisplay } from '../../src/display';
import { useGroupTone } from '../../src/group-tones';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { leave, leaveFromSheet } from '../../src/ui/back';
import { useGroupCounts } from '../../src/ui/calendar-groups';
import { conversationTitle } from '../../src/ui/chat';
import { rowA11yActions, type RowSwipe, type SwipeAction, SwipeList, SwipeRow, useRowSwipe } from '../../src/ui/chat-row-swipe';
import { FS } from '../../src/ui/fonts';
import { Archive, ArrowUpDown, CalendarDays, Car, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Hash, type IconType, ListChecks, MessageCircle, Moon, Newspaper, Plus, Search, Users } from '../../src/ui/icons';
import { GroupAvatar } from '../../src/ui/group-icon';
import { Avatar, Badge, CONTROL_TEXT_MAX, EmptyState, Group, HeaderBrand, IconButton, ListRow, NavyHeader, Screen, ScreenHeader, Segmented, Text, useTextScale } from '../../src/ui/kit';
import { ListPlaceholders, useFirstSync } from '../../src/ui/list-placeholders';
import { CHAT_OPENED, CHAT_RESTING, groupsTab, type GroupsTab, type RestingChat, useRemembered, useStored } from '../../src/ui/remember';
import { Sheet } from '../../src/ui/sheet';
import { SortSheet } from '../../src/ui/sort-sheet';
import { SplitEmpty, useInListPane, useInSplit, useSelectedId } from '../../src/ui/split';
import { accentText, focusRing, useTheme } from '../../src/ui/theme';
import { showUndo, UndoHint } from '../../src/ui/undo-hint';
import { ConversationPage } from './[id]';

const FILTERS = ['all', 'dm', 'rudel', 'event', 'ride'] as const;
type Filter = (typeof FILTERS)[number];

const matches = (c: ChatRow, f: Filter) =>
  f === 'all' || (f === 'dm' && c.kind === 'dm') || (f === 'rudel' && (c.kind === 'channel' || c.kind === 'topic')) || (f === 'event' && c.kind === 'event') || (f === 'ride' && c.kind === 'ride');

/** Die andere Person einer Direktnachricht (für Profilbild und Farbe). */
const otherOf = (raw: string | null, me: string): string | null => {
  try {
    return (raw ? (JSON.parse(raw) as string[]) : []).find((id) => id !== me) ?? null;
  } catch {
    return null;
  }
};

const peopleOf = (raw: string | null): number => {
  try {
    return raw ? (JSON.parse(raw) as string[]).length : 0;
  } catch {
    return 0;
  }
};

/** Zeit der letzten Aktivität: heute als Uhrzeit, sonst als Tag. */
function when(iso: string | null, locale: 'de' | 'en'): string {
  if (!iso) return '';
  const dl = dateLocale(locale);
  return fmtStamp(iso, dl);
}

/** Übersicht `/chats`: am Handy die Liste; zweispaltig steht sie schon links (Layout), rechts dann die zuletzt gelesene Unterhaltung. */
export default function ChatsIndex() {
  return useInSplit() ? <Resting /> : <ChatsList />;
}

/**
 * Zuletzt gelesene Unterhaltung neben der Liste. Sie steht nur da: Neues darin bleibt ungelesen, bis jemand sie in der
 * Liste wählt oder rechts etwas antippt oder schreibt. Bloßes Ansehen und Scrollen zählt nicht.
 */
export function Resting() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { data, isLoading } = useChats();
  const [opened] = useStored<string>(CHAT_OPENED);
  const [resting, setResting] = useStored<RestingChat | null>(CHAT_RESTING);
  const known = !!resting && data.some((c) => c.id === resting.id);
  // Einmal wählen und dabei bleiben, auch wenn anderswo gelesen wird; nur wenn sie verschwindet (archiviert), die nächste
  useEffect(() => {
    if (isLoading || known) return;
    const id = lastReadChat(data, opened);
    if (id || resting) setResting(id ? { id, touched: false } : null);
  }, [isLoading, known, data, opened, resting, setResting]);
  useEffect(() => () => setResting(null), [setResting]);
  if (!resting || !known) return isLoading ? <View style={{ flex: 1, backgroundColor: t.bg }} /> : <SplitEmpty>{tr('nav.split.chats')}</SplitEmpty>;
  const touch = () => {
    if (!resting.touched) setResting({ ...resting, touched: true });
  };
  return (
    <View
      testID="chat-resting"
      style={{ flex: 1 }}
      // Nur zusehen, nie übernehmen: der Tipp geht an die Unterhaltung
      onStartShouldSetResponderCapture={() => {
        touch();
        return false;
      }}
      {...({ onFocus: touch } as object)}
    >
      <ConversationPage key={resting.id} id={resting.id} resting={!resting.touched} />
    </View>
  );
}

/** Was in der Liste als gewählt gilt: die Unterhaltung aus der Adresse, sonst die ruhende rechts. */
function useOpenChat(): { id: string | null; reading: string | null; selected: string | null } {
  const selected = useSelectedId('/chats', ['neu', 'umfrage', 'umfragen', 'archiv']);
  const [resting] = useStored<RestingChat | null>(CHAT_RESTING);
  const shown = useInListPane() ? (resting ?? null) : null;
  return { id: selected ?? shown?.id ?? null, reading: selected ?? (shown?.touched ? shown.id : null), selected };
}

/** Liste der Chats oder der Archivierten. Neben der Unterhaltung entscheidet die Adresse, allein die Seite (`archive`). */
export function ChatsList({ archive = false }: { archive?: boolean }) {
  const path = usePathname();
  const pane = useInListPane();
  const kept = useRef(false);
  kept.current = showsArchive(kept.current, path);
  const archived = pane ? kept.current : archive;
  return <ChatList key={archived ? 'archive' : 'chats'} archived={archived} />;
}

/** Kopf der Archivierten: am Handy wie jede Unterseite. In der Liste links meldet er kein Zurück an, das gehört der Unterhaltung rechts. */
function ArchiveHeader({ pane }: { pane: boolean }) {
  const { t: tr } = useI18n();
  if (!pane) return <NavyHeader title={tr('chat.archive.title')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/chats'))} />;
  return (
    <HeaderBrand.Provider value={<IconButton testID="chats-archive-back" icon={ChevronLeft} label={tr('common.back')} onPress={() => leave(() => router.replace('/chats'))} />}>
      <ScreenHeader title={tr('chat.archive.title')} />
    </HeaderBrand.Provider>
  );
}

/** Ruhige Zeilen unter der Liste: Umfragen und Archiviertes, jeweils nur, wenn es etwas gibt. */
function ChatLinks() {
  const { t: tr } = useI18n();
  const archived = useArchivedChatCount();
  const polls = usePolls().data;
  const on = useModule('polls');
  const open = polls.filter((p) => p.open).length;
  return (
    <View>
      {on && polls.length ? <QuietLink testID="chats-polls" icon={ListChecks} label={open ? tr('polls.openCount', { count: open }) : tr('polls.all')} onPress={() => leave(() => router.push(CHATS_POLLS))} /> : null}
      {archived ? <QuietLink testID="chats-archived" icon={Archive} label={tr('chat.archive.row', { count: archived })} onPress={() => leave(() => router.push(CHATS_ARCHIVE))} /> : null}
    </View>
  );
}

/** Ruhige Zeile: führt weiter oder klappt auf (`open`). Mit Unterzeile (`help`) steht der Titel wie der einer Unterhaltung. */
function QuietLink({ testID, icon: Icon, label, help, open, onPress }: { testID: string; icon: IconType; label: string; help?: string; open?: boolean; onPress: () => void }) {
  const t = useTheme();
  const End = open === undefined ? ChevronRight : open ? ChevronUp : ChevronDown;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      {...(open === undefined ? null : { accessibilityState: { expanded: open }, 'aria-expanded': open })}
      onPress={onPress}
      style={({ pressed, ...st }) => [
        { maxWidth: 720, minHeight: help ? 64 : 48, flexDirection: 'row', alignItems: 'center', gap: 12 },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
      ]}
    >
      <View style={{ width: 44, alignItems: 'center' }}>
        <Icon size={20} color={t.muted} strokeWidth={2} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={help ? { color: t.text, fontSize: FS.lg - 1, fontWeight: '700' } : { color: t.muted, fontSize: FS.md }}>
          {label}
        </Text>
        {help ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: t.muted, fontSize: FS.md - 1 }}>{help}</Text> : null}
      </View>
      <End size={18} color={t.muted} strokeWidth={2.2} />
    </Pressable>
  );
}

interface NewOption {
  testID: string;
  icon: IconType;
  title: string;
  help: string;
  go: () => void;
}

/** „+“ in den Chats: jemandem schreiben, ein Thema starten oder einer Gruppe beitreten, je nachdem, was geht. */
function NewSheet({ options, onClose }: { options: NewOption[]; onClose: () => void }) {
  const { t: tr } = useI18n();
  return (
    <Sheet testID="chat-new-sheet" title={tr('chat.start.title')} onClose={onClose}>
      <Group>
        {options.map((o) => (
          <ListRow
            key={o.testID}
            testID={o.testID}
            icon={o.icon}
            title={o.title}
            subtitle={o.help}
            onPress={() => {
              onClose();
              leaveFromSheet(o.go);
            }}
          />
        ))}
      </Group>
    </Sheet>
  );
}

/** Titel einer Zeile, nach dem auch „Name, A bis Z“ ordnet. */
const chatTitle = (c: ChatRow, tr: ReturnType<typeof useI18n>['t'], terms: ReturnType<typeof useAllTerms>, locale: 'de' | 'en'): string =>
  c.kind === 'event' ? (c.event_title ?? cap(terms.event.one)) : c.kind === 'ride' ? tr('chat.kind.rideTitle', { event: c.event_title ?? terms.event.one }) : conversationTitle(c, tr, terms, locale);

function ChatList({ archived }: { archived: boolean }) {
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const dm = useModule('direct_messages');
  const rides = useModule('rides');
  const { data: chats, isLoading } = useChats(archived);
  const { prefs, set } = useDisplay();
  const [sorting, setSorting] = useState(false);
  const data = useMemo(() => sortChats(chats, prefs.chatSort, (c) => chatTitle(c, tr, terms, locale), dateLocale(locale)), [chats, prefs.chatSort, tr, terms, locale]);
  const synced = !!useStatus().hasSynced;
  const firstSync = useFirstSync();
  const waiting = (isLoading || firstSync) && !data.length;
  const pane = useInListPane();
  const me = useMe();
  const open = useOpenChat();
  const [chosen, setFilter] = useRemembered<Filter>(`chats.filter.${me}`, 'all');
  const filter = archived ? 'all' : chosen;
  // Steht rechts eine Unterhaltung, bleibt jede Zeile an ihrem Platz, bis man die Chats neu öffnet (`placeChats`). Vor dem
  // ersten Sync nicht: da kommen die Unterhaltungen erst nach und nach
  const places = useRef<ChatPlaces | null>(null);
  const sorted = useRef(prefs.chatSort);
  if (sorted.current !== prefs.chatSort) {
    sorted.current = prefs.chatSort;
    places.current = null; // neu gewählt: alles neu ordnen, auch neben einer offenen Unterhaltung
  }
  const placed = useMemo(() => (places.current = placeChats(places.current, data, synced && !!open.id, open.reading)), [data, synced, open.id, open.reading]);
  // Nach Tagen genau genug; eine neue Nachricht ändert `data` und holt die Gruppe sofort zurück
  const day = useNowIso().slice(0, 10);
  const quiet = useMemo(() => quietGroups(archived ? [] : data, new Date(day)), [archived, data, day]);
  const sections = useMemo(() => {
    const byId = new Map(data.map((c) => [c.id, c]));
    const pick = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []).filter((c) => matches(c, filter));
    const read = pick(placed.read);
    return { unread: pick(placed.unread), read: read.filter((c) => !quiet.has(c.id)), quiet: read.filter((c) => quiet.has(c.id)) };
  }, [data, placed, filter, quiet]);
  // Steht rechts eine der ruhigen Gruppen, ist sie links zu sehen, bis jemand zuklappt
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  const showQuiet = unfolded ?? sections.quiet.some((c) => c.id === open.id);
  const label: Record<Filter, string> = {
    all: tr('chat.filters.all'),
    dm: tr('chat.filters.dm'),
    rudel: cap(g.other),
    event: cap(terms.event.other),
    ride: tr('chat.filters.rides'),
  };
  // Fahrten nur, wenn es sie gibt: Modul an oder noch Fahrt-Chats auf dem Gerät
  const filters = FILTERS.filter((f) => f !== 'ride' || rides || data.some((c) => c.kind === 'ride'));
  const { joinable, loading: counting } = useGroupCounts();
  const [, setGroupsTab] = useStored<GroupsTab>(groupsTab(me));
  const [starting, setStarting] = useState(false);
  const direct = () => router.push('/chats/neu');
  const discover = () => {
    setGroupsTab('discover');
    router.push('/rudel');
  };
  const create = () => leave(direct);
  const topics = useTopicGroups();
  const mayTopic = topics.ids.size > 0;
  const options: NewOption[] = [
    ...(dm ? [{ testID: 'chat-new-direct', icon: MessageCircle, title: tr('chat.kind.dm'), help: tr('chat.start.direct'), go: direct }] : []),
    ...(mayTopic ? [{ testID: 'chat-new-topic', icon: Hash, title: fmtTerms(tr('chat.new.startTopic'), g, terms), help: fmtTerms(tr('chat.start.topic'), g), go: () => router.push('/chats/neu?thema=1') }] : []),
    ...(joinable ? [{ testID: 'chat-new-join', icon: Users, title: fmtTerms(tr('chat.start.join'), g), help: fmtTerms(tr('chat.start.more', { count: joinable }), g), go: discover }] : []),
  ];
  // Nur eine Möglichkeit: gleich dorthin, ohne Blatt. Erst wenn alles geladen ist, sonst führte ein schneller Tipp woanders
  // hin als ein später; das Blatt füllt sich, während es aufgeht
  const only = options.length === 1 && !counting && !topics.loading ? options[0] : null;
  const plus = only ? () => leave(only.go) : () => setStarting(true);
  const some = sections.unread.length + sections.read.length + sections.quiet.length > 0;
  const swipe = useRowSwipe();
  const line: LineGesture = { swipe, selected: open.selected };
  return (
    <View style={{ flex: 1 }}>
    {archived && !pane ? <ArchiveHeader pane={false} /> : null}
    <Screen testID={archived ? 'chats-archive' : 'chats'} remember={`${archived ? 'chats.archive' : 'chats'}.${me}`} onScrollStart={swipe.close}>
      {archived ? (
        pane ? <ArchiveHeader pane /> : null
      ) : (
        <>
          <ScreenHeader
            title={tr('nav.chats')}
            actions={options.length ? <IconButton testID="chat-new" icon={Plus} label={!only ? tr('chat.start.title') : dm ? tr('chat.newChat') : only.title} filled={pane} onPress={plus} /> : undefined}
          />
          {starting ? <NewSheet options={options} onClose={() => setStarting(false)} /> : null}
          <View style={{ maxWidth: 720, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <Segmented value={filter} onChange={setFilter} options={filters.map((key) => ({ key, label: label[key], testID: `chip-${key}` }))} />
            {data.length > 3 ? <IconButton testID="chat-sort" icon={ArrowUpDown} label={tr('chat.sort.title')} onPress={() => setSorting(true)} /> : null}
          </View>
          {sorting ? <SortSheet testID="chat-sort" title={tr('chat.sort.title')} options={CHAT_SORTS} value={prefs.chatSort} label={(k) => tr(`chat.sort.${k}`)} onPick={(k) => set({ chatSort: k })} onClose={() => setSorting(false)} /> : null}
        </>
      )}
      {waiting ? <ListPlaceholders testID="chats-loading" /> : null}
      {!waiting && !some ? (
        <EmptyState
          icon={archived ? Archive : MessageCircle}
          title={archived ? tr('chat.archive.empty') : filter === 'all' ? tr('chat.empty.allTitle') : tr('chat.empty.filtered')}
          action={!archived && dm && (filter === 'all' || filter === 'dm') ? { label: tr('chat.newChat'), onPress: create } : undefined}
        >
          {archived ? tr('chat.archive.emptyHelp') : filter === 'all' ? tr('chat.empty.all') : undefined}
        </EmptyState>
      ) : null}
      {/* Kein testID mit „chat-“ an Rahmen und Abschnitten: die Zeilen werden über `chat-<id>` gefunden */}
      {some ? (
        <SwipeList swipe={swipe}>
        <View testID="chats-list" style={{ maxWidth: 720, gap: 10 }}>
          <ChatSection testID="chats-unread" title={tr('chat.sections.unread')} rows={sections.unread} selected={open.id} line={line} />
          {/* Ohne Ungelesenes ist die Überschrift überflüssig */}
          <ChatSection testID="chats-read" title={sections.unread.length ? tr('chat.sections.read') : null} rows={sections.read} selected={open.id} line={line} />
          {sections.quiet.length ? (
            <View>
              <QuietLink
                testID="chats-quiet"
                icon={Moon}
                label={fmtTerms(tr('chat.quiet.title', { count: sections.quiet.length }), g)}
                help={tr('chat.quiet.help')}
                open={showQuiet}
                onPress={() => setUnfolded(!showQuiet)}
              />
              {showQuiet ? <ChatSection testID="chats-quiet-list" title={null} rows={sections.quiet} selected={open.id} line={line} /> : null}
            </View>
          ) : null}
        </View>
        </SwipeList>
      ) : null}
      {filter === 'rudel' && !waiting && joinable ? (
        <QuietLink testID="chats-discover" icon={Search} label={fmtTerms(tr('chat.start.discover'), g)} help={fmtTerms(tr('chat.start.more', { count: joinable }), g)} onPress={() => leave(discover)} />
      ) : null}
      {archived || waiting ? null : <ChatLinks />}
    </Screen>
    <UndoHint />
    </View>
  );
}

/** Was eine Zeile für ihre Wischaktionen braucht. */
interface LineGesture {
  swipe: RowSwipe;
  /** Unterhaltung aus der Adresse, zweispaltig rechts daneben */
  selected: string | null;
}

function ChatSection({ testID, title, rows, selected, line }: { testID: string; title: string | null; rows: ChatRow[]; selected: string | null; line: LineGesture }) {
  const t = useTheme();
  if (!rows.length) return null;
  return (
    <View testID={testID}>
      {title ? (
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} accessibilityRole="header" style={{ fontSize: FS.sm, fontWeight: '700', color: t.muted, marginTop: 4, marginBottom: 2 }}>
          {title}
        </Text>
      ) : null}
      {rows.map((c) => (
        <ChatLine key={c.id} c={c} on={selected === c.id} line={line} />
      ))}
    </View>
  );
}

function ChatLine({ c, on, line }: { c: ChatRow; on: boolean; line: LineGesture }) {
  const db = usePowerSync();
  const archive = useArchiveChat();
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const me = useMe();
  const dl = dateLocale(locale);
  const unread = c.unread > 0;
  const dated = (c.kind === 'event' || c.kind === 'ride') && !!c.event_start;
  const day = c.event_start ? fmtDay(c.event_start, dl) : null;
  const title = chatTitle(c, tr, terms, locale);
  const people = peopleOf(c.participant_ids);
  const group = c.kind === 'dm' && people > 2;
  // Art der Unterhaltung: im Bild zu sehen, für Screenreader am Bild benannt
  const kind =
    c.kind === 'channel'
      ? fmtTerms(tr('chat.meta.channelOf'), g, terms)
      : c.kind === 'topic'
        ? tr('chat.meta.topicIn', { topic: terms.topic.one, name: c.rudel_name ?? terms.group.one })
        : c.kind === 'event'
          ? fmtTerms(tr('chat.eventChat'), g, terms)
          : c.kind === 'ride'
            ? tr('chat.rideChat')
            : group
              ? c.subject && c.dm_names ? tr('chat.meta.groupWith', { names: c.dm_names }) : tr('chat.meta.people', { count: people })
              : tr('chat.filters.dm');
  const plain = (body: string) => markdownToPlain(body, { chat: true });
  // Zu zweit steht der Name schon im Titel
  const preview = lastMessageLine(c, me, tr, locale, c.kind !== 'dm' || group);
  const mention = c.mentioned > 0 && !c.mention_blocked;
  const size = 44;
  const leading =
    c.kind === 'event' ? (
      <Avatar icon={CalendarDays} size={size} />
    ) : c.kind === 'ride' ? (
      <Avatar icon={Car} size={size} />
    ) : c.kind === 'channel' ? (
      <GroupAvatar id={c.rudel_id} name={c.rudel_name ?? title} color={tone(c.rudel_id, c.rudel_color) ?? t.primary} size={size} />
    ) : c.kind === 'topic' ? (
      // Thema: in der Farbe seiner Gruppe, mit Raute statt der Initiale der Gruppe
      <Avatar icon={Hash} color={tone(c.rudel_id, c.rudel_color) ?? t.primary} size={size} />
    ) : c.kind === 'news' ? (
      <Avatar icon={Newspaper} size={size} />
    ) : group ? (
      <Avatar icon={Users} size={size} />
    ) : (
      // Personen rund (mit Profilbild und ihrer Farbe), Gruppen eckig
      <Avatar id={otherOf(c.participant_ids, me)} color={c.dm_color} name={c.dm_names ?? title} size={size} />
    );
  // Beides gibt es für jede Unterhaltung in dieser Liste, dieselben Commands wie in ihren Details
  const actions: SwipeAction[] = [
    {
      name: 'mute',
      testID: `swipe-mute-${c.id}`,
      label: tr(c.muted ? 'chat.swipe.unmute' : 'chat.swipe.mute'),
      run: () => {
        const before = c.notify_level;
        void setNotifyLevel(db, me, c.id, muteToggle(before));
        showUndo(tr(c.muted ? 'chat.swipe.unmuted' : 'chat.swipe.muted', { title }), () => void setNotifyLevel(db, me, c.id, before));
      },
    },
    {
      name: 'archive',
      testID: `swipe-archive-${c.id}`,
      label: tr(c.archived ? 'chat.menu.unarchive' : 'chat.menu.archive'),
      strong: true,
      run: () => {
        archive(c.id, title, !c.archived);
        // Rechts offen: schließen, wie beim Archivieren in den Details. Zurückgeholt bleibt sie stehen
        if (!c.archived && line.selected === c.id) leave(() => router.replace('/chats'));
      },
    },
  ];
  // Große Schrift: Datum und Uhrzeit neben dem Namen ließen von ihm nur „Sc…“ übrig
  const stack = useTextScale() >= 1.5;
  return (
    <SwipeRow actions={actions}>
    <Pressable
      testID={`chat-${c.id}`}
      onPress={() => {
        if (!line.swipe.close()) leave(() => router.push(`/chats/${c.id}`));
      }}
      {...rowA11yActions(actions)}
      accessibilityRole="button"
      accessibilityState={on ? { selected: true } : undefined}
      {...(on ? ({ 'aria-current': 'true' } as object) : null)}
      style={({ pressed, ...st }) => [
        { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.divider, minHeight: 64 },
        // Gewählt (zweispaltig): Fläche bis an den Rand der Liste
        on && { backgroundColor: t.surface2, marginHorizontal: -16, paddingHorizontal: 16 },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.85 },
      ]}
    >
      <View accessible accessibilityRole="image" accessibilityLabel={kind}>
        {leading}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={stack ? { gap: 2 } : { flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <View style={stack ? { gap: 2 } : { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
            <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} testID="chat-title" numberOfLines={stack ? 2 : 1} style={{ color: t.text, fontSize: FS.lg - 1, fontWeight: unread ? '900' : '700', flexShrink: 1 }}>
              {title}
            </Text>
            {dated ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: t.muted, fontSize: FS.sm, flexShrink: 0 }}>{day}</Text> : null}
          </View>
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: t.muted, fontSize: FS.xs + 1, fontWeight: '400', fontVariant: ['tabular-nums'] }}>{when(c.last_at ?? c.last_message_at, locale)}</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={1} testID="chat-preview" style={{ color: unread ? t.text : t.muted, fontSize: FS.md - 1, flex: 1 }}>
            {mention ? (
              <>
                <Text testID="chat-mention" style={{ fontWeight: '700', color: accentText(t) }}>
                  {tr('chat.preview.mention', { name: c.mention_author ?? tr('calendar.formerMember') })}
                </Text>{' '}
                {plain(c.mention_body ?? '')}
              </>
            ) : (
              preview
            )}
          </Text>
          {c.muted ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: t.muted, fontSize: FS.xs }}>{tr('chat.preview.muted')}</Text> : null}
          {unread ? <Badge testID="chat-unread" count={c.unread} muted={!!c.muted} /> : null}
        </View>
      </View>
    </Pressable>
    </SwipeRow>
  );
}
