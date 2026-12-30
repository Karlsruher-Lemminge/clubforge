/**
 * Details zur Unterhaltung als Blatt von unten: jede Einstellung eine Zeile mit Symbol und aktuellem Stand, die im selben
 * Blatt ihre Ansicht öffnet (links zurück). Was trennt oder verlässt, steht für sich am Ende in Rot.
 */
import {
  addParticipants,
  canArchiveChat,
  dmHistoryForNew,
  fmtTerms,
  leaveConversation,
  type MessageTtlDays,
  type NotifyLevelChoice,
  setNotifyLevel,
  TTL_DAYS,
  ttlDays,
  ttlLabel,
  unblockMember,
  updateConversation,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useArchiveChat } from '../archive-chat';
import { useAllTerms, useClubConfig } from '../club-config';
import { type ConversationRow, useMemberNames, useMemberSearch, useMyBlocks, useProfile } from '../data';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { useMe, useSession } from '../session';
import { leaveFromSheet } from './back';
import { BlockDialog } from './block';
import { FS } from './fonts';
import { Archive, Ban, Bell, ChevronLeft, ChevronRight, LogOut, Pencil, Plus, Timer, User, Users } from './icons';
import { Avatar, Body, Button, Group, IconButton, ListRow, Muted, Row, SwitchRow, Text, TextField, TextInput } from './kit';
import { RadioRow } from './radio-row';
import { Sheet } from './sheet';
import { focusRing, RADIUS, useTheme } from './theme';

const NOTIFY_LEVELS: NotifyLevelChoice[] = ['default', 'all', 'mentions', 'muted'];
/** Höchstzahl Beteiligter einer Unterhaltung mit mehreren (F-CHAT-06) */
const MAX_PEOPLE = 10;

/** `ttl`: Frist wählen; eine Zahl: diese Frist bestätigen */
export type DetailsView = 'main' | 'name' | 'notify' | 'ttl' | 'people' | MessageTtlDays;

