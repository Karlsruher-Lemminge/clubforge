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
import { CalendarDays, Car, Hash, Lock, Newspaper, User, Users } from './icons';
import { Avatar } from './kit';
import { Marked } from './list-marks';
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
  const secret = c.kind === 'channel' && c.rudel_visibility === 'private';
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={secret ? `${kind}, ${tr('rudel.visibility.private')}` : kind}>
      {c.kind === 'event' ? (
        <Avatar icon={CalendarDays} size={size} />
      ) : c.kind === 'ride' ? (
        <Avatar icon={Car} size={size} />
      ) : c.kind === 'channel' || c.kind === 'topic' ? (
        // Ein Thema trägt das Bild seiner Gruppe und die Raute: So sieht man, wohin es gehört
        <Marked icon={c.kind === 'topic' ? Hash : secret ? Lock : null}>
          <GroupAvatar id={c.rudel_id} name={c.rudel_name ?? title} color={tone(c.rudel_id, c.rudel_color) ?? t.primary} size={size} />
        </Marked>
      ) : c.kind === 'news' ? (
        <Avatar icon={Newspaper} size={size} />
      ) : group ? (
        <Faces people={others(c.dm_people)} size={size} />
      ) : (
        <Marked icon={User}>
          <Avatar vivid id={people.find((id) => id !== me) ?? null} color={c.dm_color} name={c.dm_names ?? title} size={size} />
        </Marked>
      )}
    </View>
  );
}

interface Face {
  id: string;
  name: string | null;
  color: string | null;
}

const others = (raw: string | null): Face[] => (raw ? (JSON.parse(raw) as Face[]) : []);

/** Zwei der anderen, versetzt; kennt das Gerät weniger, das Symbol. */
function Faces({ people, size }: { people: Face[]; size: number }) {
  const t = useTheme();
  const [a, b] = people;
  if (!a || !b) return <Avatar icon={Users} square={false} size={size} />;
  const small = Math.round(size * 0.66);
  return (
    <View testID="chat-faces" style={{ width: size, height: size }}>
      <Avatar vivid id={a.id} name={a.name} color={a.color} size={small} />
      <View style={{ position: 'absolute', right: -2, bottom: -2, borderRadius: small, borderWidth: 2, borderColor: t.bg }}>
        <Avatar vivid id={b.id} name={b.name} color={b.color} size={small} />
      </View>
    </View>
  );
}
