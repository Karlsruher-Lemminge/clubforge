/**
 * Suche (SPEC-v2 § 6, Entwurf „Suchergebnisse“): Termine, Nachrichten, Neuigkeiten, Mitfahrten und Dateien über den
 * Server (pg_search, Rechte per RLS, braucht eine Verbindung), Personen und Gruppen aus der lokalen Datenbank (auch
 * offline). Der Server liefert IDs, einen Ausschnitt um die Fundstelle und die Fundart; was man an einem Treffer erkennt
 * (Datum, Gruppenfarbe, eigene Antwort, Plätze, Strecke, Person und Unterhaltung), kommt vom Gerät. Oben der nächste
 * passende Termin als bester Treffer, unter „Alle“ je Art die ersten drei. Ein Tipp springt zum Termin, in die
 * Unterhaltung oder zur Neuigkeit (F-SRCH-01 AK5).
 *
 * Entwurf „Suche verfeinern“: Beim Tippen zeigt die App sofort, was auf dem Gerät liegt (auch offline), darunter, was nur
 * der Server findet (A1). Zeitraum, Gruppe und Person filtern auf beiden Seiten (A2); was beim Tippen nach einem Filter
 * klingt, steht als Vorschlag da (B, nur auf Tipp übernommen). „Nach Datum“ ordnet nach Heute, Kommende, Vergangene (C1),
 * am Desktop stehen Filter, Treffer und Vorschau nebeneinander, ↑ ↓ und Enter wählen und öffnen (C2).
 */
import {
  clearSearches,
  type CommitmentStatus,
  dateLocale,
  filterParams,
  filtersFromParams,
  fmtAscent,
  fmtBytes,
  fmtClock,
  fmtDay,
  fmtDayLong,
  fmtDistance,
  fmtTime,
  foldedHit,
  hasFilters,
  highlightParts,
  isHeld,
  localDate,
  noteSearch,
  placeLabel,
  Q_RECENT_SEARCHES,
  rangeLabel,
  routeSummary,
  type SearchFilters,
  searchWords,
  setCommitment,
  statusLabel,
  suggest,
  type Suggestion,
  todayValue,
} from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, type TextStyle, useWindowDimensions, View } from 'react-native';

import { useGroupTone } from '../src/group-tones';
import type { AttachmentRow } from '../src/attachments';
import { useAllTerms, useModule } from '../src/club-config';
import {
  type DirectoryRow,
  eventGroups,
  type RudelRow,
  type SearchConversationRow,
  type SearchOccurrenceRow,
  type SearchRideRow,
  useDirectory,
  useDiscoverRudel,
  useLocalSearch,
  useMyRudel,
  useNowIso,
  useSearchContext,
  useNotYetOpen,
} from '../src/data';
import { useCalm } from '../src/display';
import { useI18n } from '../src/i18n';
import { type Browse, deviceHits, type Hit, hitTarget, SERVER_MAX, SERVER_PAGE, useBrowse, useServerSearch } from '../src/search';
import { useMe } from '../src/session';
import { conversationTitle } from '../src/ui/chat';
import { FAMILY, FS } from '../src/ui/fonts';
import { AtSign, CalendarDays, Car, ChevronRight, FileText, History, type IconType, ImageIcon, MessageCircle, Newspaper, Plug, RouteIcon, Search as SearchIcon, User, Users, VideoIcon, WifiOff, X } from '../src/ui/icons';
import { Photo } from '../src/ui/image-viewer';
import { Avatar, Button, EmptyState, GroupChips, Loading, NarrowPane, RsvpBar, Screen, ScreenHeader, Segmented, Tag, Text, TextInput } from '../src/ui/kit';
import { useRemembered } from '../src/ui/remember';
import { RideHint } from '../src/ui/rides';
import { RouteLine } from '../src/ui/route-map';
import { FilterChip, GroupSheet, PersonSheet, RangeSheet } from '../src/ui/search-sheets';
import { accentText, CARD_RADIUS, focusRing, INPUT_RADIUS, RADIUS, useTheme } from '../src/ui/theme';
import { PlayBadge } from '../src/ui/video';

type Kind = 'event' | 'message' | 'news' | 'ride' | 'file' | 'person' | 'rudel';
const ORDER: Kind[] = ['event', 'ride', 'message', 'news', 'file', 'person', 'rudel'];
const SERVER: Kind[] = ['event', 'message', 'news', 'ride', 'file'];
/** So viele Treffer je Art stehen unter „Alle“; „Alle N“ öffnet die Art. */
const PREVIEW = 3;
/** Grenzen der Suche auf dem Gerät (`Q_LOCAL_SEARCH_*`): wer sie erreicht, hat vielleicht mehr (Personen: 20 gezeigt). */
const LOCAL_CAP: Partial<Record<Kind, number>> = { event: 300, message: 50, news: 30 };
const HEX = /^#[0-9a-f]{6}$/i;

type Item = { kind: Kind; key: string } & ({ hit: Hit } | { person: DirectoryRow } | { rudel: RudelRow });
type Context = ReturnType<typeof useSearchContext>;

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

/** Am Desktop wählt ein Tipp den Treffer für die Vorschau, statt ihn zu öffnen (C2). */
const Select = createContext<{ selected: string | null; onSelect: ((key: string) => void) | null }>({ selected: null, onSelect: null });
const ItemKey = createContext<string | null>(null);

