/**
 * Suche (SPEC-v2 § 6, Entwurf „Suchergebnisse“): Termine, Nachrichten, Neuigkeiten, Mitfahrten und Dateien über den
 * Server (pg_search, Rechte per RLS, braucht eine Verbindung), Personen und Gruppen aus der lokalen Datenbank (auch
 * offline). Der Server liefert IDs, einen Ausschnitt um die Fundstelle und die Fundart; was man an einem Treffer erkennt
 * (Datum, Gruppenfarbe, eigene Antwort, Plätze, Strecke, Person und Unterhaltung), kommt vom Gerät. Oben der nächste
 * passende Termin als bester Treffer, unter „Alle“ je Art die ersten drei. Ein Tipp springt zum Termin, in die
 * Unterhaltung oder zur Neuigkeit (F-SRCH-01 AK5).
 */
import {
  type CommitmentStatus,
  dateLocale,
  fmtAscent,
  fmtBytes,
  fmtDay,
  fmtDistance,
  fmtTime,
  highlightParts,
  localDate,
  routeSummary,
  searchWords,
  setCommitment,
  statusLabel,
} from '@clubforge/core';
import { usePowerSync, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, type TextStyle, View } from 'react-native';

import type { AttachmentRow } from '../src/attachments';
import { useAllTerms } from '../src/club-config';
import {
  type DirectoryRow,
  eventGroups,
  type RudelRow,
  type SearchConversationRow,
  type SearchOccurrenceRow,
  type SearchRideRow,
  useDirectory,
  useDiscoverRudel,
  useMyRudel,
  useNowIso,
  useSearchContext,
} from '../src/data';
import { useI18n } from '../src/i18n';
import { useMe, useSession } from '../src/session';
import { Photo } from '../src/ui/attachments';
import { conversationTitle } from '../src/ui/chat';
import { FAMILY, FS } from '../src/ui/fonts';
import { CalendarDays, Car, FileText, type IconType, ImageIcon, MessageCircle, Newspaper, RouteIcon, Search as SearchIcon, WifiOff, X } from '../src/ui/icons';
import { Avatar, EmptyState, GroupChips, Loading, RsvpBar, Screen, ScreenHeader, Segmented, Tag, Text, TextInput } from '../src/ui/kit';
import { RideHint } from '../src/ui/rides';
import { RouteLine } from '../src/ui/route-map';
import { accentText, focusRing, RADIUS, useTheme } from '../src/ui/theme';

interface Hit {
  type: 'event' | 'message' | 'news' | 'ride' | 'file';
  id: string;
  title: string;
  snippet: string;
  // Sprungziele (F-SRCH-01 AK5)
  occurrence_id?: string | null;
  conversation_id?: string | null;
  news_id?: string | null;
  kind?: string | null;
  at?: string | null;
  author_id?: string | null;
  match?: 'word' | 'meaning' | 'both';
}

type Kind = 'event' | 'message' | 'news' | 'ride' | 'file' | 'person' | 'rudel';
const ORDER: Kind[] = ['event', 'ride', 'message', 'news', 'file', 'person', 'rudel'];
const SERVER: Kind[] = ['event', 'message', 'news', 'ride', 'file'];
/** So viele Treffer je Art stehen unter „Alle“; „Alle N“ öffnet die Art. */
const PREVIEW = 3;
const HEX = /^#[0-9a-f]{6}$/i;

type Item = { kind: Kind; key: string } & ({ hit: Hit } | { person: DirectoryRow } | { rudel: RudelRow });
type Context = ReturnType<typeof useSearchContext>;

/** Wohin ein Treffer führt: Nachricht in ihrer Unterhaltung, sonst Termin vor Unterhaltung vor Neuigkeit; ohne Ziel
 * (z. B. Termin ohne sichtbaren Einzeltermin) keins. */
function target(h: Hit): string | null {
  if (h.type === 'news') return `/neuigkeiten/${h.id}`;
  if (h.type === 'message' && h.conversation_id) return `/chats/${h.conversation_id}?m=${h.id}`;
  if (h.occurrence_id) return `/termin/${h.occurrence_id}`;
  if (h.conversation_id) return `/chats/${h.conversation_id}`;
  if (h.news_id) return `/neuigkeiten/${h.news_id}`;
  return null;
}

