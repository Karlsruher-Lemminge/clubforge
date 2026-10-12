/** Chats (F-CHAT-02): Unterhaltungen mit Ungelesenem oben, Filter nach Art, letzte Nachricht, Zähler und @-Markierung. */
import { fmtDay, fmtTime, systemMessageText } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';

import { type ChatRow, chatSubtitle, chatTitle, useChats } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Button, Card, Empty, Muted, Pill, Row, Screen, Title } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

type Filter = 'all' | 'unread' | 'dm' | 'rudel' | 'event';
const FILTERS: [Filter, string][] = [
  ['all', 'Alle'],
  ['unread', 'Ungelesen'],
  ['dm', 'Direkt'],
  ['rudel', 'Rudel'],
  ['event', 'Termine'],
];

const matches = (c: ChatRow, f: Filter) =>
  f === 'all' || (f === 'unread' && c.unread > 0) || (f === 'dm' && c.kind === 'dm') || (f === 'rudel' && (c.kind === 'channel' || c.kind === 'topic')) || (f === 'event' && c.kind === 'event');

/** Zeit der letzten Aktivität: heute als Uhrzeit, sonst als Tag. */
function when(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toDateString() === new Date().toDateString() ? fmtTime(iso) : fmtDay(iso);
}

export default function Chats() {
  const t = useTheme();
  const me = useMe();
  const { data, isLoading } = useChats();
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(() => data.filter((c) => matches(c, filter)), [data, filter]);

  return (
    <Screen testID="chats">
      <Row style={{ justifyContent: 'space-between' }}>
        <Title>Chats</Title>
        <Button testID="chat-new" label="+ Neue Nachricht" onPress={() => router.push('/chats/neu')} />
      </Row>
      <Row style={{ flexWrap: 'wrap' }}>
        {FILTERS.map(([id, label]) => (
          <Button key={id} testID={`chip-${id}`} kind="toggle" label={label} active={filter === id} onPress={() => setFilter(id)} />
        ))}
      </Row>
      {!isLoading && rows.length === 0 ? <Empty>{filter === 'unread' ? 'Nichts Ungelesenes.' : 'Keine Unterhaltungen.'}</Empty> : null}
      {rows.map((c) => {
        const title = chatTitle(c);
        const sub = chatSubtitle(c);
        const lastText = c.last_deleted_at ? 'Nachricht gelöscht' : (c.last_body ?? '');
        const preview = !c.last_at
          ? 'Noch keine Nachrichten'
          : c.last_system_type
            ? systemMessageText(c.last_system_type, lastText, c.last_author_id === me ? 'Du' : c.last_author)
            : `${c.last_author_id === me ? 'Du' : (c.last_author ?? '')}: ${lastText}`;
        return (
          <Card key={c.id} testID={`chat-${c.id}`} onPress={() => router.push(`/chats/${c.id}`)}>
            <Row>
              <Avatar name={c.kind === 'dm' ? (c.dm_names ?? title) : title} color={c.rudel_color ?? (c.kind === 'event' ? t.accent : null)} size={40} />
              <View style={{ flex: 1, gap: 2 }}>
                <Row style={{ justifyContent: 'space-between' }}>
                  <Text testID="chat-title" numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: c.unread > 0 ? '800' : '600', flex: 1 }}>
                    {title}
                  </Text>
                  <Muted style={{ fontSize: 12 }}>{when(c.last_at ?? c.last_message_at)}</Muted>
                </Row>
                {sub ? <Muted style={{ fontSize: 12 }}>{sub}</Muted> : null}
                <Muted numberOfLines={1} style={{ fontSize: 13 }} testID="chat-preview">
                  {preview}
                </Muted>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 4 }}>
                {c.mentioned > 0 ? <Pill testID="chat-mention" label="@" color={t.danger} /> : null}
                {c.unread > 0 ? <Pill testID="chat-unread" label={String(c.unread)} color={c.muted ? t.muted : t.primary} /> : null}
                {c.muted ? <Muted style={{ fontSize: 11 }}>stumm</Muted> : null}
              </View>
            </Row>
          </Card>
        );
      })}
    </Screen>
  );
}
