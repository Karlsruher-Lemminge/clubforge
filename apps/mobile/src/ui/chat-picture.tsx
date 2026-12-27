/** Bild und Titel einer Unterhaltung in Listen (Chats, Teilen): Personen rund, Gruppen eckig, Termin und Fahrt als Symbol. */
import { cap, fmtTerms } from '@clubforge/core';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import type { ChatRow } from '../data';
import { useGroupTone } from '../group-tones';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { conversationTitle } from './chat';
import { GroupAvatar } from './group-icon';
import { CalendarDays, Car, Hash, Newspaper, Users } from './icons';
import { Avatar } from './kit';
import { useTheme } from './theme';

const idsOf = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};

/** Titel einer Zeile, nach dem auch „Name, A bis Z“ ordnet. */
export const chatTitle = (c: ChatRow, tr: ReturnType<typeof useI18n>['t'], terms: ReturnType<typeof useAllTerms>, locale: 'de' | 'en'): string =>
  c.kind === 'event' ? (c.event_title ?? cap(terms.event.one)) : c.kind === 'ride' ? tr('chat.kind.rideTitle', { event: c.event_title ?? terms.event.one }) : conversationTitle(c, tr, terms, locale);

/** Direktnachricht mit mehr als zwei Personen */
export const isGroupDm = (c: ChatRow): boolean => c.kind === 'dm' && idsOf(c.participant_ids).length > 2;

export function ChatPicture({ c, title, size = 44 }: { c: ChatRow; title: string; size?: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const tone = useGroupTone();
  const me = useMe();
  const people = idsOf(c.participant_ids);
  const group = isGroupDm(c);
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
              ? c.subject && c.dm_names ? tr('chat.meta.groupWith', { names: c.dm_names }) : tr('chat.meta.people', { count: people.length })
              : tr('chat.filters.dm');
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={kind}>
      {c.kind === 'event' ? (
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
        <Avatar id={people.find((id) => id !== me) ?? null} color={c.dm_color} name={c.dm_names ?? title} size={size} />
      )}
    </View>
  );
}