/** Text mit markierten Suchwörtern (Markierung als AA-Paar Chip/OnChip aus dem Thema). */
function Marked({ text, words, style, lines, inside }: { text: string; words: string[]; style: TextStyle; lines?: number; inside?: boolean }) {
  const t = useTheme();
  const parts = highlightParts(text, words, inside);
  return (
    <Text numberOfLines={lines} style={style}>
      {parts.map((p, i) =>
        p.mark ? (
          <Text key={i} style={{ backgroundColor: t.chip, color: t.onChip, fontWeight: '700' }}>
            {p.text}
          </Text>
        ) : (
          p.text
        ),
      )}
    </Text>
  );
}

const hasMark = (text: string, words: string[]) => highlightParts(text, words).some((p) => p.mark);

/** Treffer nur nach Bedeutung: ein leises „ähnlich“ sagt, warum er dasteht. */
function Similar({ h }: { h: Hit }) {
  const { t: tr } = useI18n();
  if (h.match !== 'meaning') return null;
  return (
    <View accessible accessibilityLabel={tr('search.similarHint')} testID="search-similar">
      <Tag tone="dashed" label={tr('search.similar')} />
    </View>
  );
}

/** Zeile eines Treffers: tippbar, wenn es ein Ziel gibt. */
function HitRow({ testID, to, children, dim }: { testID: string; to: string | null; children: ReactNode; dim?: boolean }) {
  const t = useTheme();
  const style = [styles.hit, { borderBottomColor: t.divider }, dim && { opacity: 0.62 }];
  if (!to) return <View testID={testID} style={style}>{children}</View>;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={() => router.push(to as never)}
      style={(s) => [...style, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
    >
      {children}
    </Pressable>
  );
}

function IconBox({ icon: Icon }: { icon: IconType }) {
  const t = useTheme();
  return (
    <View style={[styles.iconBox, { backgroundColor: t.surface }]}>
      <Icon size={20} color={accentText(t)} strokeWidth={2} />
    </View>
  );
}

function useTextStyles() {
  const t = useTheme();
  return {
    title: { fontSize: FS.lg - 1, lineHeight: 21, fontWeight: '700' as const, color: t.text },
    sub: { fontSize: FS.sm, lineHeight: 19, color: t.muted },
    body: { fontSize: FS.md - 1, lineHeight: 20, color: t.text },
  };
}

function attendance(tr: ReturnType<typeof useI18n>['t'], o: SearchOccurrenceRow): string {
  const count = (o.going ?? 0) + (o.guests ?? 0);
  return o.capacity ? tr('calendar.goingOf', { count, capacity: o.capacity }) : tr('calendar.goingCount', { count });
}

/** Strecke als „21,4 km · 380 hm“ aus der Abfragespalte `route_badge`. */
function routeStats(raw: string | null | undefined): { distance_m: number; ascent_m: number; has_profile: number; is_loop: number } | null {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------- Bester Treffer

/**
 * Bester Treffer: der nächste Termin zum Suchwort, groß wie „Dein nächster Start“. Kopf in der Kopffarbe mit Uhrzeit und
 * Strecke, darunter Titel, Gruppen und die Antwort direkt (neben, nicht in der tippbaren Fläche).
 */
function BestHit({ h, o, words }: { h: Hit; o: SearchOccurrenceRow; words: string[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const db = usePowerSync();
  const me = useMe();
  const s = useTextStyles();
  const groups = eventGroups(o);
  const route = routeStats(o.route_badge);
  const closed = Date.now() >= new Date(o.start_at).getTime() - o.rsvp_deadline_min * 60_000;
  const options: CommitmentStatus[] = o.allow_maybe ? ['going', 'maybe', 'declined'] : ['going', 'declined'];
  // Im Hellen trägt der Kopf die Kopffarbe; im Dunkeln ist die so dunkel wie der Grund, dort die zweite Fläche
  const band = t.dark
    ? { bg: t.surface2, text: t.text, muted: t.muted, time: accentText(t) }
    : { bg: t.navy, text: t.onNavy, muted: t.mutedOnNavy, time: t.accent };
  return (
    <View testID="search-best" style={[styles.best, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Pressable
        testID="search-hit"
        accessibilityRole="button"
        onPress={() => router.push(`/termin/${o.id}`)}
        style={(st) => [(st as { focused?: boolean }).focused && focusRing(t), st.pressed && { opacity: 0.85 }]}
      >
        <View style={[styles.band, { backgroundColor: band.bg }]}>
          {o.route_line ? (
            <View style={[StyleSheet.absoluteFill, { opacity: 0.55 }]} pointerEvents="none">
              <RouteLine line={o.route_line} height={104} markers={false} weight={5} color={band.muted} label={tr('search.routeLabel', { name: o.title })} />
            </View>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: band.muted }}>{tr('search.best', { day: fmtDay(o.start_at, dl) })}</Text>
            <Text style={{ fontFamily: FAMILY.display, fontSize: 52, lineHeight: 56, color: band.time, fontVariant: ['tabular-nums'] }}>{fmtTime(o.start_at, dl)}</Text>
          </View>
          {route ? (
            <View style={{ alignItems: 'flex-end', paddingBottom: 8 }}>
              <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 30, color: band.text }}>{fmtDistance(route.distance_m, locale)}</Text>
              {route.has_profile ? <Text style={{ fontSize: FS.sm, color: band.muted }}>{fmtAscent(route.ascent_m, locale)}</Text> : null}
            </View>
          ) : null}
        </View>
        <View style={{ paddingHorizontal: 14, paddingTop: 12, gap: 4 }}>
          <Marked text={o.title} words={words} style={{ fontSize: FS.xl, lineHeight: 25, fontWeight: '700', color: t.text }} />
          {groups.length ? <GroupChips groups={groups} /> : null}
          {o.location ? <Marked text={o.location} words={words} style={s.sub} lines={1} /> : null}
          {!hasMark(o.title, words) && h.snippet ? <Marked text={h.snippet} words={words} style={s.sub} lines={2} /> : null}
        </View>
      </Pressable>
      <View style={{ padding: 14, paddingTop: 10, gap: 10 }}>
        <RsvpBar options={options} value={o.my_status} onSelect={(st) => void setCommitment(db, me, o.id, st)} isDisabled={(st) => closed && st !== 'declined'} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4 }}>
          <Text style={s.sub}>{attendance(tr, o)}</Text>
          <RideHint o={o} />
        </View>
      </View>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Treffer je Art

/** Datumskachel mit Monat (Vereinszeit): Suchtreffer liegen über Monate verteilt, anders als im Termin-Chat. */
function DateTile({ iso }: { iso: string }) {
  const t = useTheme();
  const { locale } = useI18n();
  const d = new Date(iso);
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(dateLocale(locale), { ...o, timeZone: 'Europe/Berlin' }).format(d).replace(/\.$/, '');
  const small = { fontSize: 11, lineHeight: 13, fontWeight: '700' as const, color: t.muted };
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.tile, { borderColor: t.border }]}>
      <Text style={small}>{part({ weekday: 'short' })}</Text>
      <Text style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 27, color: accentText(t), fontVariant: ['tabular-nums'] }}>{part({ day: 'numeric' })}</Text>
      <Text style={small}>{part({ month: 'short' })}</Text>
    </View>
  );
}

