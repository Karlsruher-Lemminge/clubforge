/**
 * Eine Unterhaltung (Entwurf „Startblock“: A-Chat, A-Gruppenchat): Kopf mit Zurück, Quadrat, Titel und Art bzw.
 * Beteiligten, darunter der Chat. Das Menü öffnet die Details (A-Chat-Details) über dem Chat statt auf einer eigenen
 * Seite: Verlauf und Eingabe bleiben dabei sichtbar, Änderungen wie selbstlöschende Nachrichten zeigen sich sofort.
 */
import {
  addParticipants,
  canArchiveChat,
  cap,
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
  LIVE_KINDS,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import { useArchiveChat } from '../../src/archive-chat';
import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type ConversationRow, useConversation, useMemberNames, useMemberSearch, useMyBlocks, useProfile, useRudel } from '../../src/data';
import { useGroupTone } from '../../src/group-tones';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { useBackTarget } from '../../src/ui/back';
import { Chat, conversationTitle, DateSquare } from '../../src/ui/chat';
import { FS } from '../../src/ui/fonts';
import { useLive } from '../../src/live-location';
import { LiveArea, ShareLocationSheet } from '../../src/ui/live-location';
import { ChevronDown, ChevronLeft, ChevronRight, MapPin, MoreHorizontal, Newspaper, Plus, Timer, X } from '../../src/ui/icons';
import { BlockDialog } from '../../src/ui/block';
import { GroupAvatar } from '../../src/ui/group-icon';
import { Avatar, Body, Button, CHROME_TEXT_MAX, HeaderSync, IconButton, KEYBOARD_SCROLL, Muted, Row, Segmented, Text, TextField, TextInput } from '../../src/ui/kit';
import { CHAT_OPENED, useStored } from '../../src/ui/remember';
import { focusRing, FONT, headerBg, PatchTheme, RADIUS, usePaperPatch, useChoiceLook, useTheme } from '../../src/ui/theme';

const ids = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};

const NOTIFY_LEVELS: NotifyLevelChoice[] = ['default', 'all', 'mentions', 'muted'];
/** Höchstzahl Beteiligter einer Unterhaltung mit mehreren (F-CHAT-06) */
const MAX_PEOPLE = 10;

interface ConversationParams {
  id: string;
  occ?: string;
  ride?: string;
  news?: string;
  m?: string;
}

export default function Conversation() {
  const p = useLocalSearchParams() as unknown as ConversationParams;
  // Für „zuletzt gelesen“ beim nächsten Öffnen der Chats (chats/index.tsx)
  const [, setOpened] = useStored<string>(CHAT_OPENED);
  useEffect(() => setOpened(p.id), [p.id, setOpened]);
  return <ConversationPage {...p} />;
}

