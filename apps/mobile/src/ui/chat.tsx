/**
 * Unterhaltung (F-CHAT-03…06): Nachrichten mit Antworten, Reaktionen, @Erwähnungen, Bearbeiten und Löschen, Lesestand,
 * Entwurf und Nachladen älterer Nachrichten. Gilt für Kanäle, Themen, Event-Chats und Direktnachrichten.
 * Senden ist optimistisch und offline möglich; verbindlich entscheidet der Server (Rechte nur als Hinweis).
 */
import {
  activeMute,
  type AllTerms,
  ATTACH_LIMITS,
  blockMember,
  dateLocale,
  deleteMessage,
  editMessage,
  fmtDay,
  fmtDayLong,
  fmtTerms,
  localDate,
  fmtTime,
  markRead,
  saveDraft,
  sendMessage,
  setReaction,
  systemMessageText,
  unblockMember,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms, useModule } from '../club-config';
import { useTerms } from '../clubs/branding';
import { type AttachmentRow, useConversationAttachments, useUploads } from '../attachments';
import { type MessageRow, useCanCreatePoll, useConversation, useMentionCandidates, useMessages, useMyBlocks, useMySanctions, useReportedTargets, useRules } from '../data';
import { useI18n } from '../i18n';
import { useSession, useMe } from '../session';
import { FS } from './fonts';
import { CornerUpLeft, ListChecks, SendHorizontal, X } from './icons';
import { Avatar, Button, EmptyState, Loading, Muted, Row, Text, TextInput } from './kit';
import { AttachIconButton, AttachmentBlock, StagedList } from './attachments';
import { PollCard } from './poll';
import { ReportDialog, type ReportTarget } from './report';
import { focusRing, type Theme, useTheme } from './theme';

const QUICK = ['👍', '❤️', '😂', '🎉'];
const READ_DELAY_MS = 1500;
const MENTION_AT_END = /(?:^|\s)@([^\s@]*)$/;
/** Hervorhebung: das Wort nach dem @ (Anzeigenamen mit Leerzeichen werden bis zum ersten Wort hervorgehoben). */
const MENTION_TOKEN = /@\p{L}[\p{L}\-]*/gu;

type Msg = MessageRow;

/** Antwort des REST-Verlaufs (server/clubforge/chats.py) in die Form der lokalen Abfrage bringen. */
interface HistoryMessage {
  id: string;
  author_id: string;
  body: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  reply_to_id: string | null;
  expires_at: string | null;
  system_type: string | null;
  mention_ids: string[];
  moderation_state: string;
  display_name: string | null;
  avatar_color: string | null;
  reactions: { emoji: string; member_id: string }[];
}

const parseIds = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};

type Tr = ReturnType<typeof useI18n>['t'];

/** Titel nach F-CHAT-02 AK2, in der aktuellen Sprache. Datumsformat folgt der Oberfläche. */
export function conversationTitle(
  c: { kind: string; subject: string | null; rudel_name: string | null; event_title: string | null; event_start: string | null; dm_names: string | null; news_title?: string | null },
  tr: Tr,
  terms: AllTerms,
  locale: 'de' | 'en',
): string {
  const event = c.event_title ?? terms.event.one;
  const day = c.event_start ? fmtDay(c.event_start, dateLocale(locale)) : '';
  switch (c.kind) {
    case 'news':
      return c.news_title ?? tr('chat.kind.news');
    case 'channel':
      return c.rudel_name ?? terms.channel.one;
    case 'topic':
      return c.subject ?? terms.topic.one;
    case 'event':
      return day ? `${event} · ${day}` : event;
    case 'ride':
      return day ? tr('chat.kind.rideTitleDated', { event, day }) : tr('chat.kind.rideTitle', { event });
    default:
      return c.subject || c.dm_names || tr('chat.kind.dm');
  }
}

/** `conversationId` fehlt kurz nach dem Beitritt, bis der Kanal über den Sync ankommt. */
export function Chat({ conversationId, occurrenceId, rideId, newsPostId }: { conversationId: string | null; occurrenceId?: string; rideId?: string; newsPostId?: string }) {
  const C = useAllTerms().channel;
  const { t: tr } = useI18n();
  return conversationId ? <ChatView conversationId={conversationId} occurrenceId={occurrenceId} rideId={rideId} newsPostId={newsPostId} /> : <Loading label={tr('chat.loadingChannel', { channel: C.one })} />;
}