/** Zeile eines Treffers: tippbar, wenn es ein Ziel gibt. */
function HitRow({ testID, to, children, dim }: { testID: string; to: string | null; children: ReactNode; dim?: boolean }) {
  const t = useTheme();
  const { selected, onSelect } = useContext(Select);
  const key = useContext(ItemKey);
  const pick = onSelect && key ? () => onSelect(key) : null;
  const on = !!key && selected === key;
  const style = [styles.hit, { borderBottomColor: t.divider }, dim && { opacity: 0.62 }, on && { backgroundColor: t.surface }];
  if (!to && !pick) return <View testID={testID} style={style}>{children}</View>;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={on ? { selected: true } : undefined}
      // react-native-web gibt accessibilityState nicht als aria-selected aus
      aria-selected={pick ? on : undefined}
      onPress={() => (pick ? pick() : router.push(to as never))}
      style={(s) => [...style, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
    >
      {children}
    </Pressable>
  );
}

function IconBox({ icon: Icon }: { icon: IconType }) {
  const t = useTheme();
  const calm = useCalm();
  return (
    <View style={[styles.iconBox, { backgroundColor: t.surface }]}>
      <Icon size={20} color={calm ? t.muted : t.text} strokeWidth={2} />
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
  const place = placeLabel(o, tr('calendar.video.name'));
  const closed = Date.now() >= new Date(o.start_at).getTime() - o.rsvp_deadline_min * 60_000;
  const early = useNotYetOpen(o.rsvp_opens_at);
  const options: CommitmentStatus[] = o.allow_maybe ? ['going', 'maybe', 'declined'] : ['going', 'declined'];
  // Im Hellen trägt der Kopf die Kopffarbe; im Dunkeln ist die so dunkel wie der Grund, dort die zweite Fläche
  const band = t.dark
    ? { bg: t.surface2, text: t.text, muted: t.muted, time: t.text }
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
          {place ? <Marked text={place} words={words} style={s.sub} lines={1} /> : null}
          {!hasMark(o.title, words) && h.snippet ? <Marked text={h.snippet} words={words} style={s.sub} lines={2} /> : null}
        </View>
      </Pressable>
      <View style={{ padding: 14, paddingTop: 10, gap: 10 }}>
        <RsvpBar options={options} value={o.my_status} onSelect={(st) => void setCommitment(db, me, o.id, st)} isDisabled={(st) => (closed || early) && st !== 'declined'} />
        {early && o.rsvp_opens_at ? <Text style={s.sub}>{tr('calendar.signupFrom', { day: fmtDay(o.rsvp_opens_at, dl), time: fmtTime(o.rsvp_opens_at, dl) })}</Text> : null}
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
/** Tag als Kachel; außerhalb des laufenden Jahres mit Jahr darunter (ältere Termine aus der Suche auf dem Server). */
function DateTile({ iso }: { iso: string }) {
  const t = useTheme();
  const { locale } = useI18n();
  const d = new Date(iso);
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(dateLocale(locale), { ...o, timeZone: 'Europe/Berlin' }).format(d).replace(/\.$/, '');
  const small = { fontSize: 11, lineHeight: 13, fontWeight: '700' as const, color: t.muted };
  const year = localDate(iso).slice(0, 4);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.tile, { borderColor: t.border }]}>
      <Text style={small}>{part({ weekday: 'short' })}</Text>
      <Text style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 27, color: t.text, fontVariant: ['tabular-nums'] }}>{part({ day: 'numeric' })}</Text>
      <Text style={small}>{part({ month: 'short' })}</Text>
      {year !== todayValue().slice(0, 4) ? <Text style={small}>{year}</Text> : null}
    </View>
  );
}