/** Eine Unterhaltung als Seite. `resting`: steht nur da, weil am Rechner nichts gewählt ist (ohne Zurück, nichts gilt als gelesen). */
export function ConversationPage({ id, occ, ride, news, m, resting }: ConversationParams & { resting?: boolean }) {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const me = useMe();
  const sync = useContext(HeaderSync);
  const { conversation: c } = useConversation(id);
  const { rudel } = useRudel(c?.rudel_id ?? '');
  const [menu, setMenu] = useState(false);
  // Live-Standort nur in Termin-, Fahrt- und Direktchats; der Terminchat entsteht notfalls mit dem Teilen
  const live = useLive(id, c ? LIVE_KINDS.includes(c.kind) : !!(occ || ride), c?.occurrence_id ?? occ, ride);
  const [sharing, setSharing] = useState(false);
  const toggleMenu = () => {
    // Mit offener Tastatur bleibt am Handy kein Platz: Details und Eingabe lägen übereinander
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setMenu(!menu);
  };
  // Aufgeklappte Abschnitte im Elternteil: verschwindet die Zeile kurz beim Sync, bleiben sie offen
  const [folds, setFolds] = useState<Folds>({ ttl: false, people: false, leave: false });
  const people = ids(c?.participant_ids ?? null);
  const names = useMemberNames(people);
  const group = c?.kind === 'dm' && people.length > 2;
  const other = c?.kind === 'dm' && people.length === 2 ? people.find((p) => p !== me) : undefined;

  const ttl = ttlDays(c?.message_ttl);
  const eventChat = fmtTerms(tr('chat.eventChat'), g, terms);
  // Termin- und Fahrt-Chats: das Datum steht im Quadrat daneben, der Titel nennt nur den Termin
  const title = c && c.kind === 'event' && c.event_start
    ? (c.event_title ?? cap(terms.event.one))
    : c && c.kind === 'ride' && c.event_start
      ? tr('chat.kind.rideTitle', { event: c.event_title ?? terms.event.one })
      : c ? conversationTitle(c, tr, terms, locale) : occ ? eventChat : ride ? tr('chat.rideChat') : news ? tr('chat.comments') : tr('chat.conversation');
  const back = () => (resting !== undefined ? undefined : router.canGoBack() ? router.back() : router.replace('/chats'));
  const others = names.data.filter((n) => n.id !== me);

  const kindText = !c
    ? news ? tr('chat.meta.newsComments') : ''
    : c.kind === 'topic'
      ? tr('chat.meta.topicIn', { topic: terms.topic.one, name: c.rudel_name ?? g.one })
      : c.kind === 'channel'
        ? rudel ? `${fmtTerms(tr('chat.meta.channelOf'), g, terms)}, ${fmtTerms(tr('chat.meta.members', { count: rudel.member_count }), g, terms)}` : fmtTerms(tr('chat.meta.channelOf'), g, terms)
        : c.kind === 'event'
          ? eventChat
          : c.kind === 'ride'
            ? c.ride_people ? tr('chat.meta.ridePeople', { count: c.ride_people }) : tr('chat.meta.ride')
            : c.kind === 'dm'
              ? group
                ? others.length ? (people.includes(me) ? tr('chat.meta.withYou', { names: others.map((n) => n.display_name).join(', ') }) : others.map((n) => n.display_name).join(', ')) : tr('chat.meta.people', { count: people.length })
                : tr('chat.filters.dm')
              : c.kind === 'news'
                ? tr('chat.meta.newsComments')
                : '';
  const meta = [kindText, c?.locked ? tr('chat.meta.locked') : '', c?.admins_only_post ? tr('chat.meta.adminsOnly') : ''].filter(Boolean).join(', ');

  // Kopf auf dem Seitenhintergrund wie jede Unterseite (NavyHeader, `usePaperPatch`)
  const paper = usePaperPatch();
  const h = paper ? ({ ...t, ...paper } as typeof t) : t;
  // Quadrat links im Kopf wie in der Chat-Liste: Gruppe in ihrer Farbe, Termin als Datum, Personen mit Bild
  let mark: ReactNode = null;
  if (c?.kind === 'channel' || c?.kind === 'topic') mark = <GroupAvatar id={c.rudel_id} name={c.rudel_name ?? title} color={tone(c.rudel_id, rudel?.color) ?? t.primary} size={40} />;
  else if ((c?.kind === 'event' || c?.kind === 'ride') && c.event_start) mark = <DateSquare iso={c.event_start} size={40} onNavy />;
  else if (c?.kind === 'news') mark = <Avatar icon={Newspaper} size={40} />;
  else if (other) mark = <Avatar name={title} id={other} color={c?.dm_color} size={40} />;
  else if (group) {
    mark = (
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 46, height: 40 }}>
        {others.slice(0, 3).map((n, i) => (
          <View key={n.id} style={{ position: 'absolute', left: [0, 18, 9][i], top: [0, 4, 14][i], borderWidth: 2, borderColor: headerBg(h), borderRadius: RADIUS }}>
            <Avatar name={n.display_name} size={24} />
          </View>
        ))}
      </View>
    );
  }

  const identity = (
    <Pressable
      testID="conversation-head"
      onPress={c ? toggleMenu : undefined}
      disabled={!c}
      accessibilityRole={c ? 'button' : undefined}
      accessibilityLabel={c ? tr('chat.details.open') : undefined}
      style={({ pressed, ...st }) => [{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, minHeight: 44 }, (st as { focused?: boolean }).focused && focusRing(h, !paper), pressed && { opacity: 0.8 }]}
    >
      {mark}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text accessibilityRole="header" numberOfLines={2} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.lg + 1, lineHeight: 22, fontWeight: '700', color: h.onNavy }}>
          {title}
        </Text>
        <Text testID="conversation-meta" numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm, color: h.mutedOnNavy }}>
          {meta}
        </Text>
        {ttl ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Timer size={14} color={h.mutedOnNavy} strokeWidth={2} />
            <Text testID="ttl-badge" style={{ fontSize: FS.sm, color: h.mutedOnNavy }}>
              {ttlLabel(ttl, locale)}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
  // Ohne eigene Adresse gibt es kein Zurück: links steht die Liste
  useBackTarget(resting !== undefined ? undefined : back);
  const backButton = resting !== undefined ? <View style={{ width: 8 }} /> : <IconButton testID="back" icon={ChevronLeft} label={tr('common.back')} onPress={back} onNavy size={24} />;
  const menuButton = c ? <IconButton testID="chat-menu" icon={MoreHorizontal} label={tr('chat.menu.more')} onNavy active={menu} onPress={toggleMenu} /> : null;

  return (
    <View testID="conversation-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <PatchTheme patch={paper}>
      <View style={{ backgroundColor: headerBg(h), borderBottomWidth: 1, borderBottomColor: t.divider }}>
        <View style={{ width: '100%', maxWidth: 960, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 4, paddingRight: 8, paddingVertical: 8 }}>
          {backButton}
          {identity}
          {live && !live.mine ? <IconButton testID="live-share" icon={MapPin} label={tr('chat.live.share')} onNavy onPress={() => setSharing(true)} /> : null}
          {menuButton}
          {sync}
        </View>
      </View>
      </PatchTheme>
      {menu && c ? <Details c={c} title={title} people={people} group={group} other={other} folds={folds} setFolds={setFolds} onClose={() => setMenu(false)} onLeave={back} /> : null}
      {live ? <LiveArea live={live} onShare={() => setSharing(true)} /> : null}
      {live && sharing ? <ShareLocationSheet live={live} onClose={() => setSharing(false)} /> : null}
      <Chat conversationId={id} occurrenceId={occ} rideId={ride} newsPostId={news} focusId={m} resting={resting} />
    </View>
  );
}

