/**
 * Chats (F-CHAT-02): Unterhaltungen mit Ungelesenem oben, Filter nach Art mit Zählern, letzte Nachricht, Zähler und
 * @-Markierung. Aufbau nach Entwurf „Startblock“ (A-Chats): Quadrat links (Gruppe in ihrer Farbe, Personen neutral,
 * Termin- und Fahrt-Chats als Datumsfeld), Art der Unterhaltung im Akzent, Zeit rechts.
 */
import { attachmentPreview, dateLocale, fmtDay, fmtTerms, fmtTime, markdownToPlain, systemMessageText } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useAllTerms, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type ChatRow, useChats } from '../../src/data';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { conversationTitle, DateSquare } from '../../src/ui/chat';
import { FS } from '../../src/ui/fonts';
import { Hash, Newspaper, Search, Users } from '../../src/ui/icons';
import { Avatar, Badge, COMPACT_TARGET, CompactFace, EmptyState, HScroll, PrimaryAction, Screen, ScreenHeader, Text } from '../../src/ui/kit';
import { SplitEmpty, useInSplit, useSelectedId } from '../../src/ui/split';
import { accentText, focusRing, RADIUS, useTheme } from '../../src/ui/theme';

type Filter = 'all' | 'unread' | 'rudel' | 'dm' | 'event' | 'ride';

const matches = (c: ChatRow, f: Filter) =>
  f === 'all' || (f === 'unread' && c.unread > 0) || (f === 'dm' && c.kind === 'dm') || (f === 'rudel' && (c.kind === 'channel' || c.kind === 'topic')) || (f === 'event' && c.kind === 'event') || (f === 'ride' && c.kind === 'ride');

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
  return new Date(iso).toDateString() === new Date().toDateString() ? fmtTime(iso, dl) : fmtDay(iso, dl);
}

/** Übersicht `/chats`: am Handy die Liste; zweispaltig steht sie schon links (Layout), rechts dann nur ein Hinweis. */
export default function ChatsIndex() {
  const { t: tr } = useI18n();
  if (useInSplit()) return <SplitEmpty>{tr('nav.split.chats')}</SplitEmpty>;
  return <ChatsList />;
}

