/** Eine Unterhaltung mit Kopf (Titel, stumm, archivieren, bei Gruppen die Beteiligten) und dem Chat darunter. */
import {
  addParticipants,
  archiveForMe,
  blockMember,
  fmtTerms,
  leaveConversation,
  type NotifyLevelChoice,
  setNotifyLevel,
  TTL_DAYS,
  ttlDays,
  ttlLabel,
  unblockMember,
  updateConversation,
  type MessageTtlDays,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useConversation, useMemberNames, useMemberSearch, useMyBlocks } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { Chat, conversationTitle } from '../../src/ui/chat';
import { FAMILY, FS } from '../../src/ui/fonts';
import { MoreHorizontal, Timer } from '../../src/ui/icons';
import { Avatar, Body, Button, Group, IconButton, ListRow, Muted, NavyHeader, Segmented, Row, Text, TextInput } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const ids = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};

const NOTIFY_LEVELS: NotifyLevelChoice[] = ['default', 'all', 'mentions', 'muted'];

export default function Conversation() {
  const { id, occ, ride, news } = useLocalSearchParams<{ id: string; occ?: string; ride?: string; news?: string }>();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const { conversation: c } = useConversation(id);
  const [panel, setPanel] = useState(false);
  const [menu, setMenu] = useState(false);
  const [ttlPanel, setTtlPanel] = useState(false);
  const people = ids(c?.participant_ids ?? null);
  const group = c?.kind === 'dm' && people.length > 2;
  const other = c?.kind === 'dm' && people.length === 2 ? people.find((p) => p !== me) : undefined;
  const blocks = useMyBlocks();
  const iBlocked = !!other && blocks.data.some((b) => b.member_id === other);

  const ttl = ttlDays(c?.message_ttl);
  const eventChat = fmtTerms(tr('chat.eventChat'), g, terms);
  const title = c ? conversationTitle(c, tr, terms, locale) : occ ? eventChat : ride ? tr('chat.rideChat') : news ? tr('chat.comments') : tr('chat.conversation');
  const back = () => (router.canGoBack() ? router.back() : router.replace('/chats'));

  const meta = [
    c?.kind === 'topic' ? tr('chat.meta.topicIn', { topic: terms.topic.one, name: c.rudel_name ?? g.one }) : c?.kind === 'channel' ? terms.channel.one : c?.kind === 'event' ? eventChat : c?.kind === 'ride' ? (c.ride_people ? tr('chat.meta.ridePeople', { count: c.ride_people }) : tr('chat.meta.ride')) : c?.kind === 'dm' ? tr('chat.meta.people', { count: people.length }) : c?.kind === 'news' || news ? tr('chat.meta.newsComments') : '',
    c?.locked ? tr('chat.meta.locked') : '',
    c?.admins_only_post ? tr('chat.meta.adminsOnly') : '',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <View testID="conversation-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader
        onBack={back}
        actions={c ? <IconButton testID="chat-menu" icon={MoreHorizontal} label={tr('chat.menu.more')} onNavy active={menu} onPress={() => setMenu(!menu)} /> : undefined}
      >
        <Text accessibilityRole="header" numberOfLines={2} style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 27, color: t.onNavy }}>
          {title}
        </Text>
        <Text testID="conversation-meta" style={{ fontSize: FS.sm, color: t.mutedOnNavy }}>
          {meta}
        </Text>
        {ttl ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Timer size={15} color={t.mutedOnNavy} strokeWidth={2} />
            <Text testID="ttl-badge" style={{ fontSize: FS.sm, color: t.mutedOnNavy }}>
              {ttlLabel(ttl, locale)}
            </Text>
          </View>
        ) : null}
      </NavyHeader>
      {menu && c ? (
        <View style={{ padding: 12, backgroundColor: t.surface, borderBottomWidth: 1, borderBottomColor: t.border }}>
          <Group>
            <View testID="chat-notify" style={{ padding: 14, gap: 8 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('nav.notifications')}</Text>
              <Segmented
                value={(c.notify_level ?? 'default') as NotifyLevelChoice}
                onChange={(choice) => void setNotifyLevel(db, me, c.id, choice === 'default' ? null : choice)}
                options={NOTIFY_LEVELS.map((choice) => ({ key: choice, label: tr(`chat.notify.${choice}`), testID: `chat-level-${choice}` }))}
              />
            </View>
            <ListRow
              testID="chat-archive"
              title={tr('chat.menu.archive')}
              chevron={false}
              onPress={() => {
                void archiveForMe(db, me, c.id, true);
                back();
              }}
            />
            {c.may_set_ttl ? <ListRow testID="chat-ttl" title={tr('chat.menu.ttl')} subtitle={ttl ? ttlLabel(ttl, locale) : tr('chat.menu.off')} onPress={() => setTtlPanel(!ttlPanel)} chevron={false} /> : null}
            {group ? <ListRow testID="chat-people" title={tr('chat.menu.people')} onPress={() => setPanel(!panel)} chevron={false} /> : null}
            {other ? (
              <ListRow
                testID="chat-block"
                title={iBlocked ? tr('chat.menu.unblock') : tr('chat.menu.block')}
                titleStyle={iBlocked ? undefined : { color: t.danger }}
                chevron={false}
                onPress={() => void (iBlocked ? unblockMember(db, me, other) : blockMember(db, me, other))}
              />
            ) : null}
            {c.kind === 'topic' && (c.my_role === 'admin' || c.club_admin) ? (
              <>
                <ListRow testID="topic-lock" title={tr(c.locked ? 'chat.menu.unlockTopic' : 'chat.menu.lockTopic', { topic: terms.topic.one })} chevron={false} onPress={() => void updateConversation(db, { conversation_id: c.id, locked: !c.locked })} />
                <ListRow
                  testID="topic-admins-only"
                  title={c.admins_only_post ? tr('chat.menu.everyoneWrites') : tr('chat.menu.adminsWrite')}
                  chevron={false}
                  onPress={() => void updateConversation(db, { conversation_id: c.id, admins_only_post: !c.admins_only_post })}
                />
              </>
            ) : null}
          </Group>
        </View>
      ) : null}
      {(ttlPanel && c) || (group && panel && c) ? (
        <View style={{ padding: 12, gap: 12, backgroundColor: t.surface, borderBottomWidth: 1, borderBottomColor: t.border }}>
          {ttlPanel && c ? <TtlPanel conversationId={c.id} current={ttl} /> : null}
          {group && panel && c ? <People conversationId={c.id} people={people} me={me} /> : null}
        </View>
      ) : null}
      <Chat conversationId={id} occurrenceId={occ} rideId={ride} newsPostId={news} />
    </View>
  );
}