function EventHit({ h, o, words, nowIso }: { h: Hit; o?: SearchOccurrenceRow; words: string[]; nowIso: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const s = useTextStyles();
  if (!o)
    return (
      <HitRow testID="search-hit" to={target(h)}>
        <IconBox icon={CalendarDays} />
        <View style={styles.main}>
          <Marked text={h.title} words={words} style={s.title} />
          {h.snippet ? <Marked text={h.snippet} words={words} style={s.sub} lines={2} /> : null}
          <Similar h={h} />
        </View>
      </HitRow>
    );
  const past = o.end_at < nowIso;
  const groups = eventGroups(o);
  const square = groups[0]?.color && HEX.test(groups[0].color) ? groups[0].color : HEX.test(o.color ?? '') ? (o.color as string) : null;
  const where = groups.length ? groups.map((g) => g.name).join(', ') : (o.location ?? '');
  const meta = past ? [tr('search.past'), attendance(tr, o)] : [where, fmtTime(o.start_at, dl)];
  return (
    <HitRow testID="search-hit" to={`/termin/${o.id}`} dim={past}>
      <DateTile iso={o.start_at} />
      <View style={styles.main}>
        <Marked
          text={o.title}
          words={words}
          style={{ ...s.title, textDecorationLine: o.cancelled_at ? 'line-through' : 'none', color: o.cancelled_at ? t.muted : t.text }}
        />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {square && !past ? <View style={[styles.square, { backgroundColor: square }]} /> : null}
          <Text numberOfLines={1} style={[s.sub, { flexShrink: 1 }]}>
            {meta.filter(Boolean).join(', ')}
          </Text>
        </View>
        {!hasMark(o.title, words) && h.snippet ? <Marked text={h.snippet} words={words} style={s.sub} lines={2} /> : null}
        <Similar h={h} />
      </View>
      {o.cancelled_at ? (
        <Tag tone="signal" label={tr('calendar.cancelled')} />
      ) : o.my_status && !past ? (
        <Tag tone={o.my_status === 'going' ? 'chip' : o.my_status === 'declined' ? 'outline' : 'muted'} label={statusLabel(o.my_status, locale)} />
      ) : null}
    </HitRow>
  );
}

/** Freie Plätze als Kästchen: belegt gefüllt, frei mit Rahmen in der Farbe für „dabei“. */
function Seats({ seats, taken }: { seats: number; taken: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const free = Math.max(seats - taken, 0);
  const shown = Math.min(seats, 8);
  return (
    <View accessible accessibilityLabel={tr('search.seatsLabel', { taken, seats })} style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      {Array.from({ length: shown }, (_, i) => (
        <View key={i} style={[styles.seat, i < taken ? { backgroundColor: t.muted, borderColor: t.muted } : { borderColor: t.going }]} />
      ))}
      <Text style={{ marginLeft: 4, fontSize: FS.sm, fontWeight: '700', color: free ? t.going : t.muted }}>
        {free ? tr('search.seatsFree', { count: free }) : tr('search.seatsFull')}
      </Text>
    </View>
  );
}

function RideHit({ h, r, words }: { h: Hit; r?: SearchRideRow; words: string[] }) {
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const s = useTextStyles();
  const terms = useAllTerms();
  const at = r?.depart_at ?? h.at;
  const title = r?.driver && at ? tr('search.rideBy', { driver: r.driver, day: fmtDay(at, dl), time: fmtTime(at, dl) }) : h.title || terms.event.one;
  const point = r?.meeting_point;
  const where = r
    ? [point ? tr('search.rideFrom', { point }) : '', h.title ? tr('search.rideTo', { event: h.title }) : ''].filter(Boolean).join(', ')
    : [at ? tr('search.rideAt', { day: fmtDay(at, dl), time: fmtTime(at, dl) }) : '', h.snippet].filter(Boolean).join(', ');
  return (
    <HitRow testID="search-hit-ride" to={target(h)}>
      <IconBox icon={Car} />
      <View style={styles.main}>
        <Text style={s.title}>{title}</Text>
        {where ? <Marked text={where} words={words} style={s.sub} lines={2} /> : null}
        {r && !hasMark(where, words) && hasMark(h.snippet, words) ? <Marked text={h.snippet} words={words} style={s.sub} lines={1} /> : null}
        {r ? <Seats seats={r.seats} taken={r.taken} /> : null}
        <Similar h={h} />
      </View>
    </HitRow>
  );
}

/** Zeit einer Nachricht: heute die Uhrzeit, gestern „Gestern“, sonst der Tag. */
function when(iso: string, tr: ReturnType<typeof useI18n>['t'], dl: string): string {
  const day = localDate(iso);
  const now = Date.now();
  if (day === localDate(new Date(now).toISOString())) return fmtTime(iso, dl);
  if (day === localDate(new Date(now - 86_400_000).toISOString())) return tr('chat.day.yesterday');
  return fmtDay(iso, dl);
}

function MessageHit({ h, c, author, words }: { h: Hit; c?: SearchConversationRow; author?: { display_name: string; avatar_color: string | null }; words: string[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const terms = useAllTerms();
  const s = useTextStyles();
  const place = c ? tr('search.inConversation', { name: conversationTitle(c, tr, terms, locale) }) : '';
  const head = [place, h.at ? when(h.at, tr, dl) : ''].filter(Boolean).join(', ');
  return (
    <HitRow testID="search-hit" to={target(h)}>
      <Avatar id={h.author_id} name={author?.display_name} color={author?.avatar_color} size={40} icon={author ? undefined : MessageCircle} />
      <View style={styles.main}>
        <Text numberOfLines={1} style={s.sub}>
          <Text style={{ fontWeight: '700', color: t.text }}>{author?.display_name ?? tr('search.message')}</Text>
          {head ? ` ${head}` : ''}
        </Text>
        <Marked text={h.snippet} words={words} style={s.body} lines={2} />
        <Similar h={h} />
      </View>
    </HitRow>
  );
}

function NewsHit({ h, author, words }: { h: Hit; author?: { display_name: string }; words: string[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const s = useTextStyles();
  const head = [author?.display_name, h.at ? fmtDay(h.at, dateLocale(locale)) : ''].filter(Boolean).join(', ');
  return (
    <HitRow testID="search-hit" to={target(h)}>
      <IconBox icon={Newspaper} />
      <View style={styles.main}>
        {head ? <Text style={[s.sub, { color: t.muted }]}>{head}</Text> : null}
        <Marked text={h.title} words={words} style={s.title} />
        {h.snippet ? <Marked text={h.snippet} words={words} style={s.sub} lines={2} /> : null}
        <Similar h={h} />
        {!head && !h.snippet ? <Text style={s.sub}>{tr('search.news')}</Text> : null}
      </View>
    </HitRow>
  );
}

/** Vorschau einer Datei: Bild, Linie der Strecke oder die Endung. */
function FileThumb({ h, a }: { h: Hit; a?: AttachmentRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  if (a?.kind === 'image' && a.has_preview) return <Photo att={a} variant="preview" style={{ ...styles.thumb, backgroundColor: t.surface }} />;
  if (a?.kind === 'gpx' && a.line)
    return (
      <View style={[styles.thumb, { backgroundColor: t.surface, padding: 4 }]}>
        <RouteLine line={a.line} height={40} markers={false} weight={14} label={tr('search.routeLabel', { name: a.name })} />
      </View>
    );
  const ext = /\.([a-z0-9]{1,4})$/i.exec(h.title)?.[1]?.toUpperCase();
  if (!ext || h.kind === 'image' || h.kind === 'gpx') return <IconBox icon={h.kind === 'image' ? ImageIcon : h.kind === 'gpx' ? RouteIcon : FileText} />;
  return (
    <View style={[styles.thumb, { backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center' }]}>
      <FileText size={18} color={t.muted} strokeWidth={1.8} />
      <Text style={{ fontSize: 11, fontWeight: '700', color: accentText(t) }}>{ext}</Text>
    </View>
  );
}

function FileHit({ h, a, words }: { h: Hit; a?: AttachmentRow; words: string[] }) {
  const { t: tr, locale } = useI18n();
  const s = useTextStyles();
  const nums =
    a?.kind === 'gpx' && a.distance_m != null
      ? routeSummary({ distance_m: a.distance_m, ascent_m: a.ascent_m ?? 0, is_loop: a.is_loop }, !!a.profile && a.profile !== '[]', locale)
      : a
        ? fmtBytes(a.size, locale)
        : '';
  const ctx = h.snippet.split('\n')[0];
  return (
    <HitRow testID="search-hit-file" to={target(h)}>
      <FileThumb h={h} a={a} />
      <View style={styles.main}>
        <Marked text={h.title} words={words} style={s.title} inside />
        {nums ? <Text style={s.sub}>{nums}</Text> : null}
        {ctx ? <Text numberOfLines={1} style={s.sub}>{tr('search.inConversation', { name: ctx })}</Text> : !nums ? <Text style={s.sub}>{tr('search.file')}</Text> : null}
      </View>
    </HitRow>
  );
}

function PersonHit({ p, words }: { p: DirectoryRow; words: string[] }) {
  const terms = useAllTerms();
  const s = useTextStyles();
  return (
    <HitRow testID="search-hit-person" to={`/verzeichnis/${p.id}`}>
      <Avatar id={p.id} name={p.display_name} color={p.avatar_color} size={40} />
      <View style={styles.main}>
        <Marked text={p.display_name} words={words} style={s.title} />
        <Text numberOfLines={1} style={s.sub}>
          {[p.departments, p.roles].filter(Boolean).join(', ') || terms.member.one}
        </Text>
      </View>
    </HitRow>
  );
}

function GroupHit({ r, words }: { r: RudelRow; words: string[] }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const s = useTextStyles();
  const color = HEX.test(r.color ?? '') ? (r.color as string) : t.primary;
  return (
    <HitRow testID="search-hit-rudel" to={`/rudel/${r.id}`}>
      <Avatar name={r.name} color={color} size={40} />
      <View style={styles.main}>
        <Marked text={r.name} words={words} style={s.title} />
        <Text style={s.sub}>{tr('search.groupMembers', { count: r.member_count, group: terms.group.one, member: terms.member.one, members: terms.member.other })}</Text>
        {r.description ? <Marked text={r.description} words={words} style={s.sub} lines={1} /> : null}
      </View>
    </HitRow>
  );
}

function ItemView({ it, ctx, words, localWords, nowIso }: { it: Item; ctx: Context; words: string[]; localWords: string[]; nowIso: string }) {
  if ('person' in it) return <PersonHit p={it.person} words={localWords} />;
  if ('rudel' in it) return <GroupHit r={it.rudel} words={localWords} />;
  const h = it.hit;
  switch (h.type) {
    case 'event':
      return <EventHit h={h} o={h.occurrence_id ? ctx.occurrences.get(h.occurrence_id) : undefined} words={words} nowIso={nowIso} />;
    case 'ride':
      return <RideHit h={h} r={ctx.rides.get(h.id)} words={words} />;
    case 'message':
      return <MessageHit h={h} c={h.conversation_id ? ctx.conversations.get(h.conversation_id) : undefined} author={h.author_id ? ctx.members.get(h.author_id) : undefined} words={words} />;
    case 'news':
      return <NewsHit h={h} author={h.author_id ? ctx.members.get(h.author_id) : undefined} words={words} />;
    default:
      return <FileHit h={h} a={ctx.files.get(h.id)} words={words} />;
  }
}

// ------------------------------------------------------------------------------------------------- Bildschirm

export default function Search() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const terms = useAllTerms();
  const status = useStatus();
  const nowIso = useNowIso(60_000);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [serverWords, setServerWords] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [tab, setTab] = useState<'all' | Kind>('all');
  const [focused, setFocused] = useState(false);
  const term = q.trim();
  const active = term.length >= 2;

  useEffect(() => {
    if (term.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    // Bis die Antwort da ist „Suche läuft“, nicht schon „Nichts gefunden“; veraltete Antworten verwerfen
    let live = true;
    setSearching(true);
    const id = setTimeout(() => {
      auth
        .apiGet<{ hits: Hit[]; terms?: string[] }>(`/api/v1/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (!live) return;
          setHits(r.hits);
          setServerWords(r.terms ?? []);
          setFailed(false);
        })
        .catch(() => live && setFailed(true))
        .finally(() => live && setSearching(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, term, auth]);

  const localWords = useMemo(() => searchWords(term), [term]);
  // Server ohne `terms` (ältere Version): die eingegebenen Wörter
  const words = serverWords.length ? serverWords : localWords;

  // Lokal: Personen über das Verzeichnis, Gruppen aus meinen und den offenen
  // Ohne Suchbegriff ein Wert, der nie passt: '' hieße „alle“ und hielte 200 Zeilen beobachtet
  const people = useDirectory(active ? term : '\u0000', '', '', '').data;
  const mine = useMyRudel().data;
  const discover = useDiscoverRudel().data;

  const ids = useMemo(() => {
    const of = (type: Hit['type'], pick: (h: Hit) => string | null | undefined) => [...new Set(hits.filter((h) => h.type === type).map(pick).filter((x): x is string => !!x))];
    return {
      occurrences: of('event', (h) => h.occurrence_id),
      conversations: of('message', (h) => h.conversation_id),
      rides: of('ride', (h) => h.id),
      files: of('file', (h) => h.id),
      members: [...new Set(hits.map((h) => h.author_id).filter((x): x is string => !!x))],
    };
  }, [hits]);
  const ctx = useSearchContext(ids);

  const items = useMemo(() => {
    if (!active) return [] as Item[];
    const lower = term.toLowerCase();
    const out: Item[] = hits.map((h) => ({ kind: h.type, key: `${h.type}-${h.id}`, hit: h }));
    for (const p of people.slice(0, 20)) out.push({ kind: 'person', key: `person-${p.id}`, person: p });
    const seen = new Set<string>();
    for (const r of [...mine, ...discover]) {
      if (seen.has(r.id) || r.kind === 'all_members' || r.archived_at || !r.name.toLowerCase().includes(lower)) continue;
      seen.add(r.id);
      out.push({ kind: 'rudel', key: `rudel-${r.id}`, rudel: r });
    }
    return out;
  }, [active, term, hits, people, mine, discover]);

  // Bester Treffer: der erste Termin mit dem Wort, der noch kommt und auf dem Gerät ist
  const best = useMemo(() => {
    for (const it of items) {
      if (!('hit' in it) || it.hit.type !== 'event' || it.hit.match === 'meaning' || !it.hit.occurrence_id) continue;
      const o = ctx.occurrences.get(it.hit.occurrence_id);
      if (o && !o.cancelled_at && o.end_at >= nowIso) return { key: it.key, h: it.hit, o };
    }
    return null;
  }, [items, ctx, nowIso]);

  const offline = !status.connected;
  const label: Record<Kind, string> = {
    event: terms.event.other,
    message: tr('search.messages'),
    news: tr('search.newsOther'),
    ride: tr('search.rides'),
    file: tr('search.files'),
    person: terms.member.other,
    rudel: terms.group.other,
  };
  const count = (k: 'all' | Kind) => (k === 'all' ? items.length : items.filter((r) => r.kind === k).length);
  const groups = ORDER.filter((k) => tab === 'all' || tab === k)
    .map((k) => {
      const all = items.filter((r) => r.kind === k && r.key !== best?.key);
      const lead = k === 'event' && best ? 1 : 0;
      // Nur „ähnlich“: Die Art rückt hinter die Arten, in denen das Wort vorkommt
      const word = !!lead || all.some((r) => !('hit' in r) || r.hit.match !== 'meaning');
      return { k, all: all.length + lead, items: tab === 'all' ? all.slice(0, PREVIEW - lead) : all, lead: !!lead, word, needsNet: offline && active && SERVER.includes(k) };
    })
    .filter((g) => g.all > 0 || (g.needsNet && tab === g.k))
    .sort((a, b) => Number(b.word) - Number(a.word));
  const serverPending = active && searching && !hits.length;

  return (
    <Screen testID="search">
      <ScreenHeader title={tr('nav.search')} />
      <View style={styles.wrap}>
        <View style={[styles.field, { backgroundColor: t.surface, borderColor: focused ? accentText(t) : t.dark ? t.surface : t.border }, focused && focusRing(t)]}>
          <SearchIcon size={20} color={t.muted} strokeWidth={2} />
          <TextInput
            testID="search-input"
            accessibilityLabel={tr('search.term')}
            value={q}
            onChangeText={setQ}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={tr('search.placeholderAll', { events: terms.event.other, members: terms.member.other })}
            placeholderTextColor={t.faint}
            autoFocus
            style={[styles.input, { color: t.text }, { outlineStyle: 'none' } as object]}
          />
          {q ? (
            <Pressable testID="search-clear" accessibilityRole="button" accessibilityLabel={tr('search.clear')} onPress={() => setQ('')} style={styles.clear}>
              <X size={18} color={t.muted} strokeWidth={2} />
            </Pressable>
          ) : null}
        </View>

        {offline ? (
          <View testID="search-offline" accessibilityRole="alert" style={[styles.notice, { borderColor: t.signal }]}>
            <WifiOff size={18} color={t.signal} strokeWidth={2} />
            <Text style={{ flex: 1, fontSize: FS.md - 1, lineHeight: 20, color: t.text }}>
              {tr('search.offline', { events: terms.event.other, members: terms.member.other, groups: terms.group.other })}
            </Text>
          </View>
        ) : null}
        {failed && !offline ? (
          <Text testID="search-error" style={{ fontSize: FS.sm, color: t.danger }}>
            {tr('search.unavailable')}
          </Text>
        ) : null}

        {active && items.length ? (
          <Segmented
            value={tab}
            onChange={setTab}
            options={(['all', ...ORDER] as const)
              .filter((k) => k === 'all' || count(k) > 0 || tab === k)
              .map((k) => ({ key: k, testID: `search-tab-${k}`, label: tr('search.tabCount', { label: k === 'all' ? tr('search.all') : label[k], count: count(k) }) }))}
          />
        ) : null}

        {!active ? <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('search.hint')}</Text> : null}

        <View accessibilityLiveRegion="polite">
          {groups.map((g) => (
            <View key={g.k} testID={`search-group-${g.k}`}>
              <View style={styles.ghead}>
                <Text accessibilityRole="header" style={{ flex: 1, fontFamily: FAMILY.display, fontSize: FS.xl - 2, color: t.text }}>
                  {label[g.k]}
                </Text>
                {tab === 'all' && g.all > PREVIEW ? (
                  <Pressable testID={`search-more-${g.k}`} accessibilityRole="button" onPress={() => setTab(g.k)} hitSlop={8} style={(s) => [s.pressed && { opacity: 0.7 }]}>
                    <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: accentText(t) }}>{tr('search.more', { count: g.all })}</Text>
                  </Pressable>
                ) : null}
              </View>
              {g.needsNet && !g.all ? <Text style={{ fontSize: FS.md - 1, color: t.muted, marginVertical: 4 }}>{tr('search.needsNet')}</Text> : null}
              {g.lead && best ? <BestHit h={best.h} o={best.o} words={words} /> : null}
              {g.items.map((it) => (
                <ItemView key={it.key} it={it} ctx={ctx} words={words} localWords={localWords} nowIso={nowIso} />
              ))}
            </View>
          ))}
        </View>

        {serverPending && !offline ? <Loading label={tr('search.running')} /> : null}
        {active && !searching && items.length === 0 && !failed && !offline ? <EmptyState>{tr('search.emptyHint')}</EmptyState> : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { maxWidth: 720, width: '100%', gap: 12 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 14, paddingRight: 6, borderRadius: RADIUS, borderWidth: 1 },
  input: { flex: 1, minWidth: 0, fontSize: FS.lg, minHeight: 46 },
  clear: { width: 44, height: 44, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: RADIUS, borderWidth: 1 },
  ghead: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 16, marginBottom: 4 },
  hit: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 11, borderBottomWidth: 1 },
  main: { flex: 1, minWidth: 0, gap: 3 },
  iconBox: { width: 40, height: 40, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  thumb: { width: 48, height: 48, borderRadius: RADIUS, overflow: 'hidden', flexShrink: 0 },
  square: { width: 10, height: 10, borderRadius: 2 },
  tile: { width: 48, paddingVertical: 4, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', flexShrink: 0 },
  seat: { width: 11, height: 11, borderRadius: 3, borderWidth: 1.5 },
  best: { borderRadius: RADIUS, overflow: 'hidden', marginBottom: 6 },
  band: { minHeight: 104, paddingHorizontal: 14, paddingTop: 12, flexDirection: 'row', alignItems: 'flex-end', gap: 12, overflow: 'hidden' },
});
