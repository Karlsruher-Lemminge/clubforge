/**
 * Eine Unterhaltung (Entwurf „Startblock“: A-Chat, A-Gruppenchat): Kopf mit Zurück, Quadrat, Titel und Art bzw.
 * Beteiligten, darunter der Chat. Das Menü und der Kopf öffnen die Details als Blatt von unten (`ChatDetails`).
 */
import { cap, fmtTerms, LIVE_KINDS, stableId, ttlDays, ttlLabel } from '@clubforge/core';
import { useQuery, useStatus } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useConversation, useMemberNames, useRudel } from '../../src/data';
import { useGroupTone } from '../../src/group-tones';
import { useI18n } from '../../src/i18n';
import { useLive } from '../../src/live-location';
import { useMe } from '../../src/session';
import { useBackTarget } from '../../src/ui/back';
import { ChannelBar, ChannelFrame } from '../../src/ui/channel-bar';
import { Chat, conversationTitle, DateSquare } from '../../src/ui/chat';
import { ChatDetails, type DetailsView } from '../../src/ui/chat-details';
import { FS } from '../../src/ui/fonts';
import { GroupAvatar } from '../../src/ui/group-icon';
import { ChevronLeft, Hash, Lock, MapPin, MessageCircle, MoreHorizontal, Newspaper, Timer } from '../../src/ui/icons';
import { Avatar, CHROME_TEXT_MAX, EmptyState, HeaderSync, IconButton, Loading, NavyHeader, Text } from '../../src/ui/kit';
import { useFirstSync } from '../../src/ui/list-placeholders';
import { LiveArea, ShareLocationSheet } from '../../src/ui/live-location';
import { CHAT_OPENED, useStored } from '../../src/ui/remember';
import { focusRing, headerBg, PatchTheme, usePaperPatch, useTheme } from '../../src/ui/theme';
import { RudelView } from '../groups/[id]';

const ids = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};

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

/**
 * Eine Unterhaltung als Seite; der Kanal einer Gruppe ist die Gruppenseite, dieselbe wie unter „Verein“. `resting`: steht nur
 * da, weil am Rechner nichts gewählt ist (ohne Zurück, nichts gilt als gelesen).
 */
export function ConversationPage(p: ConversationParams & { resting?: boolean }) {
  const t = useTheme();
  const { conversation: c, isLoading } = useConversation(p.id);
  // Erst wissen, was es ist: sonst stünde kurz der Kopf einer Unterhaltung über dem Kanal und der Chat finge zweimal an
  const unknown = !(p.occ || p.ride || p.news) && (isLoading || (!!c && c.id !== p.id));
  // War sie einmal da, bleibt sie stehen: Beim Sync verschwindet die Zeile manchmal kurz
  const had = useRef('');
  if (c?.id === p.id) had.current = p.id;
  if (!unknown && !c && !(p.occ || p.ride || p.news) && had.current !== p.id) return <Missing key={p.id} id={p.id} />;
  if (!unknown && !(c?.kind === 'channel' && c.rudel_id)) return <Talk {...p} />;
  return (
    <View testID={unknown ? undefined : 'conversation-page'} style={{ flex: 1, backgroundColor: t.bg }}>
      {unknown || !c?.rudel_id ? null : <RudelView key={`${c.rudel_id}:${p.m ?? ''}`} id={c.rudel_id} home="/chats" focusId={p.m} resting={p.resting} />}
    </View>
  );
}

/** So lange darf eine neue Unterhaltung nach einem Tipp auf die Mitteilung noch über den Sync kommen. */
const ARRIVES_MS = 5000;