export function ChatsList() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const dm = useModule('direct_messages');
  const rides = useModule('rides');
  const me = useMe();
  const { data, isLoading } = useChats();
  const selected = useSelectedId('/chats', ['neu', 'umfrage']);
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(() => data.filter((c) => matches(c, filter)), [data, filter]);
  const dl = dateLocale(locale);
  // „Minimalistisch“ (F-DAR-04 AK8): Ungelesenes nur fett und mit dunklem Zähler, Art der Unterhaltung grau, Filter als Reiter
  const calm = useCalm();
  const accent = calm ? t.text : accentText(t);
  const filterLabel: Record<Filter, string> = {
    all: tr('chat.filters.all'),
    unread: tr('chat.filters.unread'),
    rudel: g.other,
    dm: tr('chat.filters.dm'),
    event: terms.event.other,
    ride: tr('chat.filters.rides'),
  };
  // Fahrten nur, wenn es sie gibt: Modul an oder noch Fahrt-Chats auf dem Gerät
  const filters = (Object.keys(filterLabel) as Filter[]).filter((f) => f !== 'ride' || rides || data.some((c) => c.kind === 'ride'));
  // Zähler je Filter: ungelesene Nachrichten, ohne stumme Unterhaltungen (wie das Zeichen am Reiter)
  const counts = useMemo(() => {
    const out = {} as Record<Filter, number>;
    for (const f of Object.keys(filterLabel) as Filter[]) out[f] = data.reduce((n, c) => n + (matches(c, f) && !c.muted ? c.unread : 0), 0);
    return out;
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Screen testID="chats">
      <ScreenHeader title={tr('nav.chats')} actions={dm ? <PrimaryAction compact testID="chat-new" label={tr('chat.newChat')} onPress={() => router.push('/chats/neu')} /> : undefined} />
      <View style={{ gap: 10, maxWidth: 720 }}>
        {/* Eine eigene Chat-Suche gibt es nicht: das Feld führt zur Suche, die auch Nachrichten findet */}
        <Pressable
          testID="chats-search"
          accessibilityRole="search"
          accessibilityLabel={tr('chat.search')}
          onPress={() => router.push('/suche')}
          style={({ pressed, ...st }) => [
            { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, borderRadius: RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider },
            (st as { focused?: boolean }).focused && focusRing(t),
            pressed && { opacity: 0.85 },
          ]}
        >
          <Search size={20} color={t.muted} strokeWidth={2} />
          <Text numberOfLines={1} style={{ color: t.faint, fontSize: FS.md, flex: 1 }}>
            {tr('chat.search')}
          </Text>
        </Pressable>
        <HScroll contentStyle={calm ? { gap: 18, borderBottomWidth: 1, borderColor: t.divider, minWidth: '100%' } : undefined}>
          {filters.map((id) => {
            const on = filter === id;
            const n = counts[id];
            return (
              <Pressable
                key={id}
                testID={`chip-${id}`}
                onPress={() => setFilter(id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                accessibilityLabel={n ? tr('chat.filters.withUnread', { label: filterLabel[id], count: n }) : filterLabel[id]}
                style={({ pressed }) => [COMPACT_TARGET, calm ? { gap: 5, paddingHorizontal: 2, borderBottomWidth: 3, minWidth: 44, justifyContent: 'center' } : { gap: 5, paddingHorizontal: 11 }, calm && { borderBottomColor: on ? t.text : 'transparent' }, pressed && { opacity: 0.85 }]}
              >
                {(st) =>
                  calm ? (
                    <>
                      <Text style={[{ fontSize: FS.sm + 1, fontWeight: on ? '900' : '400', color: on ? t.text : t.muted }, (st as { focused?: boolean }).focused && focusRing(t)]}>{filterLabel[id]}</Text>
                      {n ? <Text style={{ fontSize: FS.sm + 1, fontWeight: on ? '900' : '400', color: on ? t.text : t.muted, fontVariant: ['tabular-nums'] }}>{n > 99 ? '99+' : n}</Text> : null}
                    </>
                  ) : (
                    <>
                      <CompactFace
                        style={[
                          { borderRadius: RADIUS },
                          on ? { backgroundColor: t.text, borderColor: t.text } : { backgroundColor: 'transparent', borderColor: t.border },
                          (st as { focused?: boolean }).focused && focusRing(t),
                        ]}
                      />
                      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: on ? t.bg : t.text }}>{filterLabel[id]}</Text>
                      {n ? <Text style={{ fontSize: FS.sm, fontWeight: '900', color: on ? t.bg : accent, fontVariant: ['tabular-nums'] }}>{n > 99 ? '99+' : n}</Text> : null}
                    </>
                  )
                }
              </Pressable>
            );
          })}
        </HScroll>
      </View>
      {!isLoading && rows.length === 0 ? (
        <EmptyState action={dm && (filter === 'all' || filter === 'dm') ? { label: tr('chat.newChat'), onPress: () => router.push('/chats/neu') } : undefined}>
          {filter === 'unread' ? tr('chat.empty.unread') : filter === 'all' ? tr('chat.empty.all') : tr('chat.empty.filtered')}
        </EmptyState>
      ) : null}
      {rows.length ? (
        // Kein testID mit „chat-“ am Rahmen: die Zeilen werden über `chat-<id>` gefunden
        <View testID="chats-list" style={{ maxWidth: 720, marginTop: -6 }}>
          {rows.map((c) => {
            const unread = c.unread > 0;
            const title = c.kind === 'event' ? (c.event_title ?? terms.event.one) : c.kind === 'ride' ? tr('chat.kind.rideTitle', { event: c.event_title ?? terms.event.one }) : conversationTitle(c, tr, terms, locale);
            const day = c.event_start ? fmtDay(c.event_start, dl) : null;
            const group = c.kind === 'dm' && peopleOf(c.participant_ids) > 2;
            const kind =
              c.kind === 'channel'
                ? fmtTerms(tr('chat.meta.channelOf'), g, terms)
                : c.kind === 'topic'
                  ? tr('chat.meta.topicIn', { topic: terms.topic.one, name: c.rudel_name ?? terms.group.one })
                  : c.kind === 'event'
                    ? day ? tr('chat.meta.withDay', { label: fmtTerms(tr('chat.eventChat'), g, terms), day }) : fmtTerms(tr('chat.eventChat'), g, terms)
                    : c.kind === 'ride'
                      ? day ? tr('chat.meta.withDay', { label: tr('chat.rideChat'), day }) : tr('chat.rideChat')
                      : group
                        ? c.subject && c.dm_names ? tr('chat.meta.groupWith', { names: c.dm_names }) : tr('chat.meta.people', { count: peopleOf(c.participant_ids) })
                        : tr('chat.filters.dm');
            const lastText = c.last_deleted_at ? tr('chat.preview.deleted') : c.last_body?.trim() ? (c.last_system_type ? c.last_body : markdownToPlain(c.last_body, { chat: true })) : (attachmentPreview(c.last_attachment_kinds, locale) ?? c.last_body ?? '');
            const preview = !c.last_at
              ? tr('chat.preview.none')
              : c.last_system_type
                ? systemMessageText(c.last_system_type, lastText, c.last_author_id === me ? 'Du' : c.last_author, locale)
                : c.last_blocked && !c.last_deleted_at
                  ? tr('content.blockedMessage')
                  : `${c.last_author_id === me ? tr('chat.preview.you') : (c.last_author ?? '')}: ${lastText}`;
            const leading =
              (c.kind === 'event' || c.kind === 'ride') && c.event_start ? (
                <DateSquare iso={c.event_start} size={48} />
              ) : c.kind === 'channel' ? (
                <Avatar name={c.rudel_name ?? title} color={c.rudel_color ?? t.primary} size={48} />
              ) : c.kind === 'topic' ? (
                // Thema: in der Farbe seiner Gruppe, mit Raute statt der Initiale der Gruppe
                <Avatar icon={Hash} color={c.rudel_color ?? t.primary} size={48} />
              ) : c.kind === 'news' ? (
                <Avatar icon={Newspaper} size={48} />
              ) : group ? (
                <Avatar icon={Users} size={48} round />
              ) : (
                // Personen rund (mit Profilbild und ihrer Farbe), Gruppen eckig
                <Avatar id={otherOf(c.participant_ids, me)} name={c.dm_names ?? title} size={48} round />
              );
            const on = selected === c.id;
            return (
              <Pressable
                key={c.id}
                testID={`chat-${c.id}`}
                onPress={() => router.push(`/chats/${c.id}`)}
                accessibilityRole="button"
                accessibilityState={on ? { selected: true } : undefined}
                style={({ pressed, ...st }) => [
                  { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.divider, minHeight: 72 },
                  // Gewählt (zweispaltig): Fläche bis an den Rand der Liste
                  on && { backgroundColor: t.surface2, marginHorizontal: -16, paddingHorizontal: 16 },
                  (st as { focused?: boolean }).focused && focusRing(t),
                  pressed && { opacity: 0.85 },
                ]}
              >
                {leading}
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                    <Text testID="chat-title" numberOfLines={1} style={{ color: t.text, fontSize: FS.lg - 1, fontWeight: unread ? '900' : '700', flex: 1 }}>
                      {title}
                    </Text>
                    <Text style={{ color: unread ? accent : t.muted, fontSize: FS.xs + 1, fontWeight: unread ? (calm ? '900' : '700') : '400', fontVariant: ['tabular-nums'] }}>{when(c.last_at ?? c.last_message_at, locale)}</Text>
                  </View>
                  <Text numberOfLines={1} style={{ color: calm ? t.muted : accent, fontSize: FS.xs + 1 }}>
                    {kind}
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text numberOfLines={1} testID="chat-preview" style={{ color: unread ? t.text : t.muted, fontSize: FS.md - 1, flex: 1 }}>
                      {preview}
                    </Text>
                    {c.muted ? <Text style={{ color: t.muted, fontSize: FS.xs }}>{tr('chat.preview.muted')}</Text> : null}
                    {c.mentioned > 0 ? <Badge testID="chat-mention" label="@" /> : null}
                    {unread ? <Badge testID="chat-unread" count={c.unread} muted={!!c.muted} /> : null}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </Screen>
  );
}