export function ChatDetails({
  c,
  title,
  people,
  group,
  other,
  view,
  setView,
  onClose,
  onLeave,
  children,
}: {
  c: ConversationRow;
  title: string;
  people: string[];
  group: boolean;
  /** Die andere Person einer Direktnachricht zu zweit */
  other?: string;
  view: DetailsView;
  setView: (v: DetailsView) => void;
  onClose: () => void;
  onLeave: () => void;
  /** Weitere Zeilen am Ende (Gruppe: eigene Mitgliedschaft) */
  children?: ReactNode;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const archive = useArchiveChat();
  const blocks = useMyBlocks();
  const iBlocked = !!other && blocks.data.some((b) => b.member_id === other);
  const [armed, setArmed] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const otherName = useProfile(other ?? '').row?.display_name ?? null;
  const ttl = ttlDays(c.message_ttl);
  const level = (c.notify_level ?? 'default') as NotifyLevelChoice;
  const member = people.includes(me);
  const moderator = c.kind === 'topic' && (c.my_role === 'admin' || !!c.club_admin);
  // Wie auf dem Server (conversation.update): Admins und wer das Thema angelegt hat
  const mayRename = c.kind === 'topic' && !c.rudel_archived_at && (moderator || c.created_by === me);
  const go = (to: string) => {
    onClose();
    leaveFromSheet(() => router.push(to as never));
  };
  const heading =
    view === 'main'
      ? title
      : view === 'name'
        ? c.kind === 'topic'
          ? fmtTerms(tr('chat.details.topicName'), terms.group, terms)
          : tr('chat.details.name')
        : view === 'notify'
          ? tr('nav.notifications')
          : view === 'people'
            ? tr('chat.peoplePanel.title', { count: people.length, max: MAX_PEOPLE })
            : tr('chat.menu.ttl');

  return (
    <Sheet
      testID="chat-details"
      title={heading}
      onClose={onClose}
      background={t.bg}
      leading={view === 'main' ? undefined : <IconButton testID="chat-details-back" icon={ChevronLeft} label={tr('common.back')} onPress={() => setView(typeof view === 'number' ? 'ttl' : 'main')} />}
    >
      {blocking && other ? (
        <BlockDialog
          request={{ memberId: other, name: otherName, target: { type: 'member_profile', id: other, label: tr('directory.reportLabel', { name: otherName ?? tr('moderation.unknown') }) } }}
          onClose={() => setBlocking(false)}
        />
      ) : null}

      {view === 'main' ? (
        <>
          <Group>
            {other ? <ListRow testID="chat-profile" icon={User} title={tr('chat.details.profile')} onPress={() => go(`/members/${other}`)} /> : null}
            {mayRename ? <ListRow testID="chat-rename" icon={Pencil} title={fmtTerms(tr('chat.details.topicName'), terms.group, terms)} subtitle={c.subject ?? undefined} onPress={() => setView('name')} /> : null}
            {group && member ? <ListRow testID="chat-rename" icon={Pencil} title={tr('chat.details.name')} subtitle={c.subject || tr('chat.details.noName')} onPress={() => setView('name')} /> : null}
            {group ? <ListRow testID="chat-people" icon={Users} title={tr('chat.details.people')} subtitle={tr('chat.details.peopleCount', { count: people.length, max: MAX_PEOPLE })} onPress={() => setView('people')} /> : null}
            <ListRow testID="chat-notify" icon={Bell} title={tr('nav.notifications')} subtitle={tr(level === 'default' ? 'chat.notifyHelp.default' : `chat.notify.${level}`)} onPress={() => setView('notify')} />
            {c.may_set_ttl ? <ListRow testID="chat-ttl" icon={Timer} title={tr('chat.menu.ttl')} subtitle={ttl ? ttlLabel(ttl, locale) : tr('chat.menu.off')} onPress={() => setView('ttl')} /> : null}
            {canArchiveChat(c) ? (
              <ListRow
                testID={c.archived ? 'chat-unarchive' : 'chat-archive'}
                icon={Archive}
                title={tr(c.archived ? 'chat.menu.unarchive' : 'chat.menu.archive')}
                subtitle={tr(c.archived ? 'chat.menu.unarchiveHelp' : 'chat.menu.archiveHelp')}
                chevron={false}
                onPress={() => {
                  archive(c.id, title, !c.archived);
                  if (c.archived) return; // zurückgeholt bleibt sie offen
                  onClose();
                  leaveFromSheet(onLeave);
                }}
              />
            ) : null}
          </Group>
          {moderator ? (
            <Group>
              <SwitchRow testID="topic-lock" label={tr('chat.menu.lockTopic', { topic: terms.topic.one })} help={tr('chat.menu.lockHelp')} value={!!c.locked} onChange={(locked) => void updateConversation(db, { conversation_id: c.id, locked })} />
              <SwitchRow testID="topic-admins-only" label={tr('chat.menu.adminsWrite')} value={!!c.admins_only_post} onChange={(v) => void updateConversation(db, { conversation_id: c.id, admins_only_post: v })} />
            </Group>
          ) : null}
          {other ? (
            <Group>
              <ListRow
                testID="chat-block"
                leading={<Ban size={20} color={iBlocked ? t.text : t.danger} strokeWidth={2} />}
                title={iBlocked ? tr('chat.menu.unblock') : tr('chat.menu.blockName', { name: otherName ?? tr('moderation.thePerson') })}
                titleStyle={iBlocked ? undefined : { color: t.danger }}
                chevron={false}
                onPress={() => (iBlocked ? void unblockMember(db, me, other) : setBlocking(true))}
              />
            </Group>
          ) : null}
          {group && member ? (
            <Group>
              {/* Verlassen fragt einmal nach (F-CHAT-06 AK2) */}
              <ListRow
                testID="chat-leave"
                leading={<LogOut size={20} color={t.danger} strokeWidth={2} />}
                title={armed ? tr('chat.peoplePanel.confirmLeave') : tr('chat.peoplePanel.leave')}
                titleStyle={{ color: t.danger }}
                subtitle={armed ? tr('chat.peoplePanel.leaveHint') : undefined}
                chevron={false}
                selected={armed}
                onPress={() => {
                  if (!armed) return setArmed(true);
                  void leaveConversation(db, c.id);
                  onClose();
                  leaveFromSheet(() => router.replace('/chats'));
                }}
              />
              {armed ? <ListRow testID="chat-leave-keep" title={tr('common.cancel')} chevron={false} onPress={() => setArmed(false)} /> : null}
            </Group>
          ) : null}
          {children}
        </>
      ) : view === 'name' ? (
        <ChatName conversationId={c.id} subject={c.subject} topic={c.kind === 'topic'} onDone={() => setView('main')} />
      ) : view === 'notify' ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={tr('nav.notifications')}>
          <Group>
            {NOTIFY_LEVELS.map((choice) => (
              <RadioRow
                key={choice}
                testID={`chat-level-${choice}`}
                label={tr(`chat.notify.${choice}`)}
                help={tr(`chat.notifyHelp.${choice}`)}
                on={level === choice}
                onPress={() => void setNotifyLevel(db, me, c.id, choice === 'default' ? null : choice)}
              />
            ))}
          </Group>
        </View>
      ) : view === 'people' ? (
        <People conversationId={c.id} people={people} me={me} canAdd={member} onOpen={(id) => go(`/members/${id}`)} />
      ) : (
        <Ttl conversationId={c.id} current={ttl} asked={typeof view === 'number' ? view : null} setView={setView} />
      )}
    </Sheet>
  );
}

