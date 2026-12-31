/**
 * Unterhaltung (F-CHAT-03…06): Nachrichten mit Antworten, Reaktionen, @Erwähnungen, Bearbeiten und Löschen, Lesestand,
 * Entwurf und Nachladen älterer Nachrichten. Gilt für Kanäle, Themen, Event-Chats und Direktnachrichten.
 * Senden ist optimistisch und offline möglich; verbindlich entscheidet der Server (Rechte nur als Hinweis).
 */
import {
  activeMute,
  type AllTerms,
  appendShared,
  ATTACH_LIMITS,
  canDragReply,
  cap,
  chatWriteBlock,
  dateLocale,
  deleteMessage,
  editMessage,
  fmtDay,
  fmtDayLong,
  fmtNear,
  fmtTerms,
  fmtTime,
  foldedAs,
  localDate,
  markdownToPlain,
  markRead,
  MESSAGE_INPUT_MAX,
  MESSAGE_MAX,
  MESSAGE_WARN,
  messageLength,
  msg,
  parseLinkPreview,
  firstServiceLink,
  serviceTitle,
  appLink,
  withoutLink,
  pasteAsFiles,
  removeLinkPreview,
  saveDraft,
  sendMessage,
  setReaction,
  showsAttachments,
  systemMessageText,
  unblockMember,
  videoSeconds,
} from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, FlatList, Keyboard, type NativeSyntheticEvent, Platform, Pressable, StyleSheet, type TextInput as RNTextInput, type TextInputKeyPressEventData, useWindowDimensions, View } from 'react-native';

import { useAllTerms, useClubConfig, useModule } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useAttachmentsEnabled } from '../attachment-context';
import { ApiError } from '../auth/types';
import { type AttachmentRow, useConversationAttachments, useUploads } from '../attachments';
import { type MessageRow, useCanCreatePoll, useConversation, useMentionCandidates, useMessages, useMyBlocks, useMySanctions, useReportedTargets, useRules } from '../data';
import { useMentionPlugins } from '../mention-plugins';
import { copyToClipboard } from '../clipboard';
import { READABLE_SCALE } from '../display';
import { useI18n } from '../i18n';
import { type Readers, useReaders, useReceiptsAvailable } from '../receipts';
import { useOwnOrigin } from '../own-origin';
import { dropHandover, takeHandover } from '../share';
import { useSession, useMe } from '../session';
import { FAMILY, FS } from './fonts';
import { LettersIcon, ListChecks, MessageCircle, Paperclip, Plug, SendHorizontal, X } from './icons';
import { FilePickSheet, useFolderGroups } from './group-files';
import { CHAT_FORMATS, type Format, FormatBar, KEEP_FOCUS, typeText } from './format';
import { ImageList, ImageListContext } from './image-viewer';
import { Avatar, Button, CONTROL_TEXT_MAX, EmptyState, KeyboardSafe, Loading, Muted, readableOn, Row, Text, TextInput, useTextScale } from './kit';
import { AttachmentBlock, BubbleRoom, StagedList } from './attachments';
import { ChatImages } from './chat-images';
import { useFileDrop } from './file-drop';
import { AppLinkCard } from './app-link-card';
import { LinkCard } from './link-card';
import { ServiceLinkCard } from './service-link-card';
import { MessageText } from './markdown';
import { MessageMenu, type MessageMenuProps } from './message-menu';
import { PollCard } from './poll';
import { BlockDialog, type BlockRequest } from './block';
import { type Anchor, ReadersSheet, ReceiptLine } from './receipts';
import { ReplyDragArea, ReplyDragRow } from './reply-drag';
import { ReportDialog, type ReportTarget } from './report';
import { accentText, CARD_RADIUS, focusRing, INPUT_RADIUS, RADIUS, type Theme, useTheme } from './theme';
import { useReserveToastSpace } from './toast-space';

const READ_DELAY_MS = 1500;
// Auch direkt nach einem Formatzeichen: `*@Mia`
const MENTION_AT_END = /(?:^|[\s*_~])@([^\s@]*)$/;
/** Hervorhebung: das Wort nach dem @ (Anzeigenamen mit Leerzeichen werden bis zum ersten Wort hervorgehoben). */
const MENTION_TOKEN = /@\p{L}[\p{L}\-]*/gu;

type Msg = MessageRow;
/** Aus dem Verlauf vom Server */
type OlderMsg = Msg & { attachments?: AttachmentRow[] };

/** Text einer Nachricht ohne Formatzeichen, für Zitate. */
const plainText = (body: string) => markdownToPlain(body, { chat: true });

/** Unter dieser Breite der Eingabezeile teilen sich Umfrage und „Aa“ einen Platz, sonst bliebe am Handy kaum Feld übrig. */
const COMPOSER_WIDE = 480;

/** Antwort des REST-Verlaufs (server/clubforge/chats.py) in die Form der lokalen Abfrage bringen. */
interface HistoryMessage {
  id: string;
  author_id: string | null;
  /** fehlt bei älteren Servern */
  source_name?: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  reply_to_id: string | null;
  expires_at: string | null;
  system_type: string | null;
  mention_ids: string[];
  link_preview: object | null;
  moderation_state: string;
  display_name: string | null;
  avatar_color: string | null;
  reactions: { emoji: string; member_id: string }[];
  /** fehlt bei älteren Servern */
  attachments?: AttachmentRow[];
}

const parseIds = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};

type Tr = ReturnType<typeof useI18n>['t'];

/** Tagesgrenze im Verlauf: „Heute“, „Gestern“, sonst der Tag ausgeschrieben (Vereinszeit). */
function dayLabel(iso: string, dl: string): string {
  const day = localDate(iso);
  return day === localDate(new Date().toISOString()) || day === localDate(new Date(Date.now() - 86_400_000).toISOString()) ? fmtNear(iso, dl) : fmtDayLong(iso, dl, 'other');
}

/** Titel nach F-CHAT-02 AK2, in der aktuellen Sprache. Datumsformat folgt der Oberfläche. */
export function conversationTitle(
  c: { kind: string; subject: string | null; rudel_name: string | null; event_title: string | null; event_start: string | null; dm_names: string | null; news_title?: string | null },
  tr: Tr,
  terms: AllTerms,
  locale: 'de' | 'en',
): string {
  const event = c.event_title ?? terms.event.one;
  const title = c.event_title ?? cap(event);
  const day = c.event_start ? fmtDay(c.event_start, dateLocale(locale)) : '';
  switch (c.kind) {
    case 'news':
      return c.news_title ?? tr('chat.kind.news');
    case 'channel':
      return c.rudel_name ?? cap(terms.channel.one);
    case 'topic':
      return c.subject ?? cap(terms.topic.one);
    case 'event':
      return day ? `${title} · ${day}` : title;
    case 'ride':
      return day ? tr('chat.kind.rideTitleDated', { event, day }) : tr('chat.kind.rideTitle', { event });
    default:
      return c.subject || c.dm_names || tr('chat.kind.dm');
  }
}

/**
 * Datumsfeld der Termin- und Fahrt-Chats (Entwurf „Startblock“: gerahmtes Quadrat mit Wochentag und Tag im Akzent).
 * Tag in der Vereinszeit wie `fmtDay`. `onNavy` für den Kopf der Unterhaltung (im Hellen auf der Kopffarbe).
 */
export function DateSquare({ iso, size = 48, onNavy }: { iso: string; size?: number; onNavy?: boolean }) {
  const t = useTheme();
  const { locale } = useI18n();
  const dl = dateLocale(locale);
  const d = new Date(iso);
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(dl, { ...o, timeZone: 'Europe/Berlin' }).format(d).replace(/\.$/, '');
  const light = onNavy && !t.dark;
  const color = light ? t.onNavy : accentText(t);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: RADIUS, borderWidth: 1, borderColor: light ? t.mutedOnNavy : t.border, alignItems: 'center', justifyContent: 'center' }}
    >
      {/* Wächst mit dem Quadrat, nicht mit der Systemschrift */}
      <Text maxFontSizeMultiplier={1} style={{ color, fontSize: Math.round(size * 0.23), lineHeight: Math.round(size * 0.27), fontWeight: '700' }}>{part({ weekday: 'short' })}</Text>
      <Text maxFontSizeMultiplier={1} style={{ color, fontFamily: FAMILY.display, fontSize: Math.round(size * 0.46), lineHeight: Math.round(size * 0.5) }}>{part({ day: 'numeric' })}</Text>
    </View>
  );
}

/** `conversationId` fehlt kurz nach dem Beitritt, bis der Kanal über den Sync ankommt. `focusId`: Nachricht, zu der die
 * Liste springt (Treffer der Suche). `resting`: nur gezeigt, nicht geöffnet (Chats am Rechner); dann gilt nichts als gelesen. */