function ChatView({ conversationId, occurrenceId, rideId, newsPostId }: { conversationId: string; occurrenceId?: string; rideId?: string; newsPostId?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const { auth } = useSession();
  const [limit, setLimit] = useState(60);
  const { messages: local, isLoading: messagesLoading } = useMessages(conversationId, limit);
  const { conversation: conv } = useConversation(conversationId);
  const blocks = useMyBlocks();
  const [draft, setDraft] = useState('');
  const [loadedDraft, setLoadedDraft] = useState(false);
  const [picker, setPicker] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [reply, setReply] = useState<Msg | null>(null);
  const [editing, setEditing] = useState<Msg | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [older, setOlder] = useState<Msg[]>([]);
  const [noMoreOlder, setNoMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const uploads = useUploads();
  const attachments = useConversationAttachments(conversationId);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const reported = useReportedTargets('message');
  const { needsAcceptance } = useRules();
  const sanctions = useMySanctions();
  const atBottom = useRef(true);
  // Lesestand beim Öffnen: davor liegende Nachrichten sind „gelesen“, danach beginnt die Markierung „Neu“
  const readSnapshot = useRef<string | null>(null);
  if (readSnapshot.current === null && conv) readSnapshot.current = conv.last_read_at ?? '';

  const eventChat = conv?.kind === 'event' || (!conv && !!occurrenceId);
  const rideChat = conv?.kind === 'ride' ? (conv.ride_id ?? undefined) : !conv ? rideId : undefined;
  const isAdmin = conv?.my_role === 'admin' || (!!conv?.club_admin && conv?.my_role != null);
  const canMentionAll = !!conv && (conv.kind === 'channel' || conv.kind === 'topic') && (isAdmin || conv.mention_all > 0);
  // Umfrage anlegen (F-CHAT-03 AK9): in Kanal und Thema nur mit POLL_CREATE, sonst wer schreiben darf (Hinweis)
  const pollInRudel = useCanCreatePoll(conv?.rudel_id);
  const polls = useModule('polls');

  // Wechselt die Unterhaltung in derselben Ansicht, beginnt alles von vorn
  const shownConversation = useRef(conversationId);
  useEffect(() => {
    if (shownConversation.current === conversationId) return;
    shownConversation.current = conversationId;
    readSnapshot.current = null;
    markedOnce.current = false;
    atBottom.current = true;
    setLimit(60);
    setOlder([]);
    setNoMoreOlder(false);
    setReply(null);
    setEditing(null);
    setPicked({});
    setOlderFailed(false);
    uploads.clear();
  }, [conversationId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Entwurf laden (einmal je Unterhaltung) und mit kleiner Verzögerung speichern (F-CHAT-03 AK11)
  useEffect(() => {
    setLoadedDraft(false);
    setDraft('');
    let live = true;
    void db.getOptional<{ body: string }>('SELECT body FROM draft WHERE id = ?', [conversationId]).then((r) => {
      if (!live) return;
      // Hat die Person schon getippt, bevor der Entwurf geladen ist, gewinnt das Getippte
      setDraft((cur) => (cur === '' ? (r?.body ?? '') : cur));
      setLoadedDraft(true);
    });
    return () => {
      live = false;
    };
  }, [db, conversationId]);
  useEffect(() => {
    if (!loadedDraft || editing) return;
    const id = setTimeout(() => void saveDraft(db, conversationId, draft), 400);
    return () => clearTimeout(id);
  }, [db, conversationId, loadedDraft, draft, editing]);

  // Beim Verlassen sofort speichern, damit ein Entwurf nicht in der Verzögerung verloren geht
  const draftNow = useRef({ draft, editing: false, ready: false });
  draftNow.current = { draft, editing: !!editing, ready: loadedDraft };
  useEffect(
    () => () => {
      if (draftNow.current.ready && !draftNow.current.editing) void saveDraft(db, conversationId, draftNow.current.draft);
    },
    [db, conversationId],
  );

  // Gelesen, sobald geöffnet und unten. Beim Öffnen sofort; kommen danach Nachrichten dazu (Schlag auf Schlag im Chat),
  // wird gebündelt: sonst schickt jede Nachricht einen Command „gelesen“ hinterher, und der Lesestand kommt als weitere
  // Änderung zurück – das belastete gerade im Moment der nächsten Nachricht (E2E-Messung 04).
  const latest = local[0];
  const markedOnce = useRef(false);
  const pendingRead = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // erst, wenn der Lesestand beim Öffnen festgehalten ist (sonst verschwindet die Markierung „Neu“ sofort)
    if (!conv || !latest || latest.author_id === me || !atBottom.current) return;
    if (!markedOnce.current) {
      markedOnce.current = true;
      void markRead(db, me, conversationId);
      return;
    }
    if (pendingRead.current) clearTimeout(pendingRead.current);
    pendingRead.current = setTimeout(() => {
      pendingRead.current = null;
      void markRead(db, me, conversationId);
    }, READ_DELAY_MS);
  }, [db, me, conversationId, conv?.id, latest?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Beim Verlassen nachholen, was noch aussteht
  useEffect(
    () => () => {
      if (pendingRead.current) {
        clearTimeout(pendingRead.current);
        void markRead(db, me, conversationId);
      }
    },
    [db, me, conversationId],
  );

  const blockedIds = useMemo(() => new Set(blocks.data.map((b) => b.member_id)), [blocks.data]);
  const data: Msg[] = useMemo(() => {
    const seen = new Set(local.map((m) => m.id));
    const now = new Date().toISOString();
    return [...local, ...older.filter((m) => !seen.has(m.id) && (!m.expires_at || m.expires_at > now))];
  }, [local, older]);

  const mentionQuery = MENTION_AT_END.exec(draft)?.[1] ?? null;
  const candidates = useMentionCandidates(conversationId, mentionQuery);
  const options = [
    // „@alle“ bleibt das Token, das der Versand erkennt (`@alle` im Text); nur die Erklärung daneben wechselt die Sprache
    ...(canMentionAll && mentionQuery !== null && 'alle'.startsWith(mentionQuery.toLowerCase()) ? [{ id: '*', display_name: 'alle', avatar_color: null }] : []),
    ...candidates,
  ];

  // ------------------------------------------------------------ Schreibrechte als Hinweis (der Server entscheidet)
  const dl = dateLocale(locale);
  let blockedReason: string | null = null;
  if (conv) {
    if (conv.rudel_archived_at) blockedReason = fmtTerms(tr('chat.blocked.archived'), g, terms);
    else if (conv.kind === 'channel' && !(isAdmin || conv.channel_post > 0)) blockedReason = fmtTerms(tr('chat.blocked.channel'), g, terms);
    else if (conv.kind === 'topic' && conv.locked) blockedReason = fmtTerms(tr('chat.blocked.topicLocked'), g, terms);
    else if (conv.kind === 'topic' && conv.admins_only_post && !isAdmin) blockedReason = fmtTerms(tr('chat.blocked.topicAdmins'), g, terms);
    else if (conv.kind === 'dm' && !parseIds(conv.participant_ids).includes(me)) blockedReason = tr('chat.blocked.left');
    else if (conv.kind === 'ride' && !conv.in_ride) blockedReason = tr('chat.blocked.ride');
    else if (conv.kind === 'news' && conv.news_comments === 0) blockedReason = tr('chat.blocked.news');
  }
  // Moderation (F-CHAT-08 AK6, AK10): Schreibsperre und Verhaltensregeln, wie conduct.check_can_write
  const mute = activeMute(sanctions, conv && (conv.kind === 'channel' || conv.kind === 'topic') ? conv.rudel_id : null);
  if (!blockedReason && mute?.until) {
    const day = fmtDay(mute.until, dl);
    const time = fmtTime(mute.until, dl);
    blockedReason = mute.rudel_id ? tr('chat.blocked.muteIn', { day, time, where: g.in }) : tr('chat.blocked.mute', { day, time });
  }
  const rulesBlocked = !blockedReason && needsAcceptance;
  if (rulesBlocked) blockedReason = tr('chat.blocked.rules');
  const canVote = !conv || !(conv.rudel_archived_at || (conv.kind === 'dm' && !parseIds(conv.participant_ids).includes(me)) || (conv.kind === 'ride' && !conv.in_ride));

  const resetComposer = () => {
    setDraft('');
    setPicked({});
    setReply(null);
    setEditing(null);
    setOlderFailed(false);
    uploads.clear();
    void saveDraft(db, conversationId, '');
  };

  // Ohne Text geht es nur mit Anhang (F-CHAT-03 AK7): beim Senden mit hochgeladenen Dateien, beim Bearbeiten, wenn die
  // Nachricht Anhänge hat
  const canSend = editing ? !!draft.trim() || !!attachments.get(editing.id)?.length : !uploads.busy && (!!draft.trim() || uploads.uploaded.length > 0);

  const send = () => {
    const body = draft.trim();
    if (!canSend) return;
    const names = Object.keys(picked).filter((n) => body.includes(`@${n}`));
    const mentionIds = names.map((n) => picked[n]);
    const mentionAll = canMentionAll && /(^|\s)@alle(\s|$)/.test(body);
    if (editing) {
      const keep = parseIds(editing.mention_ids).filter((x) => x !== '*');
      const all = parseIds(editing.mention_ids).includes('*') || mentionAll;
      void editMessage(db, editing.id, body, { mentionIds: [...new Set([...keep, ...mentionIds])], mentionAll: all });
      setDraft('');
      setPicked({});
      setEditing(null);
      return;
    }
    atBottom.current = true;
    // Die Anhänge gehen mit `message.send` in einem Command: so darf der Text leer sein
    void sendMessage(db, me, conversationId, body, {
      replyTo: reply?.id ?? null,
      mentionIds,
      mentionAll,
      occurrenceId: eventChat && !conv ? occurrenceId : undefined,
      rideId: rideChat,
      newsPostId: !conv ? newsPostId : undefined,
      attachments: uploads.uploaded,
    });
    resetComposer();
  };

  const pickMention = (o: { id: string; display_name: string }) => {
    const next = draft.replace(MENTION_AT_END, (m) => `${m.startsWith(' ') || m.startsWith('\n') ? m[0] : ''}@${o.display_name} `);
    setDraft(next);
    if (o.id !== '*') setPicked({ ...picked, [o.display_name]: o.id });
  };

  const loadOlder = async () => {
    const oldest = data[data.length - 1];
    if (!oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const q = `before=${encodeURIComponent(oldest.created_at)}&before_id=${oldest.id}&limit=50`;
      const res = await auth.apiGet<{ messages: HistoryMessage[]; has_more: boolean }>(`/api/v1/conversations/${conversationId}/messages?${q}`);
      setOlder((cur) => [
        ...cur,
        ...res.messages.map(
          (m): Msg => ({
            ...m,
            reactions: JSON.stringify(m.reactions),
            mention_ids: JSON.stringify(m.mention_ids),
            reply_body: null,
            reply_deleted_at: null,
            reply_gone: 0,
            reply_author: null,
            pending: 0,
            blocked: blockedIds.has(m.author_id) ? 1 : 0,
            poll_kind: null,
          }),
        ),
      ]);
      setNoMoreOlder(!res.has_more);
      setOlderFailed(false);
    } catch {
      setOlderFailed(true);
    } finally {
      setLoadingOlder(false);
    }
  };

  const localExhausted = local.length < limit;
  const showOlderButton = localExhausted && !noMoreOlder && data.length > 0;

  // Aktionen stabil halten, damit memoisierte Zeilen nicht bei jedem Tippen neu gezeichnet werden
  const armedRef = useRef<string | null>(null);
  const actions = useMemo<ItemActions>(() => {
    const arm = (key: string, run: () => void) => {
      if (armedRef.current === key) {
        armedRef.current = null;
        setArmed(null);
        run();
      } else {
        armedRef.current = key;
        setArmed(key);
      }
    };
    return {
      toggle: (id) => {
        armedRef.current = null;
        setArmed(null);
        setPicker((cur) => (cur === id ? null : id));
      },
      reveal: (id) => setShown((cur) => ({ ...cur, [id]: true })),
      react: (id, emoji, on) => {
        setPicker(null);
        void setReaction(db, me, id, emoji, on);
      },
      reply: (m) => {
        setReply(m);
        setEditing(null);
        setPicker(null);
      },
      edit: (m) => {
        setEditing(m);
        setReply(null);
        setDraft(m.body);
        setPicker(null);
      },
      remove: (m) =>
        arm(`${m.id}:delete`, () => {
          setPicker(null);
          void deleteMessage(db, me, m.id);
        }),
      report: (m) => {
        setPicker(null);
        setReporting({ type: 'message', id: m.id, authorId: m.author_id, authorName: m.display_name, label: tr('chat.message.reportOf', { name: m.display_name ?? tr('chat.message.unknown') }) });
      },
      block: (m, blocked) =>
        blocked
          ? (setPicker(null), void unblockMember(db, me, m.author_id))
          : arm(`${m.id}:block`, () => {
              setPicker(null);
              void blockMember(db, me, m.author_id);
            }),
    };
  }, [db, me, tr]);
  const ctx = useMemo<ItemCtx>(
    () => ({ me, t, canModerate: isAdmin && (conv?.kind === 'channel' || conv?.kind === 'topic'), canReply: !blockedReason, canVote, blockedIds, reported, actions }),
    [me, t, isAdmin, conv?.kind, blockedReason, canVote, blockedIds, reported, actions],
  );

  const renderItem = useCallback(
    ({ item: m, index }: { item: Msg; index: number }) => {
      const mine = m.author_id === me;
      // „Neu“-Trenner über der ältesten ungelesenen Nachricht anderer
      const snap = readSnapshot.current;
      const prev = data[index + 1];
      const firstUnread = !!snap && !mine && !m.deleted_at && m.created_at > snap && (!prev || prev.created_at <= snap || prev.author_id === me);
      const sameDay = !!prev && localDate(prev.created_at) === localDate(m.created_at);
      // Aufeinanderfolgende Nachrichten derselben Person laufen zusammen (nur die erste zeigt Namen und Avatar)
      const grouped = sameDay && prev.author_id === m.author_id && !prev.system_type && !m.system_type && !firstUnread;
      return (
        <MessageItem
          m={m}
          mine={mine}
          grouped={grouped}
          dayBreak={!sameDay}
          firstUnread={firstUnread}
          open={picker === m.id}
          armed={armed?.startsWith(m.id) ? armed : null}
          revealed={!!shown[m.id]}
          atts={attachments.get(m.id)}
          ctx={ctx}
        />
      );
    },
    [data, me, picker, armed, shown, ctx, attachments],
  );

  return (
    <KeyboardAvoidingView testID="channel" style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {!messagesLoading && data.length === 0 ? <EmptyState>{tr('chat.emptyThread')}</EmptyState> : null}
      <FlatList
        testID="messages"
        inverted
        data={data}
        keyExtractor={(m) => m.id}
        contentContainerStyle={styles.list}
        onScroll={(e) => {
          atBottom.current = e.nativeEvent.contentOffset.y < 120;
        }}
        scrollEventThrottle={100}
        onEndReached={() => local.length >= limit && setLimit(limit + 60)}
        initialNumToRender={12}
        windowSize={5}
        maxToRenderPerBatch={8}
        renderItem={renderItem}
        ListFooterComponent={
          showOlderButton ? (
            <View style={{ alignItems: 'center', padding: 8 }}>
              <Button testID="load-older" kind="secondary" label={loadingOlder ? tr('common.loading') : tr('chat.older.load')} onPress={() => void loadOlder()} disabled={loadingOlder} />
              {olderFailed ? <Muted style={{ marginTop: 4 }}>{tr('chat.older.offline')}</Muted> : null}
            </View>
          ) : null
        }
      />
      {reporting ? <ReportDialog target={reporting} onClose={() => setReporting(null)} /> : null}
      {blockedReason ? (
        <View style={{ alignItems: 'center', padding: 12, gap: 8 }}>
          <Muted testID="post-note" style={{ textAlign: 'center' }}>
            {blockedReason}
          </Muted>
          {rulesBlocked ? <Button testID="rules-open" kind="secondary" label={tr('chat.rulesOpen')} onPress={() => router.push('/profil/regeln' as never)} /> : null}
        </View>
      ) : (
        <View style={[styles.composerWrap, { borderTopColor: t.border, backgroundColor: t.surface }]}>
          {reply || editing ? (
            <Row style={{ paddingLeft: 14, paddingRight: 4, paddingTop: 6 }}>
              {editing ? null : <CornerUpLeft size={16} color={t.muted} strokeWidth={1.8} />}
              <Text testID={editing ? 'edit-bar' : 'reply-bar'} numberOfLines={1} style={{ color: t.muted, fontSize: FS.sm, flex: 1 }}>
                {editing ? tr('chat.composer.editing') : tr('chat.composer.replyTo', { name: reply?.display_name ?? '', text: reply?.body || tr('chat.attachment') })}
              </Text>
              <Pressable
                testID="composer-cancel"
                accessibilityRole="button"
                accessibilityLabel={editing ? tr('chat.composer.cancelEdit') : tr('chat.composer.cancelReply')}
                onPress={() => (editing ? (setEditing(null), setDraft('')) : setReply(null))}
                style={({ pressed, ...st }) => [styles.roundBtn, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
              >
                <X size={18} color={t.muted} strokeWidth={1.8} />
              </Pressable>
            </Row>
          ) : null}
          {!editing && (uploads.items.length > 0 || uploads.notice) ? (
            <View style={{ paddingHorizontal: 14, paddingTop: 8 }}>
              <StagedList uploads={uploads} testID="chat-staged" />
            </View>
          ) : null}
          {options.length > 0 && mentionQuery !== null ? (
            <View testID="mention-options" style={[styles.options, { borderColor: t.border, backgroundColor: t.surface }]}>
              {options.map((o) => (
                <Pressable key={o.id} testID="mention-option" accessibilityRole="button" onPress={() => pickMention(o)} style={styles.option}>
                  <Avatar name={o.display_name} color={o.avatar_color} size={24} />
                  <Text style={{ color: t.text, fontSize: FS.md }}>{o.id === '*' ? fmtTerms(tr('chat.composer.mentionAll'), g, terms) : o.display_name}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={styles.composer}>
            {!editing ? (
              <AttachIconButton
                testID="chat-attach"
                label={tr('chat.composer.attach')}
                disabled={uploads.items.length >= ATTACH_LIMITS.message}
                onPress={() => void uploads.pick({ slots: ATTACH_LIMITS.message - uploads.items.length })}
              />
            ) : null}
            {!editing && polls && (conv ? conv.kind === 'dm' || conv.kind === 'event' || conv.kind === 'ride' || pollInRudel : eventChat || !!rideChat) ? (
              <Pressable
                testID="poll-new-btn"
                accessibilityRole="button"
                accessibilityLabel={tr('chat.composer.poll')}
                onPress={() => router.push(`/chats/umfrage?conv=${conversationId}${!conv && occurrenceId ? `&occ=${occurrenceId}` : ''}${!conv && rideChat ? `&ride=${rideChat}` : ''}` as never)}
                style={({ pressed, ...st }) => [styles.roundBtn, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
              >
                <ListChecks size={22} color={t.muted} strokeWidth={1.8} />
              </Pressable>
            ) : null}
            <TextInput
              testID="composer"
              value={draft}
              onChangeText={setDraft}
              placeholder={tr('chat.composer.placeholder')}
              placeholderTextColor={t.muted}
              onSubmitEditing={send}
              style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }]}
            />
            <Pressable
              testID="send"
              onPress={send}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel={editing ? tr('chat.composer.save') : tr('chat.composer.send')}
              accessibilityState={{ disabled: !canSend }}
              style={({ pressed, ...st }) => [
                styles.roundBtn,
                { backgroundColor: t.primary, opacity: !canSend ? 0.4 : pressed ? 0.8 : 1 },
                (st as { focused?: boolean }).focused && focusRing(t),
              ]}
            >
              <SendHorizontal size={20} color={t.onPrimary} strokeWidth={2} />
            </Pressable>
          </View>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}


interface ItemActions {
  toggle: (id: string) => void;
  reveal: (id: string) => void;
  react: (id: string, emoji: string, on: boolean) => void;
  reply: (m: Msg) => void;
  edit: (m: Msg) => void;
  remove: (m: Msg) => void;
  block: (m: Msg, alreadyBlocked: boolean) => void;
  report: (m: Msg) => void;
}

interface ItemCtx {
  me: string;
  t: Theme;
  canModerate: boolean;
  canReply: boolean;
  /** Abstimmen in Umfragen: anders als Schreiben auch in Kanälen mit Schreibbeschränkung */
  canVote: boolean;
  blockedIds: Set<string>;
  /** Von mir gemeldet: für mich zugeklappt (F-CHAT-08 AK2) */
  reported: Set<string>;
  actions: ItemActions;
}

interface ItemProps {
  m: Msg;
  mine: boolean;
  grouped: boolean;
  dayBreak: boolean;
  firstUnread: boolean;
  open: boolean;
  armed: string | null;
  revealed: boolean;
  /** Anhänge der Nachricht (stabile Liste, solange sich der Inhalt nicht ändert) */
  atts?: AttachmentRow[];
  ctx: ItemCtx;
}

const WATCHED: (keyof Msg)[] = [
  'id', 'body', 'edited_at', 'deleted_at', 'deleted_by', 'pending', 'blocked', 'reactions', 'reply_to_id', 'reply_body',
  'reply_deleted_at', 'reply_gone', 'reply_author', 'system_type', 'expires_at', 'mention_ids', 'moderation_state', 'display_name', 'avatar_color', 'created_at',
  'poll_kind',
];

/**
 * Eine Zeile der Nachrichtenliste. Memoisiert: Der Sync liefert bei jeder Änderung neue Zeilenobjekte, gezeichnet wird
 * nur, was sich im Inhalt geändert hat (gemessen: das Neuzeichnen aller Zeilen war der größte Teil der Latenz im Chat).
 */
const MessageItem = memo(
  function MessageItem({ m, mine, grouped, dayBreak, firstUnread, open, armed, revealed, atts, ctx }: ItemProps) {
    const { t, me, actions: a } = ctx;
    const { t: tr, locale } = useI18n();
    const dl = dateLocale(locale);
    const counts = useMemo(() => {
      const out = new Map<string, { n: number; mine: boolean }>();
      for (const r of JSON.parse(m.reactions || '[]') as { emoji: string; member_id: string }[]) {
        const c = out.get(r.emoji) ?? { n: 0, mine: false };
        out.set(r.emoji, { n: c.n + 1, mine: c.mine || r.member_id === me });
      }
      return out;
    }, [m.reactions, me]);

    if (m.system_type) {
      return (
        <View testID="system-message" style={styles.divider}>
          <View style={[styles.line, { backgroundColor: t.border }]} />
          <Text style={{ color: t.muted, fontSize: FS.xs, flexShrink: 1, textAlign: 'center' }}>{systemMessageText(m.system_type, m.body, m.author_id === me ? 'Du' : m.display_name, locale)}</Text>
          <View style={[styles.line, { backgroundColor: t.border }]} />
        </View>
      );
    }
    if (m.blocked && !revealed && !mine) {
      return (
        <Pressable testID="blocked-message" onPress={() => a.reveal(m.id)} style={[styles.collapsed, { borderColor: t.border }]}>
          <Muted>{tr('chat.message.blocked')}</Muted>
        </Pressable>
      );
    }
    // Gemeldet: für mich sofort zugeklappt (AK2), ab 3 Meldungen bis zur Entscheidung für alle (AK8)
    const reportedByMe = ctx.reported.has(m.id);
    if (!mine && !m.deleted_at && !revealed && (reportedByMe || m.moderation_state === 'under_review')) {
      return (
        <Pressable testID="reported-message" onPress={() => a.reveal(m.id)} style={[styles.collapsed, { borderColor: t.border }]}>
          <Muted>{reportedByMe ? tr('chat.message.reportedMine') : tr('chat.message.underReview')}</Muted>
        </Pressable>
      );
    }
    const color = mine ? t.onPrimary : t.text;
    const italic = { color, fontSize: FS.md, fontStyle: 'italic' as const };
    let removed = tr('chat.preview.deleted');
    if (m.moderation_state === 'removed') removed = tr('chat.message.removed');
    else if (m.deleted_by && m.deleted_by !== m.author_id) removed = tr('chat.message.deletedByMod');
    let quote = m.reply_body ?? tr('chat.message.older');
    if (m.reply_deleted_at) quote = tr('chat.preview.deleted');
    else if (m.reply_gone) quote = tr('chat.message.gone');
    else if (m.reply_body === '') quote = tr('chat.attachment');
    let body;
    if (m.deleted_at) {
      body = (
        <Text testID={m.moderation_state === 'removed' ? 'moderated-message' : undefined} style={italic}>
          {removed}
        </Text>
      );
    } else if (m.moderation_state === 'removed' || m.moderation_state === 'hidden') {
      body = <Text style={italic}>{tr('chat.message.hidden')}</Text>;
    } else if (!m.body.trim()) {
      body = null; // nur Anhänge
    } else {
      const mentioned = parseIds(m.mention_ids).length > 0;
      const parts = mentioned ? m.body.split(MENTION_TOKEN) : [m.body];
      const tokens = mentioned ? (m.body.match(MENTION_TOKEN) ?? []) : [];
      body = (
        <Text style={{ color, fontSize: FS.md, lineHeight: 21 }}>
          {parts.map((p, i) => (
            <Text key={i}>
              {p}
              {tokens[i] ? <Text style={{ fontWeight: '900', color: mine ? t.onPrimary : t.primary }}>{tokens[i]}</Text> : null}
            </Text>
          ))}
        </Text>
      );
    }
    const alreadyBlocked = ctx.blockedIds.has(m.author_id);
    const poll = !!m.poll_kind && !m.deleted_at && m.moderation_state !== 'removed' && m.moderation_state !== 'hidden';
    const bubbleBg = mine ? t.primary : t.surface;
    // Kleine Ecke an der ersten Nachricht einer Reihe (Mockup Chat)
    const corner = grouped ? {} : mine ? { borderTopRightRadius: 4 } : { borderTopLeftRadius: 4 };
    return (
      <View style={{ paddingTop: grouped ? 3 : 14 }}>
        {dayBreak ? (
          <View style={styles.dayBreak}>
            <Text style={{ color: t.muted, fontSize: FS.xs, fontWeight: '700' }}>{fmtDayLong(m.created_at, dl)}</Text>
          </View>
        ) : null}
        {firstUnread ? (
          <View testID="new-divider" style={styles.divider}>
            <View style={[styles.line, { backgroundColor: t.accent }]} />
            <Text style={{ color: t.primary, fontWeight: '900', fontSize: FS.xs }}>{tr('chat.message.new')}</Text>
            <View style={[styles.line, { backgroundColor: t.accent }]} />
          </View>
        ) : null}
        <View testID="msg-row" style={[styles.msgRow, mine && { flexDirection: 'row-reverse' }]}>
          {!mine ? <View style={{ width: 32 }}>{grouped ? null : <Avatar name={m.display_name} color={m.avatar_color} size={32} id={m.author_id} />}</View> : null}
          <View style={{ maxWidth: '80%', gap: 4, alignItems: mine ? 'flex-end' : 'flex-start' }}>
            {!mine && !grouped ? <Text style={{ color: t.text, fontWeight: '900', fontSize: FS.sm }}>{m.display_name}</Text> : null}
            {poll ? (
              // Umfrage (F-POLL-01 AK3): Abstimmen direkt in der Nachricht; Antworten, Reaktionen und Löschen wie sonst
              <>
                <PollCard pollId={m.id} readOnly={!ctx.canVote} />
                <Pressable testID="message" onPress={() => a.toggle(m.id)} accessibilityRole="button" accessibilityLabel={tr('chat.message.pollActions')}>
                  <Text style={{ color: t.muted, fontSize: 11 }}>
                    {fmtTime(m.created_at, dl)}
                    {m.pending > 0 ? tr('chat.message.sending') : ''}
                  </Text>
                </Pressable>
              </>
            ) : (
              <Pressable
                testID="message"
                onLongPress={() => a.toggle(m.id)}
                onPress={() => a.toggle(m.id)}
                accessibilityRole="button"
                accessibilityHint={tr('chat.message.actions')}
                style={({ pressed, ...st }) => [
                  styles.bubble,
                  { backgroundColor: bubbleBg, borderColor: t.border, borderWidth: !mine && t.dark ? 1 : 0 },
                  !mine && t.shadow,
                  corner,
                  (st as { focused?: boolean }).focused && focusRing(t),
                  pressed && { opacity: 0.85 },
                ]}
              >
                {m.reply_to_id && !m.deleted_at ? (
                  <View
                    testID="reply-quote"
                    style={[styles.quote, { borderLeftColor: mine ? t.onPrimary : t.accent, backgroundColor: mine ? 'rgba(255,255,255,0.16)' : t.surface2 }]}
                  >
                    <Text numberOfLines={2} style={{ color: mine ? t.onPrimary : t.muted, fontSize: FS.sm }}>
                      {m.reply_author ? `${m.reply_author}: ` : ''}
                      {quote}
                    </Text>
                  </View>
                ) : null}
                {body}
                {atts?.length && !m.deleted_at && m.moderation_state !== 'removed' && m.moderation_state !== 'hidden' ? (
                  <AttachmentBlock rows={atts} compact imageSize={140} testIDs={{ image: 'msg-image', file: 'msg-file', route: 'msg-route' }} />
                ) : null}
                <Text style={{ color: mine ? t.onPrimary : t.muted, opacity: mine ? 0.85 : 1, fontSize: 11, alignSelf: 'flex-end' }}>
                  {fmtTime(m.created_at, dl)}
                  {m.edited_at && !m.deleted_at ? tr('chat.message.edited') : ''}
                  {m.pending > 0 ? tr('chat.message.sending') : ''}
                </Text>
              </Pressable>
            )}
            {counts.size > 0 || open ? (
              <Row style={{ flexWrap: 'wrap', gap: 6 }}>
                {[
                  ...counts.entries(),
                  ...(open ? QUICK.filter((e) => !counts.has(e)).map((e): [string, { n: number; mine: boolean }] => [e, { n: 0, mine: false }]) : []),
                ].map(([emoji, c]) => (
                  <Pressable
                    key={emoji}
                    testID={`reaction-${emoji}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: c.mine }}
                    onPress={() => a.react(m.id, emoji, !c.mine)}
                    style={({ pressed, ...st }) => [
                      styles.reaction,
                      { borderColor: c.mine ? t.primary : t.border, backgroundColor: c.mine ? t.surface2 : t.surface },
                      (st as { focused?: boolean }).focused && focusRing(t),
                      pressed && { opacity: 0.8 },
                    ]}
                  >
                    <Text style={{ color: t.text, fontSize: FS.sm, fontWeight: '700' }}>
                      {emoji}
                      {c.n ? ` ${c.n}` : ''}
                    </Text>
                  </Pressable>
                ))}
              </Row>
            ) : null}
            {open && !m.deleted_at ? (
              <Row style={{ flexWrap: 'wrap', gap: 6 }}>
                {ctx.canReply ? <Button testID="msg-reply" kind="secondary" label={tr('chat.message.reply')} onPress={() => a.reply(m)} /> : null}
                {mine && m.pending === 0 && !poll ? <Button testID="msg-edit" kind="secondary" label={tr('common.edit')} onPress={() => a.edit(m)} /> : null}
                {(mine || ctx.canModerate) && m.pending === 0 ? (
                  <Button testID="msg-delete" kind="danger" label={armed === `${m.id}:delete` ? tr('chat.message.confirmDelete') : tr('common.delete')} onPress={() => a.remove(m)} />
                ) : null}
                {!mine && m.pending === 0 && !reportedByMe ? <Button testID="msg-report" kind="secondary" label={tr('chat.message.report')} onPress={() => a.report(m)} /> : null}
                {!mine ? (
                  <Button
                    testID="msg-block"
                    kind="danger"
                    label={alreadyBlocked ? tr('chat.menu.unblock') : armed === `${m.id}:block` ? tr('chat.message.confirmBlock') : tr('chat.menu.block')}
                    onPress={() => a.block(m, alreadyBlocked)}
                  />
                ) : null}
              </Row>
            ) : null}
          </View>
        </View>
      </View>
    );
  },
  (p, n) =>
    p.ctx === n.ctx && p.mine === n.mine && p.grouped === n.grouped && p.dayBreak === n.dayBreak && p.firstUnread === n.firstUnread && p.open === n.open && p.armed === n.armed &&
    p.revealed === n.revealed && p.atts === n.atts && WATCHED.every((k) => p.m[k] === n.m[k]),
);

const styles = StyleSheet.create({
  list: { paddingHorizontal: 14, paddingVertical: 8 },
  msgRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  bubble: { borderRadius: 14, paddingVertical: 8, paddingHorizontal: 12, gap: 3 },
  quote: { borderLeftWidth: 3, paddingLeft: 8, paddingVertical: 4, paddingRight: 6, borderRadius: 4, marginBottom: 2 },
  reaction: { minHeight: 32, borderWidth: 1.5, borderRadius: 999, paddingHorizontal: 10, justifyContent: 'center' },
  composerWrap: { borderTopWidth: 1 },
  composer: { flexDirection: 'row', gap: 8, padding: 10, alignItems: 'center' },
  input: { flex: 1, minHeight: 44, borderWidth: 1.5, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, fontSize: FS.md },
  roundBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  options: { marginHorizontal: 10, marginTop: 6, borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
  option: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 44 },
  divider: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  dayBreak: { alignItems: 'center', paddingBottom: 8 },
  line: { flex: 1, height: 1 },
  collapsed: { borderWidth: 1, borderRadius: 10, padding: 10, alignSelf: 'center' },
});