interface Folds {
  ttl: boolean;
  people: boolean;
  /** „Verlassen“ einmal getippt, wartet auf die Bestätigung */
  leave: boolean;
}

/** Überschrift eines Abschnitts der Details (Entwurf: klein, gedämpft). */
function Heading({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '500', color: t.muted }}>
      {children}
    </Text>
  );
}

/** Aufklappbarer Abschnitt: Überschrift mit aktuellem Wert, Inhalt erst auf Tipp (hält die Details über dem Chat kurz). */
function Fold({ testID, title, value, open, onToggle, children }: { testID: string; title: string; value?: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const t = useTheme();
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        testID={testID}
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
        style={({ pressed, ...st }) => [{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.8 }]}
      >
        <View style={{ flex: 1 }}>
          <Heading>{title}</Heading>
        </View>
        {value ? <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>{value}</Text> : null}
        <Icon size={18} color={t.muted} strokeWidth={2.2} />
      </Pressable>
      {open ? children : null}
    </View>
  );
}

/**
 * Details zur Unterhaltung (A-Chat-Details): Name (Unterhaltung mit mehreren), Benachrichtigungen, selbstlöschende
 * Nachrichten, Beteiligte, Moderation des Themas, Archivieren, Blockieren und Verlassen. Nur, was es schon gab.
 */
