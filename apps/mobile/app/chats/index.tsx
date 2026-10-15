/** Chats (F-CHAT-02): Unterhaltungen mit Ungelesenem oben, Filter nach Art, letzte Nachricht, Zähler und @-Markierung. */
import { attachmentPreview, fmtDay, fmtTime, systemMessageText } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { type ChatRow, chatSubtitle, chatTitle, useChats } from '../../src/data';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { CalendarDays, Car } from '../../src/ui/icons';
import { Avatar, Badge, Chip, EmptyState, Group, HScroll, ListRow, PrimaryAction, Screen, ScreenHeader, Text } from '../../src/ui/kit';
import { useAllTerms, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useTheme } from '../../src/ui/theme';

type Filter = 'all' | 'unread' | 'dm' | 'rudel' | 'event' | 'ride';
const filters = (rudel: string, events = 'Termine'): [Filter, string][] => [
  ['all', 'Alle'],
  ['unread', 'Ungelesen'],
  ['dm', 'Direkt'],
  ['rudel', rudel],
  ['event', events],
  ['ride', 'Fahrten'],
];

const matches = (c: ChatRow, f: Filter) =>
  f === 'all' || (f === 'unread' && c.unread > 0) || (f === 'dm' && c.kind === 'dm') || (f === 'rudel' && (c.kind === 'channel' || c.kind === 'topic')) || (f === 'event' && c.kind === 'event') || (f === 'ride' && c.kind === 'ride');

/** Zeit der letzten Aktivität: heute als Uhrzeit, sonst als Tag. */
function when(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toDateString() === new Date().toDateString() ? fmtTime(iso) : fmtDay(iso);
}

export default function Chats() {
  const t = useTheme();
  const g = useTerms();
  const terms = useAllTerms();
  const dm = useModule('direct_messages');
  const me = useMe();
  const { data, isLoading } = useChats();
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(() => data.filter((c) => matches(c, filter)), [data, filter]);

  return (
    <Screen testID="chats">
      <ScreenHeader title="Chats" actions={dm ? <PrimaryAction testID="chat-new" label="Neue Nachricht" onPress={() => router.push('/chats/neu')} /> : undefined} />
      <HScroll>
        {filters(g.one, terms.event.other).map(([id, label]) => (
          <Chip key={id} testID={`chip-${id}`} label={label} selected={filter === id} onPress={() => setFilter(id)} />
        ))}
      </HScroll>
      {!isLoading && rows.length === 0 ? (
        <EmptyState action={dm && (filter === 'all' || filter === 'dm') ? { label: 'Neue Nachricht', onPress: () => router.push('/chats/neu') } : undefined}>
          {filter === 'unread' ? 'Nichts Ungelesenes.' : filter === 'all' ? 'Noch keine Unterhaltungen. Schreib jemandem eine Nachricht.' : 'Keine Unterhaltungen in dieser Auswahl.'}
        </EmptyState>
      ) : null}
      {rows.length ? (
        <View style={{ maxWidth: 720 }}>
          <Group>
            {rows.map((c) => {
              const title = chatTitle(c);
              const sub = chatSubtitle(c, g.one);
              const lastText = c.last_deleted_at ? 'Nachricht gelöscht' : c.last_body?.trim() ? c.last_body : (attachmentPreview(c.last_attachment_kinds) ?? c.last_body ?? '');
              const preview = !c.last_at
                ? 'Noch keine Nachrichten'
                : c.last_system_type
                  ? systemMessageText(c.last_system_type, lastText, c.last_author_id === me ? 'Du' : c.last_author)
                  : `${c.last_author_id === me ? 'Du' : (c.last_author ?? '')}: ${lastText}`;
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
                      <Text style={{ color: c.unread > 0 ? t.primary : t.muted, fontSize: FS.xs, fontWeight: c.unread > 0 ? '700' : '400' }}>{when(c.last_at ?? c.last_message_at)}</Text>
                    </View>
                  }
                  subtitle={
                    <View style={{ gap: 1 }}>
                      {sub ? <Text style={{ color: t.muted, fontSize: FS.xs }}>{sub}</Text> : null}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text numberOfLines={1} testID="chat-preview" style={{ color: t.muted, fontSize: FS.sm, flex: 1 }}>
                          {preview}
                        </Text>
                        {c.muted ? <Text style={{ color: t.muted, fontSize: FS.xs }}>stumm</Text> : null}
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