export function Chat({ conversationId, occurrenceId, rideId, newsPostId, focusId, resting }: { conversationId: string | null; occurrenceId?: string; rideId?: string; newsPostId?: string; focusId?: string; resting?: boolean }) {
  const C = useAllTerms().channel;
  const { t: tr } = useI18n();
  return conversationId ? (
    <ChatView conversationId={conversationId} occurrenceId={occurrenceId} rideId={rideId} newsPostId={newsPostId} focusId={focusId} resting={resting} />
  ) : (
    <Loading label={tr('chat.loadingChannel', { channel: C.one })} />
  );
}

/** Versuche, die angesprungene Zeile zu erreichen: Die Liste zeichnet nur Zeilen in der Nähe, unbekannte Höhen werden erst
 * geschätzt und beim Näherkommen gemessen (alle `SCROLL_RETRY_MS`) */
const SCROLL_TRIES = 30;
const SCROLL_RETRY_MS = 120;
/** So lange folgt der Sprung einer Umfrage, deren Antworten noch nachkommen */
const POLL_SETTLES_MS = 3000;
/** Liegt die Nachricht weiter zurück, zeigt die Liste erst ab kurz danach (neuere über „Zu den neuesten“): Hunderte
 * Zeilen bis dorthin zu zeichnen und zu messen dauerte im Web viele Sekunden */
const JUMP_FAR = 30;
const JUMP_AFTER = 10;
/** Höchstens so viele Anfragen, um eine ältere Nachricht zu erreichen (je bis zu 500 Nachrichten, chats.UNTIL_MAX) */
const JUMP_PAGES = 6;