/** Name einer Unterhaltung mit mehreren (jede beteiligte Person darf ihn ändern) oder Betreff eines Themas (`conversation.update`). */
function ChatName({ conversationId, subject, topic, onDone }: { conversationId: string; subject: string | null; topic: boolean; onDone: () => void }) {
  const db = usePowerSync();
  const { t: tr } = useI18n();
  const [name, setName] = useState(subject ?? '');
  const changed = name.trim().length > 0 && name.trim() !== (subject ?? '');
  return (
    <>
      <TextField testID="chat-name" label={tr(topic ? 'chat.details.topicField' : 'chat.details.nameField')} value={name} onChangeText={setName} maxLength={120} placeholder={tr(topic ? 'chat.new.topicSubjectPlaceholder' : 'chat.new.titlePlaceholder')} />
      <Button
        testID="chat-name-save"
        label={tr(topic ? 'chat.details.saveTopic' : 'chat.details.saveName')}
        disabled={!changed}
        onPress={() => {
          void updateConversation(db, { conversation_id: conversationId, subject: name.trim() });
          onDone();
        }}
      />
    </>
  );
}

/**
 * Selbstlöschende Nachrichten einstellen (F-CHAT-09): online-only, der Server prüft die Berechtigung. Beim Einschalten
 * erst der Hinweis auf die Grenzen (AK7), dann die Bestätigung; Ausschalten gilt sofort.
 */
