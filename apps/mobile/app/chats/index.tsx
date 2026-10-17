/** Chats (F-CHAT-02): Unterhaltungen mit Ungelesenem oben, Filter nach Art, letzte Nachricht, Zähler und @-Markierung. */
import { dateLocale, fmtDay, fmtTime, systemMessageText } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type ChatRow, useChats } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { conversationTitle } from '../../src/ui/chat';
import { FS } from '../../src/ui/fonts';
import { CalendarDays, Car } from '../../src/ui/icons';
import { Avatar, Badge, Chip, EmptyState, Group, HScroll, ListRow, PrimaryAction, Screen, ScreenHeader, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

type Filter = 'all' | 'unread' | 'dm' | 'rudel' | 'event' | 'ride';

const matches = (c: ChatRow, f: Filter) =>
  f === 'all' || (f === 'unread' && c.unread > 0) || (f === 'dm' && c.kind === 'dm') || (f === 'rudel' && (c.kind === 'channel' || c.kind === 'topic')) || (f === 'event' && c.kind === 'event') || (f === 'ride' && c.kind === 'ride');

/** Wie `attachmentPreview`, aber in der aktuellen Sprache. */
function attachmentText(tr: ReturnType<typeof useI18n>['t'], kinds: string | null): string | null {
  const list = (kinds ? kinds.split(',') : []).filter(Boolean);
  if (!list.length) return null;
  if (list.every((k) => k === 'image')) return tr('chat.preview.photo', { count: list.length });
  return tr('chat.preview.file', { count: list.length });
}

/** Zeit der letzten Aktivität: heute als Uhrzeit, sonst als Tag. */
function when(iso: string | null, locale: 'de' | 'en'): string {
  if (!iso) return '';
  const dl = dateLocale(locale);
  return new Date(iso).toDateString() === new Date().toDateString() ? fmtTime(iso, dl) : fmtDay(iso, dl);
}

export default function Chats() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const dm = useModule('direct_messages');
  const me = useMe();
  const { data, isLoading } = useChats();
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(() => data.filter((c) => matches(c, filter)), [data, filter]);
  const dl = dateLocale(locale);
  const filterLabel: Record<Filter, string> = {
    all: tr('chat.filters.all'),
    unread: tr('chat.filters.unread'),
    dm: tr('chat.filters.dm'),
    rudel: g.one,
    event: terms.event.other,
    ride: tr('chat.filters.rides'),
  };

  return (
    <Screen testID="chats">
      <ScreenHeader title={tr('nav.chats')} actions={dm ? <PrimaryAction testID="chat-new" label={tr('chat.newMessage')} onPress={() => router.push('/chats/neu')} /> : undefined} />
      <HScroll>
        {(Object.keys(filterLabel) as Filter[]).map((id) => (
          <Chip key={id} testID={`chip-${id}`} label={filterLabel[id]} selected={filter === id} onPress={() => setFilter(id)} />
        ))}
      </HScroll>
      {!isLoading && rows.length === 0 ? (
        <EmptyState action={dm && (filter === 'all' || filter === 'dm') ? { label: tr('chat.newMessage'), onPress: () => router.push('/chats/neu') } : undefined}>
          {filter === 'unread' ? tr('chat.empty.unread') : filter === 'all' ? tr('chat.empty.all') : tr('chat.empty.filtered')}
        </EmptyState>
      ) : null}
      {rows.length ? (
        <View style={{ maxWidth: 720 }}>
          <Group>
            {rows.map((c) => {
              const title = conversationTitle(c, tr, terms, locale);
              const sub = c.kind === 'topic'
                ? tr('chat.meta.topicIn', { topic: terms.topic.one, name: c.rudel_name ?? terms.group.one })
                : c.kind === 'event' && c.event_start
                  ? tr('chat.meta.eventWhen', { event: terms.event.one, day: fmtDay(c.event_start, dl), time: fmtTime(c.event_start, dl) })
                  : null;
              const lastText = c.last_deleted_at ? tr('chat.preview.deleted') : c.last_body?.trim() ? c.last_body : (attachmentText(tr, c.last_attachment_kinds) ?? c.last_body ?? '');
              const preview = !c.last_at
                ? tr('chat.preview.none')
                : c.last_system_type
                  ? systemMessageText(c.last_system_type, lastText, c.last_author_id === me ? 'Du' : c.last_author, locale)
                  : `${c.last_author_id === me ? tr('chat.preview.you') : (c.last_author ?? '')}: ${lastText}`;
              return (
                <ListRow
                  key={c.id}
                  testID={`chat-${c.id}`}
                  chevron={false}
                  onPress={() => router.push(`/chats/${c.id}`)}
                  leading={<Avatar name={c.kind === 'dm' ? (c.dm_names ?? title) : title} color={c.rudel_color ?? (c.kind === 'event' || c.kind === 'ride' ? t.primary : null)} icon={c.kind === 'event' ? CalendarDays : c.kind === 'ride' ? Car : undefined} size={44} />}
                  title={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Text testID="chat-title" numberOfLines={1} style={{ color: t.text, fontSize: FS.md, fontWeight: c.unread > 0 ? '900' : '700', flex: 1 }}>
                        {title}
                      </Text>
                      <Text style={{ color: c.unread > 0 ? t.primary : t.muted, fontSize: FS.xs, fontWeight: c.unread > 0 ? '700' : '400' }}>{when(c.last_at ?? c.last_message_at, locale)}</Text>
                    </View>
                  }
                  subtitle={
                    <View style={{ gap: 1 }}>
                      {sub ? <Text style={{ color: t.muted, fontSize: FS.xs }}>{sub}</Text> : null}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text numberOfLines={1} testID="chat-preview" style={{ color: t.muted, fontSize: FS.sm, flex: 1 }}>
                          {preview}
                        </Text>
                        {c.muted ? <Text style={{ color: t.muted, fontSize: FS.xs }}>{tr('chat.preview.muted')}</Text> : null}
                        {c.mentioned > 0 ? <Badge testID="chat-mention" label="@" /> : null}
                        {c.unread > 0 ? <Badge testID="chat-unread" count={c.unread} muted={!!c.muted} /> : null}
                      </View>
                    </View>
                  }
                />
              );
            })}
          </Group>
        </View>
      ) : null}
    </Screen>
  );
}