/** Nicht auf dem Gerät, etwa der Kanal einer Gruppe ohne Mitgliedschaft per Link: kein leerer Chat, in dem Geschriebenes verschwände. */
function Missing({ id }: { id: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const M = useAllTerms().member;
  const me = useMe();
  const first = useFirstSync();
  const { connected, connecting } = useStatus();
  const { data, isLoading } = useQuery<{ id: string; name: string; mine: number }>(
    'SELECT r.id, r.name, EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = r.id AND rm.member_id = ?) AS mine FROM rudel r',
    [me],
  );
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), ARRIVES_MS);
    return () => clearTimeout(timer);
  }, []);
  // Die ID des Kanals folgt aus der Gruppe (server/clubforge/rudel.py)
  const own = data.find((r) => stableId('channel', r.id) === id);
  const group = own && !own.mine ? own : undefined;
  const waiting = isLoading || first || (!group && !waited && (connected || connecting));
  return (
    <View testID="conversation-missing" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader title={own?.name ?? tr('chat.conversation')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/chats'))} />
      {waiting ? (
        <Loading label={tr('common.loading')} />
      ) : group ? (
        <EmptyState icon={Lock} title={tr('chat.missing.membersTitle', { members: M.other })} action={{ label: fmtTerms(tr('chat.missing.openGroup'), g), onPress: () => router.replace(`/groups/${group.id}`), testID: 'missing-group' }}>
          {fmtTerms(tr('chat.missing.join'), g)}
        </EmptyState>
      ) : (
        <EmptyState icon={MessageCircle} title={tr('chat.missing.title')} action={{ label: tr('chat.missing.toChats'), onPress: () => router.replace('/chats'), testID: 'missing-chats' }}>
          {tr('chat.missing.text')}
        </EmptyState>
      )}
    </View>
  );
}

function Talk({ id, occ, ride, news, m, resting }: ConversationParams & { resting?: boolean }) {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const me = useMe();
  const sync = useContext(HeaderSync);
  const { conversation: c } = useConversation(id);
  const { rudel } = useRudel(c?.rudel_id ?? '');
  // Offene Ansicht der Details im Elternteil: verschwindet die Zeile kurz beim Sync, bleibt sie stehen
  const [details, setDetails] = useState<DetailsView | null>(null);
  // Live-Standort nur in Termin-, Fahrt- und Direktchats; der Terminchat entsteht notfalls mit dem Teilen
  const live = useLive(id, c ? LIVE_KINDS.includes(c.kind) : !!(occ || ride), c?.occurrence_id ?? occ, ride);
  const [sharing, setSharing] = useState(false);
  const openDetails = () => {
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setDetails('main');
  };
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
      ? cap(terms.topic.one)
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
  // Quadrat links im Kopf wie in der Chat-Liste: Thema in der Farbe seiner Gruppe, Termin als Datum, Personen mit Bild
  const groupColor = tone(c?.rudel_id ?? null, rudel?.color) ?? t.primary;
  let mark: ReactNode = null;
  if (c?.kind === 'topic') mark = <Avatar icon={Hash} color={groupColor} size={40} />;
  else if ((c?.kind === 'event' || c?.kind === 'ride') && c.event_start) mark = <DateSquare iso={c.event_start} size={40} onNavy />;
  else if (c?.kind === 'news') mark = <Avatar icon={Newspaper} size={40} />;
  else if (other) mark = <Avatar vivid name={title} id={other} color={c?.dm_color} size={40} />;
  else if (group) {
    mark = (
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 46, height: 40 }}>
        {others.slice(0, 3).map((n, i) => (
          <View key={n.id} style={{ position: 'absolute', left: [0, 18, 9][i], top: [0, 4, 14][i], borderWidth: 2, borderColor: headerBg(h), borderRadius: 14 }}>
            <Avatar name={n.display_name} size={24} />
          </View>
        ))}
      </View>
    );
  }

  const identity = (
    <Pressable
      testID="conversation-head"
      onPress={c ? openDetails : undefined}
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
  const menuButton = c ? <IconButton testID="chat-menu" icon={MoreHorizontal} label={tr('chat.menu.more')} onNavy onPress={openDetails} /> : null;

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
      {c?.kind === 'topic' && rudel ? (
        <ChannelFrame>
        <ChannelBar
          testID="topic-group"
          leading={<GroupAvatar id={rudel.id} name={rudel.name} color={groupColor} size={28} />}
          title={rudel.name}
          subtitle={fmtTerms(tr('chat.details.group'), g, terms)}
          // Der Kanal unter `/chats` ist die Gruppenseite: Man bleibt im Bereich und behält links die Chats
          onPress={() => router.push(rudel.conversation_id ? `/chats/${rudel.conversation_id}` : `/groups/${rudel.id}`)}
        />
        </ChannelFrame>
      ) : null}
      {details && c ? <ChatDetails c={c} title={title} people={people} group={group} other={other} view={details} setView={setDetails} onClose={() => setDetails(null)} onLeave={back} /> : null}
      {live ? <LiveArea live={live} onShare={() => setSharing(true)} /> : null}
      {live && sharing ? <ShareLocationSheet live={live} onClose={() => setSharing(false)} /> : null}
      <Chat conversationId={id} occurrenceId={occ} rideId={ride} newsPostId={news} focusId={m} resting={resting} />
    </View>
  );
}