function Ttl({ conversationId, current, asked, setView }: { conversationId: string; current: number | null; asked: MessageTtlDays | null; setView: (v: DetailsView) => void }) {
  const { auth } = useSession();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async (days: MessageTtlDays | null) => {
    setBusy(true);
    setError(null);
    try {
      await runOnline(auth, 'conversation.set_message_ttl', { conversation_id: conversationId, ttl_days: days });
      setView('ttl');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const problem = error ? <Muted testID="ttl-error" style={{ color: t.danger }}>{error}</Muted> : null;
  if (asked)
    return (
      <View testID="ttl-hint" style={{ gap: 14 }}>
        <Body>{tr('chat.ttl.warning')}</Body>
        {problem}
        <Button testID="ttl-confirm" label={tr('chat.ttl.confirm', { label: ttlLabel(asked, locale) })} disabled={busy} onPress={() => void apply(asked)} />
      </View>
    );
  return (
    <View testID="ttl-panel" style={{ gap: 14 }}>
      <Muted>{tr('chat.ttl.hint')}</Muted>
      {problem}
      <View accessibilityRole="radiogroup" accessibilityLabel={tr('chat.menu.ttl')}>
        <Group>
          <RadioRow testID="ttl-off" label={tr('chat.menu.off')} on={current === null} disabled={busy} onPress={() => (current === null ? undefined : void apply(null))} />
          {TTL_DAYS.map((d) => (
            <RadioRow key={d} testID={`ttl-${d}`} label={ttlLabel(d, locale)} on={current === d} disabled={busy} onPress={() => (current === d ? undefined : setView(d))} />
          ))}
        </Group>
      </View>
    </View>
  );
}

/** Beteiligte einer Unterhaltung mit mehreren, mit Weg zum Profil, Personen hinzufügen (F-CHAT-06 AK2). */
function People({ conversationId, people, me, canAdd, onOpen }: { conversationId: string; people: string[]; me: string; canAdd: boolean; onOpen: (id: string) => void }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const names = useMemberNames(people);
  const [search, setSearch] = useState('');
  const found = useMemberSearch(search.trim());
  const sharesHistory = dmHistoryForNew(useClubConfig());
  return (
    <View testID="chat-people-panel" style={{ gap: 14 }}>
      <Group>
      {names.data.map((n) => {
        const self = n.id === me;
        const body = (
          <>
            <Avatar name={n.display_name} color={n.avatar_color} id={n.id} size={36} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
                {n.display_name}
              </Text>
              {self ? <Text style={{ fontSize: FS.xs + 1, color: t.muted }}>{tr('chat.peoplePanel.youLabel')}</Text> : null}
            </View>
          </>
        );
        const row = { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 14 } as const;
        return self ? (
          <View key={n.id} style={row}>
            {body}
          </View>
        ) : (
          <Pressable
            key={n.id}
            testID={`people-${n.id}`}
            onPress={() => onOpen(n.id)}
            accessibilityRole="button"
            accessibilityLabel={tr('chat.peoplePanel.profileOf', { name: n.display_name })}
            style={({ pressed, ...st }) => [row, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.8 }]}
          >
            {body}
            <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
          </Pressable>
        );
      })}
      </Group>
      {canAdd && people.length < MAX_PEOPLE ? (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
            <Plus size={18} color={t.muted} strokeWidth={2.2} />
            <TextInput
              testID="people-search"
              value={search}
              onChangeText={setSearch}
              accessibilityLabel={tr('chat.peoplePanel.addPlaceholder')}
              placeholder={tr('chat.peoplePanel.addPlaceholder')}
              placeholderTextColor={t.faint}
              style={{ flex: 1, minWidth: 0, minHeight: 44, color: t.text, fontSize: FS.md }}
            />
          </View>
          <Muted testID="people-history">{tr(sharesHistory ? 'chat.peoplePanel.historyShared' : 'chat.peoplePanel.historyHidden')}</Muted>
          {search.trim().length >= 2
            ? found.data
                .filter((m) => !people.includes(m.id) && !m.blocked)
                .map((m) => (
                  <Row key={m.id}>
                    <Avatar name={m.display_name} color={m.avatar_color} id={m.id} size={32} />
                    <Body style={{ flex: 1 }}>{m.display_name}</Body>
                    <Button
                      testID={`people-add-${m.id}`}
                      kind="secondary"
                      label={tr('chat.peoplePanel.add')}
                      onPress={() => {
                        void addParticipants(db, conversationId, [m.id]);
                        setSearch('');
                      }}
                    />
                  </Row>
                ))
            : null}
        </View>
      ) : null}
    </View>
  );
}