function EventHit({ h, o, words, nowIso }: { h: Hit; o?: SearchOccurrenceRow; words: string[]; nowIso: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const tone = useGroupTone();
  const dl = dateLocale(locale);
  const s = useTextStyles();
  // Nicht auf dem Gerät (älter als das Sync-Fenster): Datum aus dem Treffer des Servers
  if (!o)
    return (
      <HitRow testID="search-hit" to={hitTarget(h)} dim={!!h.at && h.at < nowIso}>
        {h.at ? <DateTile iso={h.at} /> : <IconBox icon={CalendarDays} />}
        <View style={styles.main}>
          <Marked text={h.title} words={words} style={s.title} />
          {h.at ? (
            <Text testID="search-hit-date" numberOfLines={1} style={s.sub}>
              {`${fmtDayLong(h.at, dl, 'always')}, ${fmtTime(h.at, dl)}`}
            </Text>
          ) : null}
          {h.snippet ? <Marked text={h.snippet} words={words} style={s.sub} lines={2} /> : null}
          <Similar h={h} />
        </View>
      </HitRow>
    );
  const past = o.end_at < nowIso;
  const groups = eventGroups(o);
  const own = groups[0] ? tone(groups[0].id, groups[0].color) : null;
  const square = [own, tone(null, o.color)].find((c) => HEX.test(c ?? '')) ?? null;
  const where = groups.length ? groups.map((g) => g.name).join(', ') : (placeLabel(o, tr('calendar.video.name')) ?? '');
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
    <HitRow testID="search-hit-ride" to={hitTarget(h)}>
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
    <HitRow testID="search-hit" to={hitTarget(h)}>
      <Avatar id={h.author_id} name={author?.display_name} color={author?.avatar_color} size={40} icon={author ? undefined : h.source_name ? Plug : MessageCircle} />
      <View style={styles.main}>
        <Text numberOfLines={1} style={s.sub}>
          <Text style={{ fontWeight: '700', color: t.text }}>{author?.display_name ?? h.source_name ?? tr('search.message')}</Text>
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
    <HitRow testID="search-hit" to={hitTarget(h)}>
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
  if (a?.kind === 'image' && (a.has_preview || isHeld(a))) return <Photo att={a} variant="preview" style={{ ...styles.thumb, backgroundColor: t.surface }} />;
  if (a?.kind === 'video' && (a.has_preview || isHeld(a)))
    return (
      <View>
        <Photo att={a} variant="preview" style={{ ...styles.thumb, backgroundColor: t.surface }} />
        <PlayBadge size={24} />
      </View>
    );
  if (a?.kind === 'gpx' && a.line)
    return (
      <View style={[styles.thumb, { backgroundColor: t.surface, padding: 4 }]}>
        <RouteLine line={a.line} height={40} markers={false} weight={14} label={tr('search.routeLabel', { name: a.name })} />
      </View>
    );
  const ext = /\.([a-z0-9]{1,4})$/i.exec(h.title)?.[1]?.toUpperCase();
  const icon = h.kind === 'image' ? ImageIcon : h.kind === 'gpx' ? RouteIcon : h.kind === 'video' ? VideoIcon : null;
  if (icon || !ext) return <IconBox icon={icon ?? FileText} />;
  return (
    <View style={[styles.thumb, { backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center' }]}>
      <FileText size={18} color={t.muted} strokeWidth={1.8} />
      <Text style={{ fontSize: 11, fontWeight: '700', color: t.text }}>{ext}</Text>
    </View>
  );
}

function FileHit({ h, a, words }: { h: Hit; a?: AttachmentRow; words: string[] }) {
  const { t: tr, locale } = useI18n();
  const s = useTextStyles();
  const nums =
    a?.kind === 'gpx' && a.distance_m != null
      ? routeSummary({ distance_m: a.distance_m, ascent_m: a.ascent_m ?? 0, is_loop: a.is_loop }, !!a.profile && a.profile !== '[]', locale)
      : a?.kind === 'video'
        ? a.duration_ms
          ? fmtClock(a.duration_ms)
          : ''
        : a && a.kind !== 'image' // die Größe fehlt, solange ein eigenes Bild oder Video gemeldet ist
          ? fmtBytes(a.size, locale)
          : '';
  const ctx = h.snippet.split('\n')[0];
  return (
    <HitRow testID="search-hit-file" to={hitTarget(h)}>
      <FileThumb h={h} a={a} />
      <View style={styles.main}>
        <Marked text={h.title} words={words} style={s.title} inside />
        {nums ? <Text style={s.sub}>{nums}</Text> : null}
        {ctx ? <Text numberOfLines={1} style={s.sub}>{tr('search.inConversation', { name: ctx })}</Text> : !nums ? <Text style={s.sub}>{tr('search.file')}</Text> : null}
      </View>
    </HitRow>
  );
}

/** Treffer von einer blockierten Person oder selbst gemeldet: zugeklappt wie im Chat, ohne Name, Titel und Ausschnitt. */
function FoldedHit({ h, label }: { h: Hit; label: string }) {
  const { t: tr } = useI18n();
  const s = useTextStyles();
  return (
    <HitRow testID="search-hit-blocked" to={hitTarget(h)}>
      <IconBox icon={h.type === 'news' ? Newspaper : h.type === 'file' ? FileText : MessageCircle} />
      <View style={styles.main}>
        <Text style={s.sub}>{tr(label)}</Text>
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
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const s = useTextStyles();
  const shown = tone(r.id, r.color) ?? '';
  const color = HEX.test(shown) ? shown : t.primary;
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
  const folded = foldedHit(h, ctx.files.get(h.id), ctx);
  if (folded) return <FoldedHit h={h} label={folded} />;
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

type Tab = 'all' | Kind;
const TABS: Tab[] = ['all', ...ORDER];
/** Ab dieser Breite stehen Filter, Treffer und Vorschau nebeneinander (Entwurf C2). */
const WIDE = 1100;
const NONE = '\u0000';

function itemTarget(it: Item): string | null {
  if ('person' in it) return `/verzeichnis/${it.person.id}`;
  if ('rudel' in it) return `/rudel/${it.rudel.id}`;
  return hitTarget(it.hit);
}

function SectionHead({ title, hint, testID }: { title: string; hint?: string; testID: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={styles.shead}>
      <Text accessibilityRole="header" style={{ flexShrink: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>
        {title}
      </Text>
      {hint ? <Text style={{ flexShrink: 1, fontSize: FS.sm, color: t.muted, textAlign: 'right' }}>{hint}</Text> : null}
    </View>
  );
}

/** Vorschau am Desktop (C2): Termin mit Antwortleiste, sonst die Zeile; darunter öffnen und die Tasten. */
function Preview({ it, ctx, words, localWords, nowIso }: { it: Item | undefined; ctx: Context; words: string[]; localWords: string[]; nowIso: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  if (!it) return <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('search.preview.empty')}</Text>;
  const to = itemTarget(it);
  const o = 'hit' in it && it.hit.type === 'event' && it.hit.occurrence_id ? ctx.occurrences.get(it.hit.occurrence_id) : undefined;
  const open = 'hit' in it && it.hit.type === 'event' ? tr('search.preview.openEvent', { event: terms.event.one }) : 'hit' in it && it.hit.type === 'message' ? tr('search.preview.openChat') : tr('search.preview.open');
  return (
    <View testID="search-preview" accessibilityLabel={tr('search.preview.label')} style={{ gap: 12 }}>
      {o && 'hit' in it ? <BestHit h={it.hit} o={o} words={words} /> : <ItemView it={it} ctx={ctx} words={words} localWords={localWords} nowIso={nowIso} />}
      {to ? <Button testID="search-preview-open" label={open} onPress={() => router.push(to as never)} /> : null}
      {Platform.OS === 'web' ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('search.preview.keys')}</Text> : null}
    </View>
  );
}

/** Schnellzugriff ohne Suchbegriff: eine Liste vom Gerät. */
function BrowseList({ what, nowIso }: { what: Browse; nowIso: string }) {
  const { t: tr } = useI18n();
  const hits = useBrowse(what);
  const ids = useMemo(() => {
    const of = (type: Hit['type'], pick: (h: Hit) => string | null | undefined) => [...new Set(hits.filter((h) => h.type === type).map(pick).filter((x): x is string => !!x))];
    return { occurrences: of('event', (h) => h.occurrence_id), conversations: of('message', (h) => h.conversation_id), rides: [], files: of('file', (h) => h.id), members: [...new Set(hits.map((h) => h.author_id).filter((x): x is string => !!x))] };
  }, [hits]);
  const ctx = useSearchContext(ids);
  if (!hits.length) return <EmptyState>{tr(`search.browse.${what}Empty`)}</EmptyState>;
  return (
    <View testID={`search-browse-${what}-list`}>
      {hits.map((h) => (
        <ItemView key={h.occurrence_id && what === 'week' ? h.occurrence_id : h.id} it={{ kind: h.type, key: h.id, hit: h }} ctx={ctx} words={NO_WORDS} localWords={NO_WORDS} nowIso={nowIso} />
      ))}
    </View>
  );
}
const NO_WORDS: string[] = [];

/** Vor dem Tippen: zuletzt Gesuchtes (nur auf diesem Gerät) und drei Listen, nach denen oft gesucht wird. */
function SearchStart({ onPick, nowIso }: { onPick: (term: string) => void; nowIso: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const db = usePowerSync();
  const files = useModule('attachments');
  const recent = useQuery<{ id: string; term: string }>(Q_RECENT_SEARCHES).data;
  const [what, setWhat] = useRemembered<Browse | null>('search.browse', null);
  const links: { key: Browse; icon: IconType; label: string }[] = [
    { key: 'week', icon: CalendarDays, label: tr('search.browse.week', { events: terms.event.other }) },
    { key: 'mentions', icon: AtSign, label: tr('search.browse.mentions') },
    ...(files ? [{ key: 'files' as const, icon: FileText, label: tr('search.browse.files') }] : []),
  ];
  const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12, minHeight: 48, borderBottomWidth: 1, borderBottomColor: t.divider };
  const press = (s: { pressed: boolean }) => [row, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.75 }];
  if (what)
    return (
      <View testID="search-browse" style={{ gap: 4, maxWidth: 720 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
          <Text accessibilityRole="header" style={{ flex: 1, fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {links.find((l) => l.key === what)?.label}
          </Text>
          <Button testID="search-browse-close" kind="ghost" label={tr('search.browse.close')} onPress={() => setWhat(null)} />
        </View>
        <BrowseList what={what} nowIso={nowIso} />
      </View>
    );
  return (
    <View testID="search-start" style={{ gap: 20, maxWidth: 720 }}>
      {recent.length ? (
        <View testID="search-recent">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
            <Text accessibilityRole="header" style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.muted }}>
              {tr('search.recent')}
            </Text>
            <Button testID="search-recent-clear" kind="ghost" label={tr('search.recentClear')} onPress={() => void clearSearches(db)} />
          </View>
          {recent.map((r) => (
            <Pressable key={r.id} testID="search-recent-term" accessibilityRole="button" onPress={() => onPick(r.term)} style={press}>
              <History size={18} color={t.muted} strokeWidth={2} />
              <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.md, color: t.text }}>
                {r.term}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View>
        <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.muted, paddingBottom: 6 }}>
          {tr('search.browse.title')}
        </Text>
        {links.map((l) => (
          <Pressable key={l.key} testID={`search-browse-${l.key}`} accessibilityRole="button" onPress={() => setWhat(l.key)} style={press}>
            <l.icon size={20} color={t.text} strokeWidth={2} />
            <Text style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>{l.label}</Text>
            <ChevronRight size={18} color={t.faint} strokeWidth={2.2} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export default function Search() {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const status = useStatus();
  const nowIso = useNowIso(60_000);
  const { width } = useWindowDimensions();
  const pane = useContext(NarrowPane);
  const wide = width >= WIDE && !pane;
  const params = useLocalSearchParams<{ q?: string; tab?: string; from?: string; to?: string; author?: string; rudel?: string; sort?: string }>();
  const [q, setQ] = useState(typeof params.q === 'string' ? params.q : '');
  const [filters, setFilters] = useState<SearchFilters>(() => filtersFromParams(params));
  const [tab, setTab] = useState<Tab>(() => (TABS.includes(params.tab as Tab) ? (params.tab as Tab) : 'all'));
  const [focused, setFocused] = useState(false);
  const [sheet, setSheet] = useState<'range' | 'group' | 'person' | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  // Treffer je Art vom Server; „Weitere laden“ hebt sie in Schritten an, ein neuer Begriff oder Filter beginnt von vorn
  const [limit, setLimit] = useState(SERVER_PAGE);
  const term = q.trim();
  const active = term.length >= 2;
  const byDate = filters.sort === 'date';
  const filtered = hasFilters(filters);
  const serverKey = JSON.stringify(filterParams(filters));

  // Beim Verlassen merken, wonach gesucht wurde: Jeder Zwischenstand beim Tippen wäre zu viel
  const db = usePowerSync();
  const termRef = useRef(term);
  termRef.current = term;
  useFocusEffect(useCallback(() => () => void noteSearch(db, termRef.current).catch(() => undefined), [db]));

  // Suchbegriff und Filter in der Adresse: zurück aus einem Treffer und neu laden zeigen dieselbe Suche
  useEffect(() => {
    const id = setTimeout(
      () =>
        router.setParams({
          q: q || undefined,
          tab: tab === 'all' ? undefined : tab,
          from: filters.from,
          to: filters.to,
          author: filters.author,
          rudel: filters.rudel,
          sort: byDate ? 'date' : undefined,
        } as never),
      300,
    );
    return () => clearTimeout(id);
  }, [q, tab, filters, byDate]);

  useEffect(() => setLimit(SERVER_PAGE), [term, serverKey]);
  const { hits, words: serverWords, failed, searching } = useServerSearch(q, filters, limit);
  useEffect(() => setSel(null), [term]);

  const localWords = useMemo(() => searchWords(term).filter((w) => w.length >= 2), [term]);
  // Server ohne `terms` (ältere Version): die eingegebenen Wörter
  const words = serverWords.length ? serverWords : localWords;

  // Auf dem Gerät: Termine, Nachrichten, Neuigkeiten aus dem Sync; Personen und Gruppen nur ohne Filter
  const local = useLocalSearch(active ? localWords : [], filters);
  const people = useDirectory(active && !filtered ? term : NONE, '', '', '').data;
  const mine = useMyRudel().data;
  const discover = useDiscoverRudel().data;
  const groupsAll = useMemo(() => [...mine, ...discover].filter((r, i, a) => a.findIndex((x) => x.id === r.id) === i && r.kind !== 'all_members' && !r.archived_at), [mine, discover]);

  // Vorschläge beim Tippen (B): „von to“ fragt das Verzeichnis nach „to“
  const personTerm = /(?:^|\s)(?:von|from)\s+(\S.*)$/i.exec(q)?.[1]?.trim() ?? '';
  const named = useDirectory(personTerm.length >= 2 ? personTerm : NONE, '', '', '').data;
  const suggestions = useMemo(
    () =>
      active
        ? suggest(q, {
            today: todayValue(),
            locale,
            people: named.map((p) => ({ id: p.id, name: p.display_name })),
            groups: groupsAll.map((r) => ({ id: r.id, name: r.name })),
            typeWords: { event: [terms.event.other.toLowerCase(), terms.event.one.toLowerCase()] },
          }).filter((s) => !(s.type && s.type === tab))
        : [],
    [active, q, locale, named, groupsAll, terms, tab],
  );
  const applySuggestion = (s: Suggestion) => {
    if (s.type) setTab(s.type);
    else setFilters((f) => ({ ...f, ...s.filters }));
    setQ(s.rest);
  };

  const onDevice = useMemo(() => deviceHits(local, localWords), [local, localWords]);
  const ids = useMemo(() => {
    const all = [...onDevice, ...hits];
    const of = (type: Hit['type'], pick: (h: Hit) => string | null | undefined) => [...new Set(all.filter((h) => h.type === type).map(pick).filter((x): x is string => !!x))];
    return {
      occurrences: of('event', (h) => h.occurrence_id),
      conversations: of('message', (h) => h.conversation_id),
      rides: of('ride', (h) => h.id),
      files: of('file', (h) => h.id),
      members: [...new Set([...all.map((h) => h.author_id), filters.author].filter((x): x is string => !!x))],
    };
  }, [onDevice, hits, filters.author]);
  const ctx = useSearchContext(ids);

  const { localItems, serverItems } = useMemo(() => {
    if (!active) return { localItems: [] as Item[], serverItems: [] as Item[] };
    const lower = term.toLowerCase();
    const seen = new Set(onDevice.map((h) => `${h.type}-${h.id}`));
    const loc: Item[] = onDevice.map((h) => ({ kind: h.type, key: `${h.type}-${h.id}`, hit: h }));
    if (!filtered) {
      for (const p of people.slice(0, 20)) loc.push({ kind: 'person', key: `person-${p.id}`, person: p });
      for (const r of groupsAll) if (r.name.toLowerCase().includes(lower)) loc.push({ kind: 'rudel', key: `rudel-${r.id}`, rudel: r });
    }
    const srv: Item[] = hits.filter((h) => !seen.has(`${h.type}-${h.id}`)).map((h) => ({ kind: h.type, key: `${h.type}-${h.id}`, hit: h }));
    return { localItems: loc, serverItems: srv };
  }, [active, term, onDevice, hits, people, groupsAll, filtered]);
  const items = useMemo(() => [...localItems, ...serverItems], [localItems, serverItems]);

  // Bester Treffer: der erste Termin mit dem Wort, der noch kommt und auf dem Gerät ist (nicht nach Datum, nicht am Desktop)
  const best = useMemo(() => {
    if (byDate || wide) return null;
    for (const it of items) {
      if (!('hit' in it) || it.hit.type !== 'event' || it.hit.match === 'meaning' || !it.hit.occurrence_id) continue;
      const o = ctx.occurrences.get(it.hit.occurrence_id);
      if (o && !o.cancelled_at && o.end_at >= nowIso) return { key: it.key, h: it.hit, o };
    }
    return null;
  }, [items, ctx, nowIso, byDate, wide]);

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
  const count = (k: Tab) => (k === 'all' ? items.length : items.filter((r) => r.kind === k).length);
  // An einer Grenze (Server je Art, Gerät je Abfrage) gibt es vielleicht mehr: dann „20+“ statt einer Zahl, die
  // vollständig aussieht
  const serverFull = (k: Kind) => hits.filter((h) => h.type === k).length >= limit;
  const capped = (k: Tab): boolean =>
    k === 'all'
      ? ORDER.some(capped)
      : serverFull(k) || (k === 'person' ? people.length > 20 : onDevice.filter((h) => h.type === k).length >= (LOCAL_CAP[k] ?? Infinity));
  const countText = (k: Tab) => `${count(k)}${capped(k) ? '+' : ''}`;
  const canLoadMore = tab !== 'all' && tab !== 'person' && tab !== 'rudel' && serverFull(tab) && limit < SERVER_MAX && !offline;
  const inTab = (it: Item) => tab === 'all' || tab === it.kind;
  const groupsOf = (list: Item[]) =>
    ORDER.filter((k) => tab === 'all' || tab === k)
      .map((k) => {
        const all = list.filter((r) => r.kind === k && r.key !== best?.key);
        // Nur „ähnlich“: Die Art rückt hinter die Arten, in denen das Wort vorkommt
        const word = all.some((r) => !('hit' in r) || r.hit.match !== 'meaning');
        // Ein gewählter Treffer bleibt sichtbar: Antwortet der Server vor dem Gerät, rückt er danach unter „Auf diesem Gerät“,
        // vielleicht hinter die ersten drei; Vorschau und Enter sprängen sonst auf einen anderen
        return { k, all: all.length, items: tab === 'all' ? all.filter((r, i) => i < PREVIEW || (wide && r.key === sel)) : all, word };
      })
      .filter((g) => g.all > 0)
      .sort((a, b) => Number(b.word) - Number(a.word));
  const localGroups = groupsOf(localItems);
  const serverGroups = groupsOf(serverItems);

  // Nach Datum (C): Heute, Kommende, Vergangene über alle Arten; Personen und Gruppen haben kein Datum
  const timeline = useMemo(() => {
    if (!byDate) return [];
    const today = localDate(nowIso);
    const dated = items.filter((it): it is Item & { hit: Hit } => 'hit' in it && inTab(it));
    const at = (it: { hit: Hit }) => it.hit.at ?? '';
    const day = dated.filter((it) => at(it) && localDate(at(it)) === today).sort((a, b) => at(a).localeCompare(at(b)));
    const coming = dated.filter((it) => at(it) > nowIso && localDate(at(it)) !== today).sort((a, b) => at(a).localeCompare(at(b)));
    const past = dated.filter((it) => !day.includes(it) && !coming.includes(it)).sort((a, b) => at(b).localeCompare(at(a)));
    return (
      [
        ['today', day],
        ['coming', coming],
        ['past', past],
      ] as const
    ).filter(([, list]) => list.length);
  }, [byDate, items, nowIso, tab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reihenfolge wie gezeigt: für die Vorschau und ↑ ↓ am Desktop
  const shown = useMemo(
    () => (byDate ? timeline.flatMap(([, list]) => list) : [...localGroups, ...serverGroups].flatMap((g) => g.items)),
    [byDate, timeline, localGroups, serverGroups],
  );
  const current = shown.some((it) => it.key === sel) ? sel : (shown[0]?.key ?? null);
  const select = useMemo(() => ({ selected: wide ? current : null, onSelect: wide ? setSel : null }), [wide, current]);

  useEffect(() => {
    if (!wide || Platform.OS !== 'web' || sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
      // Nur aus dem Suchfeld oder ohne Fokus: Knöpfe der Leiste behalten Enter
      const el = document.activeElement as HTMLElement | null;
      if (el && el !== document.body && el.dataset?.testid !== 'search-input') return;
      const i = shown.findIndex((it) => it.key === current);
      if (e.key === 'Enter') {
        const to = i >= 0 ? itemTarget(shown[i]) : null;
        if (to) {
          e.preventDefault();
          router.push(to as never);
        }
        return;
      }
      e.preventDefault();
      const next = shown[Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) setSel(next.key);
    };
    // In der Capture-Phase: das Textfeld von react-native-web hält Tastendrücke auf (stopPropagation)
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [wide, shown, current, sheet]);

  const authorName = filters.author ? ctx.members.get(filters.author)?.display_name : null;
  const groupName = filters.rudel ? (groupsAll.find((r) => r.id === filters.rudel)?.name ?? terms.group.one) : null;
  const visible = items.filter(inTab).length;
  const widen = active && !searching && (filtered || tab !== 'all') && visible < 3;
  const serverPending = active && searching && !items.length;

  // Filter erst, wenn es etwas zu filtern gibt; ein gesetzter bleibt sichtbar, sonst ließe er sich nicht mehr lösen
  const showFilters = filtered || (active && items.length > 0);
  const chips = !showFilters ? null : (
    <>
      <FilterChip
        testID="search-filter-range"
        icon={CalendarDays}
        label={tr('search.filter.range')}
        value={rangeLabel(filters, locale) || null}
        onPress={() => setSheet('range')}
        onClear={() => setFilters((f) => ({ ...f, from: undefined, to: undefined }))}
      />
      <FilterChip testID="search-filter-group" icon={Users} label={terms.group.one} value={groupName} onPress={() => setSheet('group')} onClear={() => setFilters((f) => ({ ...f, rudel: undefined }))} />
      <FilterChip
        testID="search-filter-person"
        icon={User}
        label={tr('search.filter.person')}
        value={filters.author ? tr('search.filter.byName', { name: authorName ?? terms.member.one }) : null}
        onPress={() => setSheet('person')}
        onClear={() => setFilters((f) => ({ ...f, author: undefined }))}
      />
    </>
  );
  const sortToggle = (
    <Segmented
      compact
      value={byDate ? 'date' : 'best'}
      onChange={(k) => setFilters((f) => ({ ...f, sort: k === 'date' ? 'date' : undefined }))}
      options={[
        { key: 'best', testID: 'search-sort-best', label: tr('search.sort.best') },
        { key: 'date', testID: 'search-sort-date', label: tr('search.sort.date') },
      ]}
    />
  );
  const tabOptions = TABS.filter((k) => k === 'all' || count(k) > 0 || tab === k).map((k) => ({
    key: k,
    testID: `search-tab-${k}`,
    label: tr('search.tabCount', { label: k === 'all' ? tr('search.all') : label[k], count: countText(k) }),
  }));
  const rows = (list: Item[]) =>
    list.map((it) => (
      <ItemKey.Provider key={it.key} value={it.key}>
        <ItemView it={it} ctx={ctx} words={words} localWords={localWords} nowIso={nowIso} />
      </ItemKey.Provider>
    ));
  const groupBlock = (g: ReturnType<typeof groupsOf>[number], prefix: string) => (
    <View key={g.k} testID={`${prefix}${g.k}`}>
      <View style={styles.ghead}>
        <Text accessibilityRole="header" style={{ flex: 1, fontFamily: FAMILY.display, fontSize: FS.xl - 2, color: t.text }}>
          {label[g.k]}
        </Text>
        {tab === 'all' && count(g.k) > g.items.length ? (
          <Pressable testID={`search-more-${g.k}`} accessibilityRole="button" onPress={() => setTab(g.k)} hitSlop={8} style={(s) => [s.pressed && { opacity: 0.7 }]}>
            <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: accentText(t) }}>{tr('search.more', { count: countText(g.k) })}</Text>
          </Pressable>
        ) : null}
      </View>
      {rows(g.items)}
    </View>
  );

  const results = (
    <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
      {best && (tab === 'all' || tab === 'event') ? <BestHit h={best.h} o={best.o} words={words} /> : null}
      {byDate ? (
        timeline.map(([k, list]) => (
          <View key={k} testID={`search-time-${k}`}>
            <SectionHead testID={`search-time-${k}-head`} title={tr(`search.time.${k}`)} />
            {rows(list)}
          </View>
        ))
      ) : (
        <>
          {localGroups.length ? (
            <View testID="search-local">
              <SectionHead testID="search-local-head" title={tr('search.local')} hint={tr('search.localHint')} />
              {localGroups.map((g) => groupBlock(g, 'search-group-'))}
            </View>
          ) : null}
          {active && (serverGroups.length || (searching && localGroups.length) || offline) ? (
            <View testID="search-server">
              <SectionHead testID="search-server-head" title={tr('search.server')} hint={searching && !offline ? tr('search.serverRunning') : undefined} />
              {offline ? <Text style={{ fontSize: FS.md - 1, color: t.muted, marginVertical: 4 }}>{tr('search.needsNet')}</Text> : null}
              {serverGroups.map((g) => groupBlock(g, 'search-server-'))}
            </View>
          ) : null}
        </>
      )}
      {canLoadMore ? (
        <View style={{ alignItems: 'flex-start', paddingTop: 8 }}>
          <Button
            testID="search-load-more"
            kind="secondary"
            label={searching ? tr('search.serverRunning') : tr('search.loadMore')}
            disabled={searching}
            onPress={() => setLimit((n) => Math.min(SERVER_MAX, n + SERVER_PAGE))}
          />
        </View>
      ) : null}
      {widen ? (
        <View testID="search-widen" style={[styles.widen, { borderColor: t.divider }]}>
          <Text style={{ fontSize: FS.md, fontWeight: '600', color: t.text }}>{tr('search.widen.title')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {filters.from || filters.to ? <Button testID="search-widen-range" kind="secondary" label={tr('search.widen.range')} onPress={() => setFilters((f) => ({ ...f, from: undefined, to: undefined }))} /> : null}
            {filters.author ? <Button testID="search-widen-person" kind="secondary" label={tr('search.widen.person')} onPress={() => setFilters((f) => ({ ...f, author: undefined }))} /> : null}
            {filters.rudel ? <Button testID="search-widen-group" kind="secondary" label={tr('search.widen.group', { groups: terms.group.other })} onPress={() => setFilters((f) => ({ ...f, rudel: undefined }))} /> : null}
            {tab !== 'all' ? <Button testID="search-widen-type" kind="secondary" label={tr('search.widen.type')} onPress={() => setTab('all')} /> : null}
          </View>
        </View>
      ) : null}
      {serverPending && !offline ? <Loading label={tr('search.running')} /> : null}
      {active && !searching && items.length === 0 && !failed && !widen ? <EmptyState>{tr('search.emptyHint')}</EmptyState> : null}
    </View>
  );

  const field = (
    <View style={[styles.field, { backgroundColor: t.surface, borderColor: focused ? t.text : t.border }, focused && focusRing(t)]}>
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
        <Pressable testID="search-clear" accessibilityRole="button" accessibilityLabel={tr('search.clear')} onPress={() => {
            void noteSearch(db, term).catch(() => undefined);
            setQ('');
          }} style={styles.clear}>
          <X size={18} color={t.muted} strokeWidth={2} />
        </Pressable>
      ) : null}
    </View>
  );
  const suggestionList = suggestions.length ? (
    <View testID="search-suggestions" accessibilityLabel={tr('search.suggest.label')} style={[styles.suggest, { backgroundColor: t.surface, borderColor: t.divider }]}>
      {suggestions.map((s) => {
        const Icon = s.kind === 'date' ? CalendarDays : s.kind === 'person' ? User : s.kind === 'group' ? Users : SearchIcon;
        const text =
          s.kind === 'date'
            ? tr('search.suggest.date', { label: rangeLabel(s.filters ?? {}, locale) })
            : s.kind === 'person'
              ? tr('search.suggest.person', { name: s.name ?? '' })
              : s.kind === 'group'
                ? tr('search.suggest.group', { name: s.name ?? '' })
                : tr('search.suggest.type', { label: s.type ? label[s.type] : '' });
        return (
          <Pressable
            key={s.key}
            testID={`search-suggest-${s.kind}`}
            accessibilityRole="button"
            onPress={() => applySuggestion(s)}
            style={(st) => [styles.suggestRow, { borderTopColor: t.divider }, (st as { focused?: boolean }).focused && focusRing(t), st.pressed && { opacity: 0.75 }]}
          >
            <Icon size={18} color={t.text} strokeWidth={2} />
            <Text style={{ flex: 1, fontSize: FS.md, color: t.text }}>{text}</Text>
          </Pressable>
        );
      })}
    </View>
  ) : null;
  const notices = (
    <>
      {offline ? (
        <View testID="search-offline" accessibilityRole="alert" style={[styles.notice, { borderColor: t.signal }]}>
          <WifiOff size={18} color={t.signal} strokeWidth={2} />
          <Text style={{ flex: 1, fontSize: FS.md - 1, lineHeight: 20, color: t.text }}>{tr('search.offline')}</Text>
        </View>
      ) : null}
      {failed && !offline ? (
        <Text testID="search-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {tr('search.unavailable')}
        </Text>
      ) : null}
    </>
  );
  const sheets = (
    <>
      {sheet === 'range' ? (
        <RangeSheet
          value={{ from: filters.from, to: filters.to }}
          onApply={(r) => {
            setFilters((f) => ({ ...f, from: r.from, to: r.to }));
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'group' ? (
        <GroupSheet
          onPick={(id) => {
            setFilters((f) => ({ ...f, rudel: id ?? undefined }));
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'person' ? (
        <PersonSheet
          onPick={(id) => {
            setFilters((f) => ({ ...f, author: id ?? undefined }));
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  );

  if (wide)
    return (
      <Screen testID="search" wide>
        <ScreenHeader title={tr('nav.search')} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
          <View style={{ flex: 1, maxWidth: 720 }}>{field}</View>
          {active && items.length ? sortToggle : null}
        </View>
        {suggestionList ? <View style={{ maxWidth: 720, marginLeft: active || chips ? 256 : 0 }}>{suggestionList}</View> : null}
        <View style={styles.columns}>
          <View testID="search-aside" style={[styles.aside, !active && !chips && { display: 'none' }]}>
            {/* „Minimalistisch“: Arten erst mit Treffern, Zeitraum ohne doppelte Überschrift */}
            {!active ? null : (
              <Text accessibilityRole="header" style={[styles.asideHead, { color: t.muted }]}>
                {tr('search.kinds')}
              </Text>
            )}
            <View accessibilityRole="tablist" style={[{ gap: 2 }, !active && { display: 'none' }]}>
              {tabOptions.map((o) => {
                const on = o.key === tab;
                return (
                  <Pressable
                    key={o.key}
                    testID={o.testID}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    aria-selected={on}
                    onPress={() => setTab(o.key)}
                    style={(s) => [styles.asideRow, on && { backgroundColor: calm ? t.surface2 : t.chip }, (s as { focused?: boolean }).focused && focusRing(t)]}
                  >
                    {/* „Minimalistisch“: gewählte Art dunkel und kräftig wie in der Seitenleiste der Verwaltung */}
                    <Text style={{ fontSize: FS.md, fontWeight: on ? (calm ? '900' : '700') : '500', color: on && !calm ? t.onChip : t.text }}>{o.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {calm || !showFilters ? null : (
              <Text accessibilityRole="header" style={[styles.asideHead, { color: t.muted }]}>
                {tr('search.filter.range')}
              </Text>
            )}
            <View style={{ gap: 8, alignItems: 'flex-start' }}>{chips}</View>
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
            {notices}
            {!active ? <SearchStart onPick={setQ} nowIso={nowIso} /> : null}
            <Select.Provider value={select}>{results}</Select.Provider>
          </View>
          <View testID="search-preview-pane" style={[styles.preview, { borderColor: t.divider }, Platform.OS === 'web' && ({ position: 'sticky', top: 16 } as object)]}>
            {active ? <Preview it={shown.find((it) => it.key === current)} ctx={ctx} words={words} localWords={localWords} nowIso={nowIso} /> : null}
          </View>
        </View>
        {sheets}
      </Screen>
    );

  return (
    <Screen testID="search">
      <ScreenHeader title={tr('nav.search')} />
      <View style={styles.wrap}>
        {field}
        {suggestionList}
        {chips ? <View style={styles.chips}>{chips}</View> : null}
        {notices}
        {active && items.length ? (
          // Art und Reihenfolge in einer Zeile (bricht schmal um): darüber stehen schon die Filter
          <View style={styles.toolbar}>
            <Segmented compact value={tab} onChange={setTab} options={tabOptions} />
            {sortToggle}
          </View>
        ) : null}
        {!active ? <SearchStart onPick={setQ} nowIso={nowIso} /> : null}
        {results}
      </View>
      {sheets}
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { maxWidth: 720, width: '100%', gap: 12 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 14, paddingRight: 6, borderRadius: INPUT_RADIUS, borderWidth: 1 },
  input: { flex: 1, minWidth: 0, fontSize: FS.lg, minHeight: 46 },
  clear: { width: 44, height: 44, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 8 },
  suggest: { borderRadius: CARD_RADIUS, borderWidth: 1, overflow: 'hidden' },
  suggestRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  shead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, marginTop: 18 },
  ghead: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 12, marginBottom: 4 },
  widen: { marginTop: 16, padding: 14, borderRadius: CARD_RADIUS, borderWidth: 1, gap: 10 },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: 24, marginTop: 8 },
  aside: { width: 232, gap: 8 },
  asideHead: { fontSize: FS.sm, fontWeight: '700', marginTop: 12 },
  asideRow: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: INPUT_RADIUS },
  preview: { width: 380, borderLeftWidth: 1, paddingLeft: 24, gap: 12 },
  hit: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 11, paddingHorizontal: 4, borderBottomWidth: 1, borderRadius: CARD_RADIUS },
  main: { flex: 1, minWidth: 0, gap: 3 },
  iconBox: { width: 40, height: 40, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  thumb: { width: 48, height: 48, borderRadius: RADIUS, overflow: 'hidden', flexShrink: 0 },
  square: { width: 10, height: 10, borderRadius: 2 },
  tile: { width: 48, paddingVertical: 4, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', flexShrink: 0 },
  seat: { width: 11, height: 11, borderRadius: 3, borderWidth: 1.5 },
  best: { borderRadius: CARD_RADIUS, overflow: 'hidden', marginBottom: 6 },
  band: { minHeight: 104, paddingHorizontal: 14, paddingTop: 12, flexDirection: 'row', alignItems: 'flex-end', gap: 12, overflow: 'hidden' },
});