function Details({
  c,
  title,
  people,
  group,
  other,
  folds,
  setFolds,
  onClose,
  onLeave,
}: {
  c: ConversationRow;
  title: string;
  people: string[];
  group: boolean;
  other?: string;
  folds: Folds;
  setFolds: (f: Folds) => void;
  onClose: () => void;
  onLeave: () => void;
}) {
  const t = useTheme();
  const choiceLook = useChoiceLook();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const archive = useArchiveChat();
  const { height } = useWindowDimensions();
  const blocks = useMyBlocks();
  const iBlocked = !!other && blocks.data.some((b) => b.member_id === other);
  const armed = folds.leave;
  const [blocking, setBlocking] = useState(false);
  const otherName = useProfile(other ?? '').row?.display_name ?? null;
  const ttl = ttlDays(c.message_ttl);
  const level = (c.notify_level ?? 'default') as NotifyLevelChoice;
  const member = people.includes(me);
  const moderator = c.kind === 'topic' && (c.my_role === 'admin' || !!c.club_admin);

  // Die Fläche ist niedrig: Was in ihr aufklappt und bestätigt werden will, kommt ins Bild, statt darunter zu verschwinden
  const scroll = useRef<ScrollView>(null);
  const top = useRef(0);
  const frame = useRef<View>(null);
  const reveal = (node: View | null) =>
    frame.current?.measureInWindow((_x, y, _w, h) =>
      node?.measureInWindow((_nx, ny, _nw, nh) => {
        const move = Math.min(ny + nh + 12 - (y + h), ny - 12 - y);
        if (move > 0) scroll.current?.scrollTo({ y: top.current + move, animated: true });
      }),
    );

  return (
    <View ref={frame} collapsable={false}>
      <ScrollView
        ref={scroll}
        onScroll={(e) => (top.current = e.nativeEvent.contentOffset.y)}
        scrollEventThrottle={32}
        testID="chat-details"
        style={{ maxHeight: Math.round(height * 0.6), flexGrow: 0, backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.divider }}
        contentContainerStyle={{ width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 20, gap: 22 }}
        {...KEYBOARD_SCROLL}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text accessibilityRole="header" style={[FONT.title, { flex: 1, fontSize: FS.xl + 2, lineHeight: 30, color: t.text }]}>
            {tr('chat.details.title')}
          </Text>
          <IconButton testID="chat-details-close" icon={X} label={tr('chat.details.close')} onPress={onClose} />
        </View>
        {blocking && other ? (
          <BlockDialog
            request={{ memberId: other, name: otherName, target: { type: 'member_profile', id: other, label: tr('directory.reportLabel', { name: otherName ?? tr('moderation.unknown') }) } }}
            onClose={() => setBlocking(false)}
          />
        ) : null}

        {group && member ? <GroupName key={c.id} conversationId={c.id} subject={c.subject} /> : null}

        <View testID="chat-notify" style={{ gap: 8 }}>
          <Heading>{tr('nav.notifications')}</Heading>
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {NOTIFY_LEVELS.map((choice) => {
              const on = level === choice;
              const look = choiceLook(on);
              return (
                <Pressable
                  key={choice}
                  testID={`chat-level-${choice}`}
                  onPress={() => void setNotifyLevel(db, me, c.id, choice === 'default' ? null : choice)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  style={({ pressed, ...st }) => [
                    { flexGrow: 1, flexBasis: '45%', minHeight: 60, borderRadius: RADIUS, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, justifyContent: 'center', gap: 1 },
                    look.box,
                    (st as { focused?: boolean }).focused && focusRing(t),
                    pressed && { opacity: 0.85 },
                  ]}
                >
                  <Text style={{ fontSize: FS.md, fontWeight: look.weight === '400' ? '700' : look.weight, color: look.ink }}>{tr(`chat.notify.${choice}`)}</Text>
                  <Text style={{ fontSize: FS.xs + 1, color: choiceLook(on, t.muted).ink }}>{tr(`chat.notifyHelp.${choice}`)}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {c.may_set_ttl ? (
          <Fold testID="chat-ttl" title={tr('chat.menu.ttl')} value={ttl ? ttlLabel(ttl, locale) : tr('chat.menu.off')} open={folds.ttl} onToggle={() => setFolds({ ...folds, ttl: !folds.ttl })}>
            <TtlPanel conversationId={c.id} current={ttl} onAsk={reveal} />
          </Fold>
        ) : null}

        {group ? (
          <Fold testID="chat-people" title={tr('chat.peoplePanel.title', { count: people.length, max: MAX_PEOPLE })} open={folds.people} onToggle={() => setFolds({ ...folds, people: !folds.people })}>
            <People conversationId={c.id} people={people} me={me} canAdd={member} />
          </Fold>
        ) : null}

        {moderator ? (
          <View style={{ gap: 8 }}>
            <Heading>{tr('chat.details.moderation')}</Heading>
            <Row style={{ flexWrap: 'wrap', gap: 6 }}>
              <Button testID="topic-lock" kind="secondary" label={tr(c.locked ? 'chat.menu.unlockTopic' : 'chat.menu.lockTopic', { topic: terms.topic.one })} onPress={() => void updateConversation(db, { conversation_id: c.id, locked: !c.locked })} />
              <Button
                testID="topic-admins-only"
                kind="secondary"
                label={c.admins_only_post ? tr('chat.menu.everyoneWrites') : tr('chat.menu.adminsWrite')}
                onPress={() => void updateConversation(db, { conversation_id: c.id, admins_only_post: !c.admins_only_post })}
              />
            </Row>
          </View>
        ) : null}

        <View style={{ gap: 8 }}>
          {canArchiveChat(c) ? (
            <>
              <Button
                testID={c.archived ? 'chat-unarchive' : 'chat-archive'}
                kind="secondary"
                label={tr(c.archived ? 'chat.menu.unarchive' : 'chat.menu.archive')}
                style={{ minHeight: 52 }}
                onPress={() => {
                  archive(c.id, title, !c.archived);
                  if (!c.archived) onLeave(); // zurückgeholt bleibt sie offen
                }}
              />
              <Muted>{tr(c.archived ? 'chat.menu.unarchiveHelp' : 'chat.menu.archiveHelp')}</Muted>
            </>
          ) : null}
          {other ? (
            <Button
              testID="chat-block"
              kind="secondary"
              color={iBlocked ? undefined : t.danger}
              label={iBlocked ? tr('chat.menu.unblock') : tr('chat.menu.block')}
              style={{ minHeight: 52, marginTop: 8 }}
              onPress={() => (iBlocked ? void unblockMember(db, me, other) : setBlocking(true))}
            />
          ) : null}
          {group && member ? (
            <>
              {/* Verlassen fragt einmal nach (F-CHAT-06 AK2): erst Rahmen, dann gefüllt in der Signalfarbe */}
              <Button
                testID="chat-leave"
                kind={armed ? 'primary' : 'secondary'}
                color={t.signal}
                label={armed ? tr('chat.peoplePanel.confirmLeave') : tr('chat.peoplePanel.leave')}
                style={{ minHeight: 52, marginTop: 8 }}
                onPress={() => {
                  if (!armed) return setFolds({ ...folds, leave: true });
                  void leaveConversation(db, c.id);
                  router.replace('/chats');
                }}
              />
              {armed ? <Text style={{ fontSize: FS.sm, color: t.signal }}>{tr('chat.peoplePanel.leaveHint')}</Text> : null}
            </>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

/** Name einer Unterhaltung mit mehreren: jede beteiligte Person darf ihn ändern (Server: `conversation.update`). */
function GroupName({ conversationId, subject }: { conversationId: string; subject: string | null }) {
  const db = usePowerSync();
  const { t: tr } = useI18n();
  const [name, setName] = useState(subject ?? '');
  const changed = name.trim().length > 0 && name.trim() !== (subject ?? '');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
      <View style={{ flex: 1 }}>
        <TextField testID="chat-name" label={tr('chat.details.name')} value={name} onChangeText={setName} placeholder={tr('chat.new.titlePlaceholder')} />
      </View>
      {changed ? <Button testID="chat-name-save" label={tr('common.save')} style={{ minHeight: 48 }} onPress={() => void updateConversation(db, { conversation_id: conversationId, subject: name.trim() })} /> : null}
    </View>
  );
}

/**
 * Selbstlöschende Nachrichten einstellen (F-CHAT-09): online-only, der Server prüft die Berechtigung. Beim Einschalten
 * erst der Hinweis auf die Grenzen (AK7), dann die Bestätigung; Ausschalten gilt sofort.
 */
function TtlPanel({ conversationId, current, onAsk }: { conversationId: string; current: number | null; onAsk: (hint: View | null) => void }) {
  const { auth } = useSession();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const hint = useRef<View>(null);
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
      <Row style={{ flexWrap: 'wrap', gap: 6 }}>
        <Segmented
          label={tr('chat.menu.ttl')}
          value={String(choice ?? current ?? 'off')}
          onChange={(k) => {
            if (busy) return;
            const d = TTL_DAYS.find((x) => String(x) === k) ?? null;
            if (d === null) void apply(null);
            setChoice(d === current ? null : d);
          }}
          options={[{ key: 'off', label: tr('chat.menu.off'), testID: 'ttl-off' }, ...TTL_DAYS.map((d) => ({ key: String(d), label: ttlLabel(d, locale), testID: `ttl-${d}` }))]}
        />
      </Row>
      <Muted>{tr('chat.ttl.hint')}</Muted>
      {choice ? (
        <View ref={hint} collapsable={false} testID="ttl-hint" onLayout={() => onAsk(hint.current)} style={{ gap: 10, borderWidth: 1, borderRadius: RADIUS, paddingHorizontal: 14, paddingVertical: 12, borderColor: t.signal }}>
          <Body>{tr('chat.ttl.warning')}</Body>
          <Row style={{ flexWrap: 'wrap', gap: 8 }}>
            <Button testID="ttl-confirm" label={tr('chat.ttl.confirm', { label: ttlLabel(choice, locale) })} disabled={busy} style={{ flexGrow: 1 }} onPress={() => void apply(choice)} />
            <Button testID="ttl-cancel" kind="secondary" label={tr('common.cancel')} disabled={busy} onPress={() => setChoice(null)} />
          </Row>
        </View>
      ) : null}
      {error ? <Muted testID="ttl-error" style={{ color: t.danger }}>{error}</Muted> : null}
    </View>
  );
}

/** Unterhaltung mit mehreren: Beteiligte mit Weg zum Profil, Personen hinzufügen (F-CHAT-06 AK2). */
function People({ conversationId, people, me, canAdd }: { conversationId: string; people: string[]; me: string; canAdd: boolean }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const names = useMemberNames(people);
  const [search, setSearch] = useState('');
  const found = useMemberSearch(search.trim());
  const sharesHistory = dmHistoryForNew(useClubConfig());
  return (
    <View testID="chat-people-panel" style={{ gap: 0 }}>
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
        const row = { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, borderBottomWidth: 1, borderBottomColor: t.divider } as const;
        return self ? (
          <View key={n.id} style={row}>
            {body}
          </View>
        ) : (
          <Pressable
            key={n.id}
            testID={`people-${n.id}`}
            onPress={() => router.push(`/verzeichnis/${n.id}`)}
            accessibilityRole="button"
            accessibilityLabel={tr('chat.peoplePanel.profileOf', { name: n.display_name })}
            style={({ pressed, ...st }) => [row, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.8 }]}
          >
            {body}
            <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
          </Pressable>
        );
      })}
      {canAdd && people.length < MAX_PEOPLE ? (
        <View style={{ gap: 8, marginTop: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border }}>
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