/**
 * Selbstlöschende Nachrichten einstellen (F-CHAT-09): online-only, der Server prüft die Berechtigung. Beim Einschalten
 * erst der Hinweis auf die Grenzen (AK7), dann die Bestätigung; Ausschalten gilt sofort.
 */
function TtlPanel({ conversationId, current }: { conversationId: string; current: number | null }) {
  const { auth } = useSession();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const [choice, setChoice] = useState<MessageTtlDays | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async (days: MessageTtlDays | null) => {
    setBusy(true);
    setError(null);
    try {
      await runOnline(auth, 'conversation.set_message_ttl', { conversation_id: conversationId, ttl_days: days });
      setChoice(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View testID="ttl-panel" style={{ gap: 8 }}>
      <Muted>{tr('chat.ttl.hint')}</Muted>
      <Row style={{ flexWrap: 'wrap' }}>
        <Button testID="ttl-off" kind="toggle" label={tr('chat.menu.off')} active={current === null} disabled={busy} onPress={() => void apply(null)} />
        {TTL_DAYS.map((d) => (
          <Button key={d} testID={`ttl-${d}`} kind="toggle" label={ttlLabel(d, locale)} active={choice === d || (choice === null && current === d)} disabled={busy} onPress={() => (d === current ? setChoice(null) : setChoice(d))} />
        ))}
      </Row>
      {choice ? (
        <View testID="ttl-hint" style={{ gap: 8, borderWidth: 1, borderRadius: 10, padding: 10, borderColor: t.border }}>
          <Body>{tr('chat.ttl.warning')}</Body>
          <Button testID="ttl-confirm" label={tr('chat.ttl.confirm', { label: ttlLabel(choice, locale) })} disabled={busy} onPress={() => void apply(choice)} />
        </View>
      ) : null}
      {error ? <Muted testID="ttl-error" style={{ color: t.danger }}>{error}</Muted> : null}
    </View>
  );
}

/** Unterhaltung mit mehreren: Beteiligte, Personen hinzufügen, verlassen (F-CHAT-06 AK2). */
function People({ conversationId, people, me }: { conversationId: string; people: string[]; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const names = useMemberNames(people);
  const [search, setSearch] = useState('');
  const found = useMemberSearch(search.trim());
  const [armed, setArmed] = useState(false);
  return (
    <View testID="chat-people-panel" style={{ gap: 8 }}>
      {names.data.map((n) => (
        <Row key={n.id}>
          <Avatar name={n.display_name} color={n.avatar_color} size={24} />
          <Body>{n.display_name}{n.id === me ? tr('chat.peoplePanel.you') : ''}</Body>
        </Row>
      ))}
      {people.length < 10 ? (
        <>
          <TextInput
            testID="people-search"
            value={search}
            onChangeText={setSearch}
            placeholder={tr('chat.peoplePanel.addPlaceholder')}
            placeholderTextColor={t.muted}
            style={{ borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, color: t.text, borderColor: t.border, backgroundColor: t.surface }}
          />
          {search.trim().length >= 2
            ? found.data
                .filter((m) => !people.includes(m.id) && !m.blocked)
                .map((m) => (
                  <Row key={m.id}>
                    <Body style={{ flex: 1 }}>{m.display_name}</Body>
                    <Button
                      testID={`people-add-${m.id}`}
                      label={tr('chat.peoplePanel.add')}
                      onPress={() => {
                        void addParticipants(db, conversationId, [m.id]);
                        setSearch('');
                      }}
                    />
                  </Row>
                ))
            : null}
        </>
      ) : null}
      <Button
        testID="chat-leave"
        kind="secondary"
        color="#c53030"
        label={armed ? tr('chat.peoplePanel.confirmLeave') : tr('chat.peoplePanel.leave')}
        onPress={() => {
          if (!armed) return setArmed(true);
          void leaveConversation(db, conversationId);
          router.replace('/chats');
        }}
      />
    </View>
  );
}