function ChatView({ conversationId, occurrenceId, rideId, newsPostId, focusId: linkedId, resting }: { conversationId: string; occurrenceId?: string; rideId?: string; newsPostId?: string; focusId?: string; resting?: boolean }) {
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
  const origin = useOwnOrigin();
  const draftApp = appLink(draft, origin);
  const composer = useRef<RNTextInput>(null);
  /** Länge des Textes, den das Feld nicht angenommen hat (0: nichts abgelehnt) */
  const [refused, setRefused] = useState(0);
  const [loadedDraft, setLoadedDraft] = useState(false);
  const [picker, setPicker] = useState<string | null>(null);
  const [reply, setReply] = useState<Msg | null>(null);
  const [formatting, setFormatting] = useState(false);
  const [wide, setWide] = useState(false); // Eingabezeile breit genug für alle Knöpfe
  const [editing, setEditing] = useState<Msg | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  // Angefangener Text wartet, solange eine alte Nachricht bearbeitet wird. Refs, weil die Aktionen der Zeilen stabil bleiben
  const typing = useRef({ draft, picked, editing });
  typing.current = { draft, picked, editing };
  const parked = useRef<{ draft: string; picked: Record<string, string> } | null>(null);
  const endEdit = useCallback(() => {
    setDraft(parked.current?.draft ?? '');
    setPicked(parked.current?.picked ?? {});
    parked.current = null;
    setEditing(null);
  }, []);
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [older, setOlder] = useState<OlderMsg[]>([]);
  const [noMoreOlder, setNoMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  // Neueste gezeigte Nachricht nach einem weiten Sprung (sonst alle)
  const [fromId, setFromId] = useState<string | null>(null);
  // Sprung aus der Großansicht; ein neues Objekt je Sprung, damit derselbe zweimal geht
  const [goal, setGoal] = useState<{ id: string } | null>(null);
  const focusId = goal?.id ?? linkedId;
  const [browsing, setBrowsing] = useState(false);
  const [imageList] = useState(() => new ImageList(setBrowsing));
  const [jump, setJump] = useState<'idle' | 'loading' | 'gone' | 'offline'>('idle');
  const list = useRef<FlatList<Msg>>(null);
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const [listWidth, setListWidth] = useState(0);
  const [copied, setCopied] = useState<{ failed: boolean } | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const videosOn = useModule('videos');
  const maxVideo = videoSeconds(useClubConfig());
  const uploads = useUploads({ videoSeconds: videosOn ? maxVideo : null });
  const attachOn = useAttachmentsEnabled();
  const folderGroups = useFolderGroups();
  const folderOf = conv?.rudel_id && folderGroups.includes(conv.rudel_id) ? conv.rudel_id : null;
  const [picking, setPicking] = useState(false);
  const attachments = useConversationAttachments(conversationId);
  const receipts = useReceiptsAvailable();
  const [readersOf, setReadersOf] = useState<{ id: string; at?: Anchor } | null>(null);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const [blocking, setBlocking] = useState<BlockRequest | null>(null);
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
    setOlderAsked(null);
    setReply(null);
    setEditing(null);
    parked.current = null;
    setPicked({});
    setOlderFailed(false);
    setFocused(null);
    setFromId(null);
    setGoal(null);
    for (const i of uploads.items) if (i.video) uploads.remove(i.key); // verwirft Hochgeladenes, nicht nur die Anzeige
    uploads.clear();
  }, [conversationId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Entwurf laden (einmal je Unterhaltung) und mit kleiner Verzögerung speichern (F-CHAT-03 AK11)
  useEffect(() => {
    setLoadedDraft(false);
    setDraft('');
    let live = true;
    void db.getOptional<{ body: string }>('SELECT body FROM draft WHERE id = ?', [conversationId]).then((r) => {
      if (!live) return;
      // Aus einer anderen App geteilt (Seite /share): kommt an den Entwurf, Dateien werden vorbereitet
      const shared = takeHandover(conversationId);
      // Hat die Person schon getippt, bevor der Entwurf geladen ist, gewinnt das Getippte
      setDraft((cur) => appendShared(cur === '' ? (r?.body ?? '') : cur, shared?.text ?? ''));
      setLoadedDraft(true);
      if (shared?.files.length) void uploads.add(shared.files, { slots: ATTACH_LIMITS.message });
    });
    return () => {
      live = false;
      // „Originalgröße“ liest die abgelegten Dateien noch einmal, deshalb bleiben sie bis zum Senden oder Verlassen
      dropHandover(conversationId);
    };
  }, [db, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!loadedDraft || editing) return;
    const id = setTimeout(() => void saveDraft(db, conversationId, draft), 400);
    return () => clearTimeout(id);
  }, [db, conversationId, loadedDraft, draft, editing]);

  // Vom Wortfilter abgelehnt, während die Unterhaltung offen ist: Text zurück ins leere Feld (connector.ts: rejectedDraft).
  // Frühere Ablehnungen stehen schon im Entwurf, deshalb zählt nur, was seit dem Öffnen dazukam.
  const openedAt = useMemo(() => new Date().toISOString(), [conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  const rejected = useQuery<{ id: string; body: string }>(
    `SELECT id, json_extract(result, '$.body') AS body FROM command_result
     WHERE name = 'message.send' AND code = 'blocked_word' AND created_at >= ?2 AND json_extract(result, '$.conversation_id') = ?1
     ORDER BY created_at DESC LIMIT 1`,
    [conversationId, openedAt],
  ).data[0];
  useEffect(() => {
    if (rejected?.body && !editing) setDraft((cur) => cur || rejected.body);
  }, [rejected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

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
  // Ungelesen sind Nachrichten anderer nach dem Lesestand, auch wenn danach eine eigene steht (Antwort ohne vorher
  // „gelesen“): nach der neuesten Nachricht allein zu fragen, ließ solche Unterhaltungen dauerhaft ungelesen
  const unreadFromOthers = !!conv && local.some((m) => m.author_id !== me && m.created_at > (conv.last_read_at ?? ''));
  useEffect(() => {
    // erst, wenn der Lesestand beim Öffnen festgehalten ist (sonst verschwindet die Markierung „Neu“ sofort)
    // und nie, solange sie nur gezeigt wird: Gelesen ist erst, was jemand geöffnet oder angefasst hat
    if (resting || !conv || !latest || !unreadFromOthers || !atBottom.current) return;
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
  }, [db, me, conversationId, conv?.id, latest?.id, unreadFromOthers, resting]); // eslint-disable-line react-hooks/exhaustive-deps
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
  // Nachgeladene Nachrichten bringen ihre Anhänge mit; auf dem Gerät liegen nur die der letzten 90 Tage
  const olderAttachments = useMemo(() => new Map(older.flatMap((m) => (m.attachments?.length ? [[m.id, m.attachments] as const] : []))), [older]);
  const attachmentsOf = useCallback((id: string) => attachments.get(id) ?? olderAttachments.get(id), [attachments, olderAttachments]);
  const visible = useMemo(() => {
    const from = fromId ? data.findIndex((m) => m.id === fromId) : -1;
    return from > 0 ? data.slice(from) : data;
  }, [data, fromId]);

  const mentionQuery = MENTION_AT_END.exec(draft)?.[1] ?? null;
  const candidates = useMentionCandidates(conversationId, mentionQuery);
  const bots = useMentionPlugins(conv?.kind === 'channel' ? conversationId : null, mentionQuery, locale);
  const options = [
    // „@alle“ bleibt das Token, das der Versand erkennt (`@alle` im Text); nur die Erklärung daneben wechselt die Sprache
    ...(canMentionAll && mentionQuery !== null && 'alle'.startsWith(mentionQuery.toLowerCase()) ? [{ id: '*', display_name: 'alle', avatar_color: null }] : []),
    ...bots,
    ...candidates,
  ];

  // ------------------------------------------------------------ Schreibrechte als Hinweis (der Server entscheidet)
  const dl = dateLocale(locale);
  let blockedReason: string | null = null;
  const block = conv && chatWriteBlock(conv, me);
  if (block) blockedReason = fmtTerms(tr(block), g, terms);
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

  const pollButton =
    !editing &&
    polls &&
    (conv ? conv.kind === 'dm' || conv.kind === 'event' || conv.kind === 'ride' || pollInRudel : eventChat || !!rideChat) &&
    (wide || (!draft && !formatting));

  const pickUpload = () => void uploads.pick({ slots: ATTACH_LIMITS.message - uploads.items.length });

  const resetComposer = () => {
    setDraft('');
    setPicked({});
    setReply(null);
    setEditing(null);
    setOlderFailed(false);
    setRefused(0);
    uploads.clear();
    dropHandover(conversationId);
    void saveDraft(db, conversationId, '');
  };

  // Ohne Text geht es nur mit Anhang (F-CHAT-03 AK7): beim Senden mit hochgeladenen Dateien, beim Bearbeiten, wenn die
  // Nachricht Anhänge hat
  const hasContent = editing ? !!draft.trim() || !!attachmentsOf(editing.id)?.length : !uploads.busy && (!!draft.trim() || uploads.uploaded.length > 0);
  // Der Server lehnt zu lange Texte endgültig ab, dann wäre die Nachricht weg. Nicht abschneiden (maxLength): beim
  // Einfügen fehlte sonst unbemerkt das Ende.
  const length = useMemo(() => messageLength(draft), [draft]);
  const tooLong = length > MESSAGE_MAX;
  const canSend = hasContent && !tooLong;
  const num = (n: number) => n.toLocaleString(dl);
  const refusedText = tr(!editing && attachOn && uploads.canPick ? 'chat.composer.refusedAttach' : 'chat.composer.refused', { n: num(refused) });

  const send = () => {
    const body = draft.trim();
    if (!canSend) return;
    const names = Object.keys(picked).filter((n) => body.includes(`@${n}`));
    const mentionIds = names.map((n) => picked[n]);
    const mentionAll = canMentionAll && /(^|[\s*_~])@alle([\s*_~]|$)/.test(body);
    if (editing) {
      const keep = parseIds(editing.mention_ids).filter((x) => x !== '*');
      const all = parseIds(editing.mention_ids).includes('*') || mentionAll;
      void editMessage(db, editing.id, body, { mentionIds: [...new Set([...keep, ...mentionIds])], mentionAll: all });
      endEdit();
      return;
    }
    atBottom.current = true;
    setFromId(null); // die eigene Nachricht steht unten, also wieder alle neuesten zeigen
    // Die Anhänge gehen mit `message.send` in einem Command: so darf der Text leer sein
    const replyTo = reply;
    sendMessage(db, me, conversationId, body, {
      replyTo: reply?.id ?? null,
      mentionIds,
      mentionAll,
      occurrenceId: eventChat && !conv ? occurrenceId : undefined,
      rideId: rideChat,
      newsPostId: !conv ? newsPostId : undefined,
      attachments: uploads.uploaded,
    }).catch((e: unknown) => {
      // Scheitert schon die lokale Transaktion, ist nichts gespeichert: Text und Antwort zurück ins Feld statt verloren
      console.warn('message.send lokal gescheitert', e);
      setDraft((cur) => cur || body);
      setReply((cur) => cur ?? replyTo);
    });
    resetComposer();
  };

  // Web: Enter sendet, Umschalt+Enter macht einen Umbruch. Auf Touch-Geräten fehlt Umschalt+Enter, dort macht Enter immer
  // einen Umbruch und gesendet wird mit dem Knopf (nativ ebenso). Während der Zeicheneingabe (IME) bestätigt Enter nur.
  const onComposerKey = (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
    if (Platform.OS !== 'web') return;
    const k = e.nativeEvent as unknown as KeyboardEvent;
    const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
    if ((mac ? k.metaKey && !k.ctrlKey : k.ctrlKey && !k.metaKey) && !k.altKey && !k.shiftKey && !k.isComposing) {
      const shortcut = { b: CHAT_FORMATS[0], i: CHAT_FORMATS[1] }[k.key.toLowerCase()];
      if (shortcut) {
        e.preventDefault();
        format(shortcut.apply);
        return;
      }
    }
    if (k.key !== 'Enter' || k.shiftKey || k.isComposing || k.keyCode === 229 || window.matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    send();
  };

  useLayoutEffect(() => fitHeight(composer.current), [draft]);
  // iOS misst das Feld nicht neu, wenn der Text von außen geleert wird, und ließe es nach dem Senden mehrere Zeilen hoch
  const emptyHeight = Math.max(44, Math.ceil(21 * Math.min(useTextScale(), CONTROL_TEXT_MAX * READABLE_SCALE)) + 22);

  const selection = useRef({ start: 0, end: 0 }); // nativ; im Web steht sie im Feld selbst
  const nextSelection = useRef<{ start: number; end: number } | null>(null);
  const format = (apply: Format) => {
    const el = Platform.OS === 'web' ? (composer.current as unknown as HTMLTextAreaElement | null) : null;
    const { start, end } = el ? { start: el.selectionStart, end: el.selectionEnd } : selection.current;
    const next = apply(draft, Math.min(start, draft.length), Math.min(end, draft.length));
    if (next.text === draft) return;
    nextSelection.current = { start: next.start, end: next.end };
    if (!el || !typeText(el, next.text)) changeDraft(next.text);
  };
  useLayoutEffect(() => {
    const sel = nextSelection.current;
    nextSelection.current = null;
    if (!sel || !composer.current) return;
    if (Platform.OS === 'web') (composer.current as unknown as HTMLTextAreaElement).setSelectionRange(sel.start, sel.end);
    else composer.current.setSelection(sel.start, sel.end);
  }, [draft]);

  // Sehr viel Text ganz ablehnen statt abschneiden: Zählen, Feldhöhe und Entwurf kosten bei jeder Eingabe Zeit, und der
  // gespeicherte Entwurf brächte das Problem nach dem Neuladen zurück. Kürzen geht immer.
  const changeDraft = (text: string) => {
    if (text.length > MESSAGE_INPUT_MAX && text.length > draft.length) setRefused(text.length);
    else setDraft(text);
  };
  // Web: schon vor dem Einfügen prüfen, sonst setzt der Browser den Text erst ins Feld. react-native-web reicht onPaste
  // nicht durch. Ohne Abhängigkeiten, weil das Feld je nach Schreibrecht kommt und geht.
  useEffect(() => {
    if (Platform.OS !== 'web' || !composer.current) return;
    const el = composer.current as unknown as HTMLTextAreaElement;
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (pasteAsFiles(Array.from(e.clipboardData?.files ?? []), text)) return; // Dateien nimmt useFileDrop
      const pasted = text.length;
      if (el.value.length - (el.selectionEnd - el.selectionStart) + pasted <= MESSAGE_INPUT_MAX) return;
      e.preventDefault();
      setRefused(pasted);
    };
    el.addEventListener('paste', onPaste);
    return () => el.removeEventListener('paste', onPaste);
  });
  useEffect(() => setRefused(0), [draft, conversationId, uploads.items.length]);

  const { add: addFiles, setNotice } = uploads;
  const dragging = useFileDrop({
    field: () => composer.current as unknown as HTMLElement | null,
    onFiles: (files) => {
      if (editing) setNotice(msg('attachments.err.editing'));
      else if (!attachOn) setNotice(msg('attachments.err.off'));
      else void addFiles(files, { slots: ATTACH_LIMITS.message - uploads.items.length });
    },
    onNotice: setNotice,
  });
  useEffect(() => setNotice(null), [editing, setNotice]);

  const pickMention = (o: { id: string; display_name: string }) => {
    const next = draft.replace(MENTION_AT_END, (m) => `${m.startsWith('@') ? '' : m[0]}@${o.display_name} `);
    setDraft(next);
    if (o.id !== '*') setPicked({ ...picked, [o.display_name]: o.id });
  };

  const fromServer = (m: HistoryMessage): OlderMsg => ({
    ...m,
    source_name: m.source_name ?? null,
    reactions: JSON.stringify(m.reactions),
    mention_ids: JSON.stringify(m.mention_ids),
    link_preview: m.link_preview ? JSON.stringify(m.link_preview) : null,
    reply_body: null,
    reply_deleted_at: null,
    reply_gone: 0,
    reply_author: null,
    reply_blocked: 0,
    pending: 0,
    blocked: m.author_id && blockedIds.has(m.author_id) ? 1 : 0,
    poll_kind: null,
  });

  const loadOlder = async () => {
    const oldest = data[data.length - 1];
    if (!oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const q = `before=${encodeURIComponent(oldest.created_at)}&before_id=${oldest.id}&limit=50`;
      const res = await auth.apiGet<{ messages: HistoryMessage[]; has_more: boolean }>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages?${q}`);
      setOlder((cur) => [...cur, ...res.messages.map(fromServer)]);
      setNoMoreOlder(!res.has_more);
      setOlderFailed(false);
    } catch {
      setOlderFailed(true);
    } finally {
      setLoadingOlder(false);
    }
  };

  const localExhausted = local.length < limit;
  // Ob der Server mehr hat, weiß das Gerät nicht: einmal still nachfragen. Bis zur Antwort steht kein Knopf da, ohne
  // Verbindung schon, dann sagt er, woran es liegt
  const [olderAsked, setOlderAsked] = useState<string | null>(null);
  const oldestId = localExhausted && !messagesLoading ? data[data.length - 1]?.id : undefined;
  const askOlder = !!oldestId && !noMoreOlder && !older.length && olderAsked !== conversationId;
  useEffect(() => {
    if (!askOlder) return;
    const oldest = data[data.length - 1]!;
    let live = true;
    void auth
      .apiGet<{ messages: unknown[] }>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages?before=${encodeURIComponent(oldest.created_at)}&before_id=${oldest.id}&limit=1`)
      .then((r) => live && !r.messages.length && setNoMoreOlder(true))
      .catch(() => undefined)
      .finally(() => live && setOlderAsked(conversationId));
    return () => {
      live = false;
    };
  }, [askOlder, oldestId, auth, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  const reserve = useReserveToastSpace(!blockedReason);
  const showOlderButton = localExhausted && !noMoreOlder && data.length > 0 && !askOlder;

  // Sprung zu einer Nachricht (Suche): Liegt sie auf dem Gerät, zeigt die Liste lokal so weit zurück; sonst holt der
  // Server alles von der ältesten gezeigten bis zu ihr (`until_id`), damit im Verlauf keine Lücke entsteht.
  const jumped = useRef<string | null>(null);
  const seeking = useRef<string | null>(null);
  const inData = !!focusId && data.some((m) => m.id === focusId);
  useEffect(() => {
    if (!focusId || inData || messagesLoading || jumped.current === focusId || seeking.current === focusId) return;
    seeking.current = focusId;
    let live = true;
    void (async () => {
      const here = await db.getOptional<{ n: number }>(
        `SELECT count(*) AS n FROM message WHERE conversation_id = ?
           AND created_at >= (SELECT created_at FROM message WHERE id = ? AND conversation_id = ?)`,
        [conversationId, focusId, conversationId],
      );
      if (!live) return;
      if (here && here.n > 0) {
        setLimit((cur) => Math.max(cur, here.n + 20));
        return;
      }
      setJump('loading');
      let cursor = data[data.length - 1];
      try {
        for (let i = 0; i < JUMP_PAGES; i++) {
          const q = new URLSearchParams({ limit: '20', until_id: focusId });
          if (cursor) {
            q.set('before', cursor.created_at);
            q.set('before_id', cursor.id);
          }
          const res = await auth.apiGet<{ messages: HistoryMessage[]; has_more: boolean; reached?: boolean }>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages?${q}`);
          if (!live) return;
          const page = res.messages.map(fromServer);
          setOlder((cur) => [...cur, ...page]);
          setNoMoreOlder(!res.has_more);
          if (res.reached || !page.length) break;
          cursor = page[page.length - 1];
        }
        setJump('idle');
      } catch (e) {
        if (live) setJump(e instanceof ApiError && e.status === 404 ? 'gone' : 'offline');
      }
    })();
    return () => {
      live = false;
      seeking.current = null;
    };
  }, [focusId, goal, inData, messagesLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  const goTo = useCallback((id: string) => {
    jumped.current = null;
    seeking.current = null;
    setFromId(null);
    setGoal({ id });
  }, []);
  useEffect(() => setGoal(null), [linkedId]); // ein neuer Treffer der Suche geht vor

  const scrollTries = useRef(0);
  // Eine Umfrage ist oft höher als der Platz und wächst noch, wenn ihre Antworten geladen sind: Ihr Anfang mit der Frage
  // steht oben (`viewPosition` 1, die Liste ist umgedreht), bis jemand selbst rollt oder sie sich gesetzt hat
  const settling = useRef<{ id: string; until: number } | null>(null);
  const spot = (index: number, m: MessageRow | undefined) => ({ index, animated: false, ...(m?.poll_kind ? { viewPosition: 1, viewOffset: -8 } : { viewPosition: 0.5 }) });
  useEffect(() => {
    if (!focusId || !inData || jumped.current === focusId) return;
    jumped.current = focusId;
    scrollTries.current = 0;
    setJump('idle');
    // Bleibt hervorgehoben, solange die Unterhaltung offen ist: Wer aus der Suche kommt, soll die Stelle wiederfinden
    setFocused(focusId);
    let index = data.findIndex((m) => m.id === focusId);
    const target = data[index];
    settling.current = target.poll_kind ? { id: focusId, until: Date.now() + POLL_SETTLES_MS } : null;
    if (index > JUMP_FAR) {
      setFromId(data[index - JUMP_AFTER].id);
      index = JUMP_AFTER;
    }
    requestAnimationFrame(() => list.current?.scrollToIndex(spot(index, target)));
  }, [focusId, goal, inData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Aktionen stabil halten, damit memoisierte Zeilen nicht bei jedem Tippen neu gezeichnet werden
  const actions = useMemo<ItemActions>(() => {
    return {
      open: (id) => {
        if (Platform.OS !== 'web') Keyboard.dismiss();
        setPicker(id);
      },
      reveal: (id) => setShown((cur) => ({ ...cur, [id]: true })),
      react: (id, emoji, on) => {
        void setReaction(db, me, id, emoji, on);
      },
      reply: (m) => {
        setReply(m);
        if (typing.current.editing) endEdit();
        composer.current?.focus();
      },
      edit: (m) => {
        if (!typing.current.editing) parked.current = { draft: typing.current.draft, picked: typing.current.picked };
        setEditing(m);
        setReply(null);
        setDraft(m.body);
        composer.current?.focus();
      },
      copy: (m) => {
        const done = (failed: boolean) => {
          setCopied({ failed });
          if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(tr(failed ? 'chat.message.copyFailed' : 'chat.message.copied'));
        };
        copyToClipboard(m.body).then(() => done(false), () => done(true));
      },
      remove: (m) => void deleteMessage(db, me, m.id),
      removePreview: (m, url) => {
        setOlder((cur) => cur.map((x) => (x.id === m.id ? { ...x, link_preview: null } : x))); // nachgeladene liegen nicht in der Datenbank
        void removeLinkPreview(db, m.id, url);
      },
      readers: (m, at) => {
        setReadersOf({ id: m.id, at });
      },
      report: (m) => {
        setReporting({ type: 'message', id: m.id, authorId: m.author_id, authorName: m.display_name, label: tr('chat.message.reportOf', { name: m.display_name ?? tr('chat.message.unknown') }) });
      },
      block: (m, blocked) => {
        if (!m.author_id) return; // ein Plugin lässt sich nur melden
        if (blocked) void unblockMember(db, me, m.author_id);
        else
          setBlocking({
            memberId: m.author_id,
            name: m.display_name,
            target: { type: 'message', id: m.id, label: tr('chat.message.reportOf', { name: m.display_name ?? tr('chat.message.unknown') }) },
          });
      },
    };
  }, [db, me, tr, endEdit]);
  const ctx = useMemo<ItemCtx>(
    () => ({ me, t, canModerate: isAdmin && (conv?.kind === 'channel' || conv?.kind === 'topic'), canReply: !blockedReason, canVote, blockedIds, reported, actions, receipts, dm: conv?.kind === 'dm', origin }),
    [me, t, isAdmin, conv?.kind, blockedReason, canVote, blockedIds, reported, actions, receipts, origin],
  );

  // Lesebestätigung nur unter der letzten eigenen Nachricht, ältere über ihr Menü
  const lastMine = useMemo(() => (receipts ? visible.find((m) => m.author_id === me && !m.deleted_at && !m.system_type && m.pending === 0)?.id : undefined), [receipts, visible, me]);
  const lastReaders = useReaders(lastMine ?? null).readers;
  const renderItem = useCallback(
    ({ item: m, index }: { item: Msg; index: number }) => {
      const mine = m.author_id === me;
      // „Neu“-Trenner über der ältesten ungelesenen Nachricht anderer
      const snap = readSnapshot.current;
      const prev = visible[index + 1];
      const firstUnread = !!snap && !mine && !m.deleted_at && m.created_at > snap && (!prev || prev.created_at <= snap || prev.author_id === me);
      const sameDay = !!prev && localDate(prev.created_at) === localDate(m.created_at);
      // Aufeinanderfolgende Nachrichten derselben Person laufen zusammen (nur die erste zeigt Namen und Avatar)
      const grouped = sameDay && prev.author_id === m.author_id && prev.source_name === m.source_name && !prev.system_type && !m.system_type && !firstUnread;
      return (
        <MessageItem
          m={m}
          mine={mine}
          grouped={grouped}
          dayBreak={!sameDay}
          firstUnread={firstUnread}
          revealed={!!shown[m.id]}
          atts={attachmentsOf(m.id)}
          focused={focused === m.id}
          readers={lastMine === m.id && lastReaders?.names?.length ? lastReaders : null}
          ctx={ctx}
        />
      );
    },
    [visible, me, shown, ctx, attachmentsOf, focused, lastMine, lastReaders],
  );

  // Verschwindet die Nachricht oder wird sie gelöscht, geht ihr Menü mit
  const chosen = picker ? visible.find((m) => m.id === picker && !m.deleted_at) : undefined;
  const menuFor = (m: Msg): MessageMenuProps => {
    const mine = m.author_id === me;
    const sent = m.pending === 0;
    const shownText = m.moderation_state !== 'removed' && m.moderation_state !== 'hidden';
    const poll = !!m.poll_kind && shownText;
    const preview = shownText ? parseLinkPreview(m.link_preview, m.body) : null;
    const isBlocked = !!m.author_id && blockedIds.has(m.author_id);
    return {
      title: mine ? tr(poll ? 'chat.message.menuPollMine' : 'chat.message.menuMine') : tr(poll ? 'chat.message.menuPoll' : 'chat.message.reportOf', { name: m.display_name ?? tr('chat.message.unknown') }),
      excerpt: shownText ? plainText(m.body) : undefined,
      mine: new Set((JSON.parse(m.reactions || '[]') as { emoji: string; member_id: string }[]).filter((r) => r.member_id === me).map((r) => r.emoji)),
      onClose: () => setPicker(null),
      onReact: (emoji, on) => actions.react(m.id, emoji, on),
      onReply: ctx.canReply ? () => actions.reply(m) : undefined,
      onCopy: m.body.trim() && shownText ? () => actions.copy(m) : undefined,
      onReaders: mine && sent && ctx.receipts ? () => actions.readers(m) : undefined,
      onEdit: mine && sent && !poll ? () => actions.edit(m) : undefined,
      onRemovePreview: mine && sent && preview && !poll ? () => actions.removePreview(m, preview.url) : undefined,
      onDelete: (mine || ctx.canModerate) && sent ? () => actions.remove(m) : undefined,
      onReport: !mine && sent && !reported.has(m.id) ? () => actions.report(m) : undefined,
      onBlock: !mine && m.author_id && !isBlocked ? () => actions.block(m, false) : undefined,
      onUnblock: !mine && isBlocked ? () => actions.block(m, true) : undefined,
    };
  };

  return (
    <KeyboardSafe testID="channel" style={{ backgroundColor: t.bg }}>
      {!messagesLoading && data.length === 0 ? <EmptyState icon={MessageCircle} title={tr('chat.emptyThreadTitle')}>{blockedReason ? undefined : tr('chat.emptyThread')}</EmptyState> : null}
      {jump !== 'idle' ? (
        <Muted testID={`jump-${jump}`} style={{ textAlign: 'center', padding: 8 }}>
          {tr(`chat.jump.${jump}`)}
        </Muted>
      ) : null}
      {browsing ? <ChatImages key={conversationId} list={imageList} conversationId={conversationId} older={older} attachments={attachments} blocked={blockedIds} reported={reported} revealed={shown} goTo={goTo} /> : null}
      <ImageListContext.Provider value={imageList}>
        <BubbleRoom.Provider value={bubbleRoom(listWidth || windowWidth)}>
          <ReplyDragArea>
          <FlatList
            ref={list}
            onLayout={(e) => setListWidth(Math.round(e.nativeEvent.layout.width))}
            testID="messages"
            inverted
            ListHeaderComponent={
              fromId ? (
                <View style={{ alignItems: 'center', padding: 8 }}>
                  <Button
                    testID="jump-latest"
                    kind="secondary"
                    label={tr('chat.jump.latest')}
                    onPress={() => {
                      setFromId(null);
                      list.current?.scrollToOffset({ offset: 0, animated: false });
                    }}
                  />
                </View>
              ) : null
            }
            onScrollToIndexFailed={(info) => {
              // Zeilen unterschiedlicher Höhe: grob in die Nähe, zeichnen und messen lassen, dann erneut genau
              if (scrollTries.current++ >= SCROLL_TRIES) return;
              list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              setTimeout(() => list.current?.scrollToIndex(spot(info.index, visible[info.index])), SCROLL_RETRY_MS);
            }}
            onScrollBeginDrag={() => (settling.current = null)}
            onContentSizeChange={() => {
              const s = settling.current;
              if (!s || Date.now() > s.until) return;
              const index = visible.findIndex((m) => m.id === s.id);
              if (index >= 0) requestAnimationFrame(() => settling.current === s && list.current?.scrollToIndex(spot(index, visible[index])));
            }}
            data={visible}
            keyExtractor={(m) => m.id}
            contentContainerStyle={styles.list}
            // Android: Sonst schlösse der erste Tipp auf eine Nachricht nur die Tastatur
            keyboardShouldPersistTaps={Platform.OS === 'android' ? 'handled' : undefined}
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
          </ReplyDragArea>
        </BubbleRoom.Provider>
      </ImageListContext.Provider>
      {copied ? (
        // Ohne eigene Höhe: Der Hinweis liegt über dem Ende des Verlaufs und verschiebt nichts
        <View pointerEvents="none" style={styles.copied}>
          <View testID="chat-copied" accessibilityLiveRegion="polite" style={[styles.copiedPill, { backgroundColor: copied.failed ? t.danger : t.text }]}>
            <Text style={{ color: copied.failed ? readableOn(t.danger, t) : t.bg, fontSize: FS.sm, fontWeight: '700' }}>{tr(copied.failed ? 'chat.message.copyFailed' : 'chat.message.copied')}</Text>
          </View>
        </View>
      ) : null}
      {chosen ? <MessageMenu {...menuFor(chosen)} /> : null}
      {blocking ? <BlockDialog request={blocking} onClose={() => setBlocking(null)} /> : null}
      {readersOf ? <ReadersSheet messageId={readersOf.id} at={readersOf.at} onClose={() => setReadersOf(null)} /> : null}
      {reporting ? <ReportDialog target={reporting} onClose={() => setReporting(null)} /> : null}
      {blockedReason ? (
        <View style={[styles.note, { borderTopColor: t.divider }]}>
          <Muted testID="post-note" style={{ textAlign: 'center' }}>
            {blockedReason}
          </Muted>
          {rulesBlocked ? <Button testID="rules-open" kind="secondary" label={tr('chat.rulesOpen')} onPress={() => router.push('/profile/rules' as never)} /> : null}
        </View>
      ) : (
        <View onLayout={reserve} style={[styles.composerWrap, { borderTopColor: t.divider, backgroundColor: t.bg }]}>
          {reply || editing ? (
            // Antwort oder Bearbeiten: Marke im Akzent, darunter der zitierte Text (Entwurf Gruppenchat)
            <View style={styles.replyBar}>
              <View style={{ width: 3, alignSelf: 'stretch', borderRadius: 1, backgroundColor: accentText(t) }} />
              <View testID={editing ? 'edit-bar' : 'reply-bar'} style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: accentText(t), fontSize: FS.sm, fontWeight: '700' }}>
                  {editing ? tr('chat.composer.editing') : tr('chat.composer.replyToName', { name: reply?.display_name ?? '' })}
                </Text>
                {reply ? (
                  <Text numberOfLines={1} style={{ color: t.muted, fontSize: FS.sm }}>
                    {plainText(reply.body) || tr('chat.attachment')}
                  </Text>
                ) : null}
              </View>
              <Pressable
                testID="composer-cancel"
                accessibilityRole="button"
                accessibilityLabel={editing ? tr('chat.composer.cancelEdit') : tr('chat.composer.cancelReply')}
                onPress={() => (editing ? endEdit() : setReply(null))}
                style={({ pressed, ...st }) => [styles.squareBtn, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
              >
                <X size={18} color={t.muted} strokeWidth={2.2} />
              </Pressable>
            </View>
          ) : null}
          {uploads.notice || (!editing && uploads.items.length > 0) ? (
            <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
              <StagedList uploads={editing ? { ...uploads, items: [] } : uploads} testID="chat-staged" original maxHeight={Math.min(264, windowHeight * 0.23)} />
            </View>
          ) : null}
          {draftApp ? (
            <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
              <AppLinkCard link={draftApp} origin={origin} still />
            </View>
          ) : null}
          {options.length > 0 && mentionQuery !== null ? (
            <View testID="mention-options" style={[styles.options, { borderColor: t.border, backgroundColor: t.surface }]}>
              {options.map((o) => (
                <Pressable
                  key={o.id}
                  testID="mention-option"
                  accessibilityRole="button"
                  onPress={() => pickMention(o)}
                  style={({ pressed, ...st }) => [styles.option, (st as { focused?: boolean }).focused && focusRing(t), pressed && { backgroundColor: t.surface2 }]}
                >
                  <Avatar vivid name={o.display_name} color={o.avatar_color} size={28} icon={'plugin' in o ? Plug : undefined} />
                  <Text style={{ color: t.text, fontSize: FS.md }}>{o.id === '*' ? fmtTerms(tr('chat.composer.mentionAll'), g, terms) : o.display_name}</Text>
                  {'plugin' in o ? <Muted>{tr('chat.message.plugin')}</Muted> : null}
                </Pressable>
              ))}
            </View>
          ) : null}
          {formatting ? (
            <FormatBar formats={CHAT_FORMATS} onFormat={format} style={styles.formatBar} />
          ) : null}
          <View style={styles.composer} onLayout={(e) => setWide(e.nativeEvent.layout.width >= COMPOSER_WIDE)}>
            {!editing && ((attachOn && uploads.canPick) || folderOf) ? (
              // Wie AttachIconButton, aber als gerahmtes Quadrat neben der Eingabe (Entwurf „Startblock“)
              <Pressable
                testID="chat-attach"
                accessibilityRole="button"
                accessibilityLabel={tr('chat.composer.attach')}
                disabled={!folderOf && uploads.items.length >= ATTACH_LIMITS.message}
                onPress={() => (folderOf ? setPicking(true) : pickUpload())}
                style={({ pressed, ...st }) => [
                  styles.squareBtn,
                  styles.framed,
                  { borderColor: t.border },
                  (st as { focused?: boolean }).focused && focusRing(t),
                  pressed && { opacity: 0.7 },
                  !folderOf && uploads.items.length >= ATTACH_LIMITS.message && { opacity: 0.4 },
                ]}
              >
                <Paperclip size={20} color={t.text} strokeWidth={2} />
              </Pressable>
            ) : null}
            {pollButton ? (
              <Pressable
                testID="poll-new-btn"
                accessibilityRole="button"
                accessibilityLabel={tr('chat.composer.poll')}
                onPress={() => router.push(`/chats/poll?conv=${conversationId}${!conv && occurrenceId ? `&occ=${occurrenceId}` : ''}${!conv && rideChat ? `&ride=${rideChat}` : ''}` as never)}
                style={({ pressed, ...st }) => [styles.squareBtn, styles.framed, { borderColor: t.border }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
              >
                <ListChecks size={20} color={t.text} strokeWidth={2} />
              </Pressable>
            ) : null}
            {wide || !pollButton ? (
              <Pressable
                testID="format-toggle"
                accessibilityRole="button"
                accessibilityLabel={tr('chat.format.open')}
                accessibilityState={{ expanded: formatting }}
                aria-expanded={formatting}
                {...KEEP_FOCUS}
                onPress={() => setFormatting(!formatting)}
                style={({ pressed, ...st }) => [
                  styles.squareBtn,
                  styles.framed,
                  { borderColor: t.border },
                  formatting && { backgroundColor: t.surface2 },
                  (st as { focused?: boolean }).focused && focusRing(t),
                  pressed && { opacity: 0.7 },
                ]}
              >
                <LettersIcon size={22} color={t.text} strokeWidth={2} />
              </Pressable>
            ) : null}
            <TextInput
              ref={composer}
              testID="composer"
              value={draft}
              onChangeText={changeDraft}
              // Ohne multiline wirft der Browser Zeilenumbrüche beim Einfügen weg (<input> statt <textarea>)
              multiline
              maxFontSizeMultiplier={CONTROL_TEXT_MAX}
              {...ONE_ROW}
              onLayout={() => fitHeight(composer.current)}
              accessibilityLabel={tr('chat.composer.label')}
              placeholder={tr('chat.composer.placeholder')}
              placeholderTextColor={t.faint}
              onKeyPress={onComposerKey}
              onSelectionChange={(e) => (selection.current = e.nativeEvent.selection)}
              style={[styles.input, { color: t.text, backgroundColor: t.surface, borderColor: tooLong ? t.danger : t.border }, Platform.OS === 'ios' && draft === '' && { height: emptyHeight }]}
            />
            <Pressable
              testID="send"
              onPress={send}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel={editing ? tr('chat.composer.save') : tr('chat.composer.send')}
              accessibilityState={{ disabled: !canSend }}
              style={({ pressed, ...st }) => [
                styles.squareBtn,
                // Ohne Text grau wie jeder gesperrte Knopf, die Vereinsfarbe kommt erst mit der Aktion
                !canSend ? { backgroundColor: t.rail } : { backgroundColor: t.primary, opacity: pressed ? 0.8 : 1 },
                (st as { focused?: boolean }).focused && focusRing(t),
              ]}
            >
              <SendHorizontal size={20} color={canSend ? t.onPrimary : t.muted} strokeWidth={2.2} />
            </Pressable>
          </View>
          {refused ? (
            <Text testID="composer-refused" style={[styles.limit, { color: t.danger }]}>{refusedText}</Text>
          ) : length >= MESSAGE_WARN ? (
            <Text testID="composer-limit" style={[styles.limit, { color: tooLong ? t.danger : t.muted }]}>
              {tooLong ? tr('chat.composer.over', { n: num(length - MESSAGE_MAX), max: num(MESSAGE_MAX) }) : tr('chat.composer.left', { n: num(MESSAGE_MAX - length) })}
            </Text>
          ) : null}
          {/* Eigene Ansage je Zustand: der Zähler selbst würde Screenreader bei jedem Tastendruck unterbrechen */}
          <Text testID="composer-limit-status" accessibilityLiveRegion="polite" style={styles.srOnly}>
            {refused ? refusedText : tooLong ? tr('chat.composer.overLimit', { max: num(MESSAGE_MAX) }) : length >= MESSAGE_WARN ? tr('chat.composer.nearLimit', { max: num(MESSAGE_MAX) }) : ''}
          </Text>
        </View>
      )}
      {picking && folderOf ? (
        <FilePickSheet
          groups={[{ id: folderOf, name: conv?.rudel_name ?? '' }]}
          device={attachOn && uploads.canPick && uploads.items.length < ATTACH_LIMITS.message ? pickUpload : undefined}
          onClose={() => setPicking(false)}
          onPick={(f, url) => {
            setPicking(false);
            // Der Name steht mit im Text: So weiß auch jemand ohne Google-Konto, worum es geht
            setDraft((cur) => [cur.trimEnd(), f.name, url].filter(Boolean).join('\n'));
          }}
        />
      ) : null}
      {dragging ? (
        <View testID="drop-hint" pointerEvents="none" style={[StyleSheet.absoluteFill, styles.drop, { backgroundColor: t.bg, borderColor: accentText(t) }]}>
          <Paperclip size={28} color={accentText(t)} strokeWidth={2} />
          <Text style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>{tr('attachments.pick.drop')}</Text>
        </View>
      ) : null}
    </KeyboardSafe>
  );
}


const LIST_PAD = 12;
const BUBBLE_PAD = 12;
const BUBBLE_MAX = 0.8;
/** Platz für Bilder in einer Blase bei dieser Breite der Liste: ohne die Ränder der Liste, der Blase und ihren Rahmen */
const bubbleRoom = (list: number) => Math.floor((list - 2 * LIST_PAD) * BUBBLE_MAX) - 2 * BUBBLE_PAD - 2;

/** Web: Eine leere <textarea> hat sonst zwei Zeilen; `rows` kennt nur react-native-web. */
const ONE_ROW = Platform.OS === 'web' ? { rows: 1 } : {};

/** Web: Eine <textarea> wächst nicht mit dem Text (nativ schon); ab `maxHeight` scrollt sie. */
function fitHeight(input: RNTextInput | null) {
  if (Platform.OS !== 'web' || !input) return;
  const el = input as unknown as HTMLTextAreaElement;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

interface ItemActions {
  open: (id: string) => void;
  reveal: (id: string) => void;
  react: (id: string, emoji: string, on: boolean) => void;
  reply: (m: Msg) => void;
  edit: (m: Msg) => void;
  copy: (m: Msg) => void;
  remove: (m: Msg) => void;
  removePreview: (m: Msg, url: string) => void;
  block: (m: Msg, alreadyBlocked: boolean) => void;
  report: (m: Msg) => void;
  readers: (m: Msg, at?: Anchor) => void;
}

interface ItemCtx {
  me: string;
  t: Theme;
  canModerate: boolean;
  canReply: boolean;
  /** Adresse des eigenen Vereins, für Links dorthin */
  origin: string | null;
  /** Abstimmen in Umfragen: anders als Schreiben auch in Kanälen mit Schreibbeschränkung */
  canVote: boolean;
  blockedIds: Set<string>;
  /** Von mir gemeldet: für mich zugeklappt (F-CHAT-08 AK2) */
  reported: Set<string>;
  actions: ItemActions;
  /** Server und Verein bieten die Lesebestätigung an */
  receipts: boolean;
  dm: boolean;
}

interface ItemProps {
  m: Msg;
  mine: boolean;
  grouped: boolean;
  dayBreak: boolean;
  firstUnread: boolean;
  revealed: boolean;
  /** Anhänge der Nachricht (stabile Liste, solange sich der Inhalt nicht ändert) */
  atts?: AttachmentRow[];
  /** angesprungen aus der Suche: kurz hervorgehoben */
  focused: boolean;
  /** letzte eigene Nachricht, sobald jemand sie gelesen hat: Haken und Namen neben der Uhrzeit */
  readers: Readers | null;
  ctx: ItemCtx;
}

const WATCHED: (keyof Msg)[] = [
  'id', 'body', 'edited_at', 'deleted_at', 'deleted_by', 'pending', 'blocked', 'reactions', 'reply_to_id', 'reply_body',
  'reply_deleted_at', 'reply_gone', 'reply_author', 'reply_blocked', 'system_type', 'expires_at', 'mention_ids', 'moderation_state', 'display_name', 'source_name', 'avatar_color', 'created_at',
  'poll_kind', 'link_preview',
];

/**
 * Eine Zeile der Nachrichtenliste. Memoisiert: Der Sync liefert bei jeder Änderung neue Zeilenobjekte, gezeichnet wird
 * nur, was sich im Inhalt geändert hat (gemessen: das Neuzeichnen aller Zeilen war der größte Teil der Latenz im Chat).
 */
const MessageItem = memo(
  function MessageItem({ m, mine, grouped, dayBreak, firstUnread, revealed, atts, focused, readers, ctx }: ItemProps) {
    const { t, me, actions: a } = ctx;
    const { t: tr, locale } = useI18n();
    const onMine = mine;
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
    // Zugeklappt: blockiert, von mir gemeldet (AK2) oder ab 3 Meldungen bis zur Entscheidung (AK8)
    const reportedByMe = ctx.reported.has(m.id);
    const folded = foldedAs(m, { mine, blocked: !!m.blocked, reported: reportedByMe, revealed });
    if (folded === 'blocked') {
      return (
        <Pressable testID="blocked-message" onPress={() => a.reveal(m.id)} style={[styles.collapsed, { borderColor: t.border }]}>
          <Muted>{tr('chat.message.blocked')}</Muted>
        </Pressable>
      );
    }
    if (folded) {
      return (
        <Pressable testID="reported-message" onPress={() => a.reveal(m.id)} style={[styles.collapsed, { borderColor: t.border }]}>
          <Muted>{folded === 'reported' ? tr('chat.message.reportedMine') : tr('chat.message.underReview')}</Muted>
        </Pressable>
      );
    }
    const color = onMine ? t.onPrimary : t.text;
    const italic = { color, fontSize: FS.md, fontStyle: 'italic' as const };
    let removed = tr('chat.preview.deleted');
    if (m.moderation_state === 'removed') removed = tr('chat.message.removed');
    else if (m.deleted_by && m.deleted_by !== m.author_id) removed = tr('chat.message.deletedByMod');
    let quote = m.reply_body == null ? tr('chat.message.older') : plainText(m.reply_body);
    if (m.reply_deleted_at) quote = tr('chat.preview.deleted');
    else if (m.reply_gone) quote = tr('chat.message.gone');
    else if (m.reply_blocked) quote = tr('content.blockedMessage');
    else if (m.reply_body === '') quote = tr('chat.attachment');
    const preview = m.deleted_at || m.moderation_state === 'removed' || m.moderation_state === 'hidden' ? null : parseLinkPreview(m.link_preview, m.body);
    const card = preview?.held && !mine ? null : preview; // gemeldet: wie die Bilder der Nachricht
    const app = m.deleted_at || m.moderation_state === 'removed' || m.moderation_state === 'hidden' ? null : appLink(m.body, ctx.origin);
    // Drive und Meet erkennt die App selbst; eine Vorschau vom Server gibt nur den Titel dazu. Entfernt ist auch diese Karte weg
    const service = app || m.deleted_at || m.moderation_state === 'removed' || m.moderation_state === 'hidden' || (m.link_preview && !preview) ? null : firstServiceLink(m.body);
    const words = app ? withoutLink(m.body, app.url) : m.body;
    let body;
    if (m.deleted_at) {
      body = (
        <Text testID={m.moderation_state === 'removed' ? 'moderated-message' : undefined} style={italic}>
          {removed}
        </Text>
      );
    } else if (m.moderation_state === 'removed' || m.moderation_state === 'hidden') {
      body = <Text style={italic}>{tr('chat.message.hidden')}</Text>;
    } else if (!words.trim()) {
      body = null; // nur Anhänge oder Karte
    } else {
      const mentioned = parseIds(m.mention_ids).length > 0;
      const accent = onMine ? t.onPrimary : accentText(t);
      // Nur Text ohne Links kommt hier an: Ein „@“ in einer Adresse (Kartendienste, Profile) ist keine Erwähnung
      const renderText = (x: string) => {
        const tokens = mentioned ? (x.match(MENTION_TOKEN) ?? []) : [];
        if (!tokens.length) return x;
        return x.split(MENTION_TOKEN).map((p, j) => (
          <Text key={j}>
            {p}
            {tokens[j] ? <Text style={{ fontWeight: '700', color: accent, textDecorationLine: onMine ? 'underline' : 'none' }}>{tokens[j]}</Text> : null}
          </Text>
        ));
      };
      body = <MessageText body={words} color={color} accent={accent} codeBg={onMine ? 'rgba(255,255,255,0.18)' : t.surface2} renderText={renderText} />;
    }
    const poll = !!m.poll_kind && !m.deleted_at && m.moderation_state !== 'removed' && m.moderation_state !== 'hidden';
    const draggable = canDragReply(m, ctx.canReply);
    // Ziehen zum Antworten gibt es nur in der App; VoiceOver und TalkBack bieten es als Aktion an
    const replyAction =
      draggable && Platform.OS !== 'web'
        ? { accessibilityActions: [{ name: 'reply', label: tr('chat.message.reply') }], onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => e.nativeEvent.actionName === 'reply' && a.reply(m) }
        : null;
    const bubbleBg = mine ? t.primary : t.surface;
    // Erwähnt mich (oder @alle): Rahmen im Akzent und Hinweis am Namen (Entwurf Gruppenchat)
    const mentionsMe = !mine && !m.deleted_at && parseIds(m.mention_ids).some((x) => x === me || x === '*');
    // Ecke zur Person hin kleiner (Entwurf: 6 6 6 2 bzw. 6 6 2 6)
    const corner = mine ? { borderBottomRightRadius: 2 } : { borderBottomLeftRadius: 2 };
    const meta = (
      <Text style={{ color: t.muted, fontSize: FS.xs, fontVariant: ['tabular-nums'], paddingHorizontal: 2 }}>
        {fmtTime(m.created_at, dl)}
        {m.edited_at && !m.deleted_at ? tr('chat.message.edited') : ''}
        {m.pending > 0 ? tr('chat.message.sending') : ''}
      </Text>
    );
    return (
      <View testID={focused ? 'msg-focused' : undefined} style={[{ paddingTop: grouped ? 4 : 12 }, focused && { backgroundColor: t.chip, borderRadius: RADIUS }]}>
        {dayBreak ? (
          <View style={styles.dayBreak}>
            <Text style={{ color: t.muted, fontSize: FS.xs + 1 }}>{dayLabel(m.created_at, dl)}</Text>
          </View>
        ) : null}
        {firstUnread ? (
          <View testID="new-divider" style={styles.divider}>
            <View style={[styles.line, { backgroundColor: accentText(t) }]} />
            <Text style={{ color: accentText(t), fontWeight: '700', fontSize: FS.xs + 1 }}>{tr('chat.message.new')}</Text>
            <View style={[styles.line, { backgroundColor: accentText(t) }]} />
          </View>
        ) : null}
        <ReplyDragRow enabled={draggable} onReply={() => a.reply(m)}>
        <View testID="msg-row" style={[styles.msgRow, mine && { flexDirection: 'row-reverse' }]}>
          {!mine ? <View style={{ width: 32 }}>{grouped ? null : <Avatar vivid name={m.display_name} color={m.avatar_color} size={32} id={m.author_id} icon={m.source_name ? Plug : undefined} />}</View> : null}
          <View style={{ maxWidth: poll ? '92%' : `${BUBBLE_MAX * 100}%`, flexShrink: 1, gap: 3, alignItems: mine ? 'flex-end' : 'flex-start' }}>
            {!mine && (!grouped || mentionsMe) ? (
              <Text style={{ color: mentionsMe ? accentText(t) : t.text, fontWeight: '700', fontSize: FS.xs + 1, paddingHorizontal: 2 }}>
                {mentionsMe ? tr('chat.message.mentionsYou', { name: m.display_name ?? tr('chat.message.unknown') }) : m.display_name}
                {m.source_name ? <Text testID="msg-plugin" style={{ color: t.muted, fontWeight: '400' }}>{`  ${tr('chat.message.plugin')}`}</Text> : null}
              </Text>
            ) : null}
            {poll ? (
              // Umfrage (F-POLL-01 AK3): Abstimmen direkt in der Nachricht; Antworten, Reaktionen und Löschen wie sonst
              <>
                <PollCard pollId={m.id} readOnly={!ctx.canVote} />
                <Pressable
                  testID="message"
                  onPress={() => a.open(m.id)}
                  accessibilityRole="button"
                  accessibilityLabel={tr('chat.message.pollActions')}
                  {...replyAction}
                  style={({ pressed, ...st }) => [{ minHeight: 44, minWidth: 44, justifyContent: 'center' }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
                >
                  {meta}
                </Pressable>
              </>
            ) : (
              // Zeit und „bearbeitet“ unter der Blase, aber im selben Element: Tests und Screenreader lesen sie mit
              <Pressable
                testID="message"
                onLongPress={() => a.open(m.id)}
                onPress={() => a.open(m.id)}
                accessibilityRole="button"
                accessibilityHint={tr('chat.message.actions')}
                {...replyAction}
                style={({ pressed, ...st }) => [{ gap: 3, minWidth: 44, minHeight: 44, maxWidth: '100%', alignItems: mine ? 'flex-end' : 'flex-start', borderRadius: RADIUS }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.85 }]}
              >
                <View
                  style={[
                    styles.bubble,
                    { backgroundColor: bubbleBg },
                    !mine && !t.dark && { borderWidth: 1, borderColor: t.divider },
                    mentionsMe && { borderWidth: 1, borderColor: accentText(t) },
                    corner,
                  ]}
                >
                  {m.reply_to_id && !m.deleted_at ? (
                    <View
                      testID="reply-quote"
                      style={[styles.quote, { borderLeftColor: onMine ? t.onPrimary : accentText(t), backgroundColor: onMine ? 'rgba(255,255,255,0.18)' : t.surface2 }]}
                    >
                      {m.reply_author && !m.reply_blocked ? <Text style={{ color: onMine ? t.onPrimary : t.text, fontSize: FS.sm, fontWeight: '700' }}>{m.reply_author}</Text> : null}
                      <Text numberOfLines={2} style={{ color: onMine ? t.onPrimary : t.muted, fontSize: FS.sm }}>
                        {quote}
                      </Text>
                    </View>
                  ) : null}
                  {body}
                  {app ? <AppLinkCard link={app} origin={ctx.origin} /> : null}
                  {service && (!card || card.url === service.url) ? <ServiceLinkCard link={service} title={serviceTitle(card?.title)} /> : card ? <LinkCard messageId={m.id} preview={card} /> : null}
                  {atts?.length && showsAttachments(m) ? (
                    <AttachmentBlock rows={atts} compact testIDs={{ image: 'msg-image', file: 'msg-file', route: 'msg-route', video: 'msg-video' }} />
                  ) : null}
                </View>
                {readers ? null : meta}
              </Pressable>
            )}
            {readers ? (
              // Eigene Zeile statt in der Blase: Ein Knopf im Knopf ginge im Web nicht. Bei Umfragen steht die Zeit schon oben
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, maxWidth: '100%', zIndex: 1 }}>
                {poll ? null : <View style={{ minHeight: 18, justifyContent: 'center' }}>{meta}</View>}
                <ReceiptLine readers={readers} dm={ctx.dm} onOpen={(at) => a.readers(m, at)} />
              </View>
            ) : null}
            {counts.size > 0 ? (
              <Row style={{ flexWrap: 'wrap', gap: 6 }}>
                {[...counts.entries()].map(([emoji, c]) => (
                  <Pressable
                    key={emoji}
                    testID={`reaction-${emoji}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: c.mine }}
                    onPress={() => a.react(m.id, emoji, !c.mine)}
                    // Tippfläche 44 px hoch, sichtbar bleibt die kleine Marke (NF-A11Y-01)
                    style={({ pressed, ...st }) => [styles.reactionHit, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.8 }]}
                  >
                    <View style={[styles.reaction, { borderColor: c.mine ? accentText(t) : t.border, backgroundColor: c.mine ? t.chip : 'transparent' }]}>
                      <Text style={{ color: c.mine ? t.onChip : t.text, fontSize: FS.sm, fontWeight: '700' }}>
                        {emoji} {c.n}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </Row>
            ) : null}
          </View>
        </View>
        </ReplyDragRow>
      </View>
    );
  },
  (p, n) =>
    p.ctx === n.ctx && p.mine === n.mine && p.grouped === n.grouped && p.dayBreak === n.dayBreak && p.firstUnread === n.firstUnread &&
    p.revealed === n.revealed && p.atts === n.atts && p.focused === n.focused && p.readers === n.readers && WATCHED.every((k) => p.m[k] === n.m[k]),
);

const styles = StyleSheet.create({
  drop: { alignItems: 'center', justifyContent: 'center', gap: 8, margin: 8, borderWidth: 2, borderStyle: 'dashed', borderRadius: RADIUS, opacity: 0.94 },
  list: { paddingHorizontal: LIST_PAD, paddingVertical: 8 },
  msgRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  // maxWidth: Im Web ist die Blase sonst so breit wie ihr längstes Wort (langer Link) und verschiebt die ganze Liste
  bubble: { borderRadius: CARD_RADIUS, paddingVertical: 9, paddingHorizontal: BUBBLE_PAD, gap: 6, maxWidth: '100%' },
  quote: { borderLeftWidth: 3, paddingLeft: 8, paddingVertical: 4, paddingRight: 8, borderRadius: 4 },
  reactionHit: { minHeight: 44, minWidth: 44, justifyContent: 'center', borderRadius: RADIUS },
  reaction: { minHeight: 32, borderWidth: 1, borderRadius: RADIUS, paddingHorizontal: 8, justifyContent: 'center', alignItems: 'center' },
  copied: { height: 0, zIndex: 1, alignItems: 'center' },
  copiedPill: { position: 'absolute', bottom: 8, borderRadius: RADIUS, paddingHorizontal: 14, paddingVertical: 8 },
  composerWrap: { borderTopWidth: 1 },
  composer: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12, alignItems: 'flex-end' },
  // minWidth 0: ein Eingabefeld ist im Web sonst mindestens so breit wie sein Platzhalter (bei großer Schrift breiter als das Fenster)
  input: { flex: 1, minWidth: 0, minHeight: 44, borderWidth: 1, borderRadius: INPUT_RADIUS, paddingHorizontal: 12, paddingVertical: 10, fontSize: FS.md, lineHeight: 21, maxHeight: 6 * 21 + 22, textAlignVertical: 'center' },
  limit: { fontSize: FS.sm, textAlign: 'right', paddingHorizontal: 12, paddingBottom: 10, fontVariant: ['tabular-nums'] },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  squareBtn: { width: 44, height: 44, borderRadius: INPUT_RADIUS, alignItems: 'center', justifyContent: 'center' },
  framed: { borderWidth: 1 },
  replyBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 4, paddingTop: 6 },
  note: { alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, gap: 8, borderTopWidth: 1 },
  formatBar: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingHorizontal: 12, paddingTop: 8 },
  options: { marginHorizontal: 12, marginTop: 8, borderWidth: 1, borderRadius: CARD_RADIUS, overflow: 'hidden' },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, minHeight: 44 },
  divider: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  dayBreak: { alignItems: 'center', paddingVertical: 8 },
  line: { flex: 1, height: 1 },
  collapsed: { borderWidth: 1, borderRadius: RADIUS, padding: 10, alignSelf: 'center' },
});
