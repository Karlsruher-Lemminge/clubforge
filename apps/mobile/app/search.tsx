/**
 * Suche (SPEC-v2 § 6, Entwurf „Suchergebnisse“): Termine, Nachrichten, Neuigkeiten, Mitfahrten und Dateien über den
 * Server (pg_search, Rechte per RLS, braucht eine Verbindung), Personen und Gruppen aus der lokalen Datenbank (auch
 * offline). Der Server liefert IDs, einen Ausschnitt um die Fundstelle und die Fundart; was man an einem Treffer erkennt
 * (Datum, Gruppenfarbe, eigene Antwort, Plätze, Strecke, Person und Unterhaltung), kommt vom Gerät. Ein Tipp springt zum
 * Termin, in die Unterhaltung oder zur Neuigkeit (F-SRCH-01 AK5).
 *
 * Eine Liste je Art (Entwurf „Suche: heute und neu“): Was auf dem Gerät liegt, steht sofort da, Älteres vom Server reiht
 * sich ein. „Beste zuerst“ gilt für beide gleich (core `compareHits`): Wortanfang vor Synonym vor mitten im Wort, Titel vor
 * Text, dann das zeitlich Nächste; der nächste passende Termin hat die Antwort direkt dabei. Am Handy liegen alle Filter
 * hinter einem Knopf, gesetzte bleiben als Knopf sichtbar.
 *
 * Entwurf „Suche verfeinern“: Zeitraum, Gruppe und Person filtern auf Gerät und Server (A2), auch ohne Suchwort („alles von
 * Nora“, nur vom Gerät); was beim Tippen nach einem Filter klingt, steht als Vorschlag da (B, nur auf Tipp übernommen). „Nach
 * Datum“ ordnet nach Heute, Kommende, Vergangene (C1), am Desktop steht rechts die Vorschau, ↑ ↓ und Enter wählen und
 * öffnen (C2).
 */
import {
  addDays,
  byRank,
  cap,
  clearSearches,
  compareHits,
  type CommitmentStatus,
  dateLocale,
  filterParams,
  filtersFromParams,
  fmtAscent,
  fmtBytes,
  fmtClock,
  fmtDay,
  fmtNear,
  fmtDistance,
  fmtTime,
  fmtWhen,
  foldedHit,
  hasFilters,
  highlightParts,
  isHeld,
  localDate,
  MATCH_RANK,
  mondayOf,
  noteSearch,
  personTerm,
  placeLabel,
  Q_RECENT_SEARCHES,
  Q_RECENT_WRITERS,
  Q_SEARCH_VOCABULARY,
  rangeLabel,
  RESULT_ORDER,
  routeSummary,
  type SearchFilters,
  searchWords,
  seats,
  setCommitment,
  similarQueries,
  startsWords,
  statusLabel,
  suggest,
  type Suggestion,
  todayValue,
} from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, type TextStyle, useWindowDimensions, View } from 'react-native';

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
  useMyBlocks,
  useMyRudel,
  useNowIso,
  useSearchContext,
  useNotYetOpen,
} from '../src/data';
import { useI18n } from '../src/i18n';
import { type Browse, deviceHits, type Hit, hitRank, hitTarget, SERVER_MAX, SERVER_PAGE, useBrowse, useServerSearch, useWordGroups } from '../src/search';
import { useMe } from '../src/session';
import { conversationTitle } from '../src/ui/chat';
import { FAMILY, FS } from '../src/ui/fonts';
import { AtSign, CalendarDays, Car, ChevronRight, FileText, History, type IconType, ImageIcon, MessageCircle, Newspaper, Plug, RouteIcon, Search as SearchIcon, SlidersHorizontal, User, Users, VideoIcon, WifiOff, X } from '../src/ui/icons';
import { Photo } from '../src/ui/image-viewer';
import { GroupAvatar } from '../src/ui/group-icon';
import { Avatar, Button, EmptyState, GroupChips, Loading, NarrowPane, RsvpBar, Screen, ScreenHeader, Segmented, Tag, Text, TextInput } from '../src/ui/kit';
import { useRemembered } from '../src/ui/remember';
import { RideHint } from '../src/ui/rides';
import { RouteLine } from '../src/ui/route-map';
import { FilterChip, FilterSheet, GroupSheet, PersonSheet, RangeSheet } from '../src/ui/search-sheets';
import { accentText, CARD_RADIUS, focusRing, INPUT_RADIUS, RADIUS, useTheme } from '../src/ui/theme';
import { PlayBadge } from '../src/ui/video';

type Kind = 'event' | 'message' | 'news' | 'ride' | 'file' | 'person' | 'rudel';
/** Reihenfolge wie `RESULT_ORDER` (core), dort heißt die Gruppe `group`. */
const ORDER: Kind[] = RESULT_ORDER.map((k) => (k === 'group' ? 'rudel' : k));
/** So viele Treffer je Art stehen unter „Alle“; „Alle N“ öffnet die Art. */
const PREVIEW = 3;
/** Grenzen der Suche auf dem Gerät (`Q_LOCAL_SEARCH_*`): wer sie erreicht, hat vielleicht mehr (Personen: 20 gezeigt). */
const LOCAL_CAP: Partial<Record<Kind, number>> = { event: 300, message: 50, news: 30 };
const HEX = /^#[0-9a-f]{6}$/i;

type Item = { kind: Kind; key: string } & ({ hit: Hit } | { person: DirectoryRow } | { rudel: RudelRow });
type Context = ReturnType<typeof useSearchContext>;

/** Text mit markierten Suchwörtern (AA-Paare aus dem Thema; im Dunkeln getönt, die Chip-Fläche hebt sich dort kaum ab). */
function Marked({ text, words, style, lines, inside }: { text: string; words: string[]; style: TextStyle; lines?: number; inside?: boolean }) {
  const t = useTheme();
  const parts = highlightParts(text, words, inside);
  return (
    <Text numberOfLines={lines} style={style}>
      {parts.map((p, i) =>
        p.mark ? (
          <Text key={i} style={{ backgroundColor: t.dark ? t.tint : t.chip, color: t.dark ? t.onTint : t.onChip, fontWeight: '700' }}>
            {p.text}
          </Text>
        ) : (
          p.text
        ),
      )}
    </Text>
  );
}

const hasMark = (text: string, words: string[], inside = false) => highlightParts(text, words, inside).some((p) => p.mark);

/** Was in diesem Treffer zu markieren ist: die Suchwörter samt Synonymen und die Wörter, die der Server dazu nennt. */
const marksOf = (h: Hit, words: string[]) => (h.marks?.length ? [...words, ...h.marks] : words);

/** Kommt das Suchwort selbst nicht vor, sagt ein leiser Hinweis, warum der Treffer dasteht. */
function Why({ h }: { h: Hit }) {
  const { t: tr } = useI18n();
  const why = h.match === 'meaning' ? 'similar' : h.reason;
  if (!why) return null;
  return (
    <View accessible accessibilityLabel={tr(`search.${why}Hint`)} testID={`search-${why}`} style={{ alignSelf: 'flex-start' }}>
      <Tag tone="dashed" label={tr(`search.${why}`)} />
    </View>
  );
}

/** Am Desktop wählt ein Tipp den Treffer für die Vorschau, statt ihn zu öffnen (C2). */
const Select = createContext<{ selected: string | null; onSelect: ((key: string) => void) | null }>({ selected: null, onSelect: null });
const ItemKey = createContext<string | null>(null);

/** Zeile eines Treffers: tippbar, wenn es ein Ziel gibt. */
function HitRow({ testID, to, children, dim, plain }: { testID: string; to: string | null; children: ReactNode; dim?: boolean; plain?: boolean }) {
  const t = useTheme();
  const { selected, onSelect } = useContext(Select);
  const key = useContext(ItemKey);
  const pick = onSelect && key ? () => onSelect(key) : null;
  const on = !!key && selected === key;
  const style = [styles.hit, { borderBottomColor: t.divider }, dim && { opacity: 0.62 }, plain && { borderBottomWidth: 0 }, on && { backgroundColor: t.surface }];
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
  return (
    <View style={[styles.iconBox, { backgroundColor: t.surface }]}>
      <Icon size={20} color={t.text} strokeWidth={2} />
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

/** Strecke als „21,4 km · 380 hm“ aus der Abfragespalte `route_badge`. */
function routeStats(raw: string | null | undefined): { distance_m: number; ascent_m: number; has_profile: number; is_loop: number } | null {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------- Termin mit Antwort

/** Eigene Antwort mit Belegung und Mitfahrten. */
function Answer({ o }: { o: SearchOccurrenceRow }) {
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const db = usePowerSync();
  const me = useMe();
  const s = useTextStyles();
  const closed = Date.now() >= new Date(o.start_at).getTime() - o.rsvp_deadline_min * 60_000;
  const early = useNotYetOpen(o.rsvp_opens_at);
  const options: CommitmentStatus[] = o.allow_maybe ? ['going', 'maybe', 'declined'] : ['going', 'declined'];
  return (
    <View style={{ gap: 8 }}>
      <RsvpBar options={options} value={o.my_status} onSelect={(st) => void setCommitment(db, me, o.id, st)} isDisabled={(st) => (closed || early) && st !== 'declined'} />
      {early && o.rsvp_opens_at ? <Text style={s.sub}>{tr('calendar.signupFrom', { day: fmtDay(o.rsvp_opens_at, dl), time: fmtTime(o.rsvp_opens_at, dl) })}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4 }}>
        <Text style={s.sub}>{seats(o, locale)?.text ?? ''}</Text>
        <RideHint o={o} />
      </View>
    </View>
  );
}

/** Bester Treffer: der nächste Termin zum Suchwort, als Zeile wie die übrigen mit der Antwort darunter. */
function BestHit({ h, o, words, nowIso }: { h: Hit; o: SearchOccurrenceRow; words: string[]; nowIso: string }) {
  const t = useTheme();
  return (
    <View testID="search-best" style={{ borderBottomWidth: 1, borderBottomColor: t.divider, paddingBottom: 12 }}>
      <EventHit h={h} o={o} words={marksOf(h, words)} nowIso={nowIso} plain />
      <Answer o={o} />
    </View>
  );
}

/**
 * Vorschau eines Termins am Desktop: Tag, Uhrzeit und Strecke, darunter Titel, Gruppen und die Antwort direkt (neben, nicht
 * in der tippbaren Fläche).
 */
function EventPreview({ h, o, words }: { h: Hit; o: SearchOccurrenceRow; words: string[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const s = useTextStyles();
  const groups = eventGroups(o);
  const route = routeStats(o.route_badge);
  const place = placeLabel(o, tr('calendar.video.name'));
  return (
    <View style={[styles.best, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Pressable
        testID="search-hit"
        accessibilityRole="button"
        onPress={() => router.push(`/events/${o.id}`)}
        style={(st) => [(st as { focused?: boolean }).focused && focusRing(t), st.pressed && { opacity: 0.85 }]}
      >
        <View style={styles.band}>
          {o.route_line ? (
            <View style={[StyleSheet.absoluteFill, { opacity: 0.55 }]} pointerEvents="none">
              <RouteLine line={o.route_line} height={104} markers={false} weight={5} color={t.border} label={tr('search.routeLabel', { name: o.title })} />
            </View>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.muted }}>{fmtNear(o.start_at, dl)}</Text>
            <Text style={{ fontFamily: FAMILY.display, fontSize: 40, lineHeight: 44, color: t.text, fontVariant: ['tabular-nums'] }}>{fmtTime(o.start_at, dl)}</Text>
          </View>
          {route ? (
            <View style={{ alignItems: 'flex-end', paddingBottom: 8 }}>
              <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 30, color: t.text }}>{fmtDistance(route.distance_m, locale)}</Text>
              {route.has_profile ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{fmtAscent(route.ascent_m, locale)}</Text> : null}
            </View>
          ) : null}
        </View>
        <View style={{ paddingHorizontal: 14, paddingTop: 12, gap: 4 }}>
          <Marked text={o.title} words={words} inside={h.inside} style={{ fontSize: FS.xl, lineHeight: 25, fontWeight: '700', color: t.text }} />
          {groups.length ? <GroupChips groups={groups} /> : null}
          {place ? <Marked text={place} words={words} inside={h.inside} style={s.sub} lines={1} /> : null}
          {!hasMark(o.title, words, h.inside) && h.snippet ? <Marked text={h.snippet} words={words} inside={h.inside} style={s.sub} lines={2} /> : null}
        </View>
      </Pressable>
      <View style={{ padding: 14, paddingTop: 10 }}>
        <Answer o={o} />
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

function EventHit({ h, o, words, nowIso, plain }: { h: Hit; o?: SearchOccurrenceRow; words: string[]; nowIso: string; plain?: boolean }) {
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
          <Marked text={h.title} words={words} inside={h.inside} style={s.title} />
          {h.at ? (
            <Text testID="search-hit-date" numberOfLines={1} style={s.sub}>
              {fmtWhen(h.at, dl)}
            </Text>
          ) : null}
          {h.snippet ? <Marked text={h.snippet} words={words} inside={h.inside} style={s.sub} lines={2} /> : null}
          <Why h={h} />
        </View>
      </HitRow>
    );
  const past = o.end_at < nowIso;
  const groups = eventGroups(o);
  const own = groups[0] ? tone(groups[0].id, groups[0].color) : null;
  const square = [own, tone(null, o.color)].find((c) => HEX.test(c ?? '')) ?? null;
  const where = groups.length ? groups.map((g) => g.name).join(', ') : (placeLabel(o, tr('calendar.video.name')) ?? '');
  const meta = past ? [tr('search.past'), seats({ going: o.going, guests: o.guests }, locale)?.text ?? ''] : [where, fmtTime(o.start_at, dl)];
  return (
    <HitRow testID="search-hit" to={`/events/${o.id}`} dim={past} plain={plain}>
      <DateTile iso={o.start_at} />
      <View style={styles.main}>
        <Marked
          text={o.title}
          words={words}
          inside={h.inside}
          style={{ ...s.title, textDecorationLine: o.cancelled_at ? 'line-through' : 'none', color: o.cancelled_at ? t.muted : t.text }}
        />
        {/* Marke unter dem Titel, nicht daneben: Lange Titel brächen sonst mitten im Wort um */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
            {square && !past ? <View style={[styles.square, { backgroundColor: square }]} /> : null}
            <Text numberOfLines={1} style={[s.sub, { flexShrink: 1 }]}>
              {meta.filter(Boolean).join(', ')}
            </Text>
          </View>
          {o.cancelled_at ? (
            <Tag tone="signal" label={tr('calendar.cancelled')} />
          ) : o.my_status && !past && !plain ? (
            <Tag tone={o.my_status === 'going' ? 'chip' : o.my_status === 'declined' ? 'outline' : 'muted'} label={statusLabel(o.my_status, locale)} />
          ) : null}
        </View>
        {!hasMark(o.title, words, h.inside) && h.snippet ? <Marked text={h.snippet} words={words} inside={h.inside} style={s.sub} lines={2} /> : null}
        <Why h={h} />
      </View>
    </HitRow>
  );
}

/** Freie Plätze als Kästchen: belegt gefüllt, frei mit Rahmen in der Farbe für „dabei“. */
function RideSeats({ seats, taken }: { seats: number; taken: number }) {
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
  const title = r?.driver && at ? tr('search.rideBy', { driver: r.driver, day: fmtDay(at, dl), time: fmtTime(at, dl) }) : h.title || cap(terms.event.one);
  const point = r?.meeting_point;
  const where = r
    ? [point ? tr('search.rideFrom', { point }) : '', h.title ? tr('search.rideTo', { event: h.title }) : ''].filter(Boolean).join(', ')
    : [at ? tr('search.rideAt', { day: fmtDay(at, dl), time: fmtTime(at, dl) }) : '', h.snippet].filter(Boolean).join(', ');
  return (
    <HitRow testID="search-hit-ride" to={hitTarget(h)}>
      <IconBox icon={Car} />
      <View style={styles.main}>
        <Text style={s.title}>{title}</Text>
        {where ? <Marked text={where} words={words} inside={h.inside} style={s.sub} lines={2} /> : null}
        {r && !hasMark(where, words, h.inside) && hasMark(h.snippet, words, h.inside) ? <Marked text={h.snippet} words={words} inside={h.inside} style={s.sub} lines={1} /> : null}
        {r ? <RideSeats seats={r.seats} taken={r.taken} /> : null}
        <Why h={h} />
      </View>
    </HitRow>
  );
}

function MessageHit({ h, c, author, words, pending }: { h: Hit; c?: SearchConversationRow; author?: { display_name: string; avatar_color: string | null }; words: string[]; pending: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const terms = useAllTerms();
  const s = useTextStyles();
  const place = c ? tr('search.inConversation', { name: conversationTitle(c, tr, terms, locale) }) : '';
  const head = [h.at ? fmtNear(h.at, dl) : '', place].filter(Boolean).join(', ');
  return (
    <HitRow testID="search-hit" to={hitTarget(h)}>
      <Avatar id={h.author_id} name={author?.display_name} color={author?.avatar_color} size={40} icon={author ? undefined : h.source_name ? Plug : MessageCircle} />
      <View style={styles.main}>
        {pending && !author && !h.source_name ? (
          <View style={{ height: 19, justifyContent: 'center' }}>
            <View style={{ width: 140, height: 10, borderRadius: 5, backgroundColor: t.surface2 }} />
          </View>
        ) : (
        <Text numberOfLines={1} style={s.sub}>
          <Text style={{ fontWeight: '700', color: t.text }}>{author?.display_name ?? h.source_name ?? tr('search.message')}</Text>
          {head ? ` ${head}` : ''}
        </Text>
        )}
        <Marked text={h.snippet} words={words} inside={h.inside} style={s.body} lines={2} />
        <Why h={h} />
      </View>
    </HitRow>
  );
}

function NewsHit({ h, author, words }: { h: Hit; author?: { display_name: string }; words: string[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const s = useTextStyles();
  const head = [h.at ? fmtNear(h.at, dateLocale(locale)) : '', author?.display_name].filter(Boolean).join(', ');
  return (
    <HitRow testID="search-hit" to={hitTarget(h)}>
      <IconBox icon={Newspaper} />
      <View style={styles.main}>
        {head ? <Text style={[s.sub, { color: t.muted }]}>{head}</Text> : null}
        <Marked text={h.title} words={words} inside={h.inside} style={s.title} />
        {h.snippet ? <Marked text={h.snippet} words={words} inside={h.inside} style={s.sub} lines={2} /> : null}
        <Why h={h} />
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
    <HitRow testID="search-hit-person" to={`/members/${p.id}`}>
      <Avatar id={p.id} name={p.display_name} color={p.avatar_color} size={40} />
      <View style={styles.main}>
        <Marked text={p.display_name} words={words} style={s.title} />
        <Text numberOfLines={1} style={s.sub}>
          {[p.departments, p.roles].filter(Boolean).join(', ') || cap(terms.member.one)}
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
    <HitRow testID="search-hit-rudel" to={`/groups/${r.id}`}>
      <GroupAvatar id={r.id} name={r.name} color={color} size={40} />
      <View style={styles.main}>
        <Marked text={r.name} words={words} style={s.title} />
        <Text style={s.sub}>{tr('search.groupMembers', { count: r.member_count, group: terms.group.one, member: terms.member.one, members: terms.member.other })}</Text>
        {r.description ? <Marked text={r.description} words={words} style={s.sub} lines={1} /> : null}
      </View>
    </HitRow>
  );
}

function ItemView({ it, ctx, words: all, localWords, nowIso }: { it: Item; ctx: Context; words: string[]; localWords: string[]; nowIso: string }) {
  if ('person' in it) return <PersonHit p={it.person} words={localWords} />;
  if ('rudel' in it) return <GroupHit r={it.rudel} words={localWords} />;
  const h = it.hit;
  const words = marksOf(h, all);
  const folded = foldedHit(h, ctx.files.get(h.id), ctx);
  if (folded) return <FoldedHit h={h} label={folded} />;
  switch (h.type) {
    case 'event':
      return <EventHit h={h} o={h.occurrence_id ? ctx.occurrences.get(h.occurrence_id) : undefined} words={words} nowIso={nowIso} />;
    case 'ride':
      return <RideHit h={h} r={ctx.rides.get(h.id)} words={words} />;
    case 'message':
      return <MessageHit h={h} c={h.conversation_id ? ctx.conversations.get(h.conversation_id) : undefined} author={h.author_id ? ctx.members.get(h.author_id) : undefined} words={words} pending={ctx.pending} />;
    case 'news':
      return <NewsHit h={h} author={h.author_id ? ctx.members.get(h.author_id) : undefined} words={words} />;
    default:
      return <FileHit h={h} a={ctx.files.get(h.id)} words={words} />;
  }
}

// ------------------------------------------------------------------------------------------------- Bildschirm

type Tab = 'all' | Kind;
const TABS: Tab[] = ['all', ...ORDER];
/** Ab dieser Breite steht die Vorschau neben den Treffern (Entwurf C2), auch am Tablet im Querformat. */
const WIDE = 1000;
const OFFLINE_AFTER = 4000;
const NONE = '\u0000';
const NO_GROUPS: string[][] = [];

const nameStarts = (p: DirectoryRow, words: string[]) => startsWords([p.display_name, p.first_name, p.last_name].filter(Boolean).join(' '), words);

/** Rang einer Zeile (core `compareHits`); Personen und Gruppen stehen nur nach ihrem Namen. */
function itemRank(it: Item, groups: string[][]) {
  const words = groups.map((g) => g[0]);
  if ('person' in it) return { rank: nameStarts(it.person, words) ? MATCH_RANK.word : MATCH_RANK.inside, title: true };
  if ('rudel' in it) return { rank: startsWords(it.rudel.name, words) ? MATCH_RANK.word : MATCH_RANK.inside, title: true };
  return hitRank(it.hit, groups);
}

function itemTarget(it: Item): string | null {
  if ('person' in it) return `/members/${it.person.id}`;
  if ('rudel' in it) return `/groups/${it.rudel.id}`;
  return hitTarget(it.hit);
}

/**
 * Wirklich ohne Verbindung? Direkt nach dem Öffnen verbindet die App erst; hat der Server zum Begriff geantwortet, fehlt nichts.
 */
function useOffline(answered: boolean, failed: boolean): boolean {
  const { connected } = useStatus();
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (connected) return;
    const id = setTimeout(() => setLate(true), OFFLINE_AFTER);
    return () => clearTimeout(id);
  }, [connected]);
  return !connected && !answered && (late || failed);
}

function SectionHead({ title, testID }: { title: string; testID: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={styles.shead}>
      <Text accessibilityRole="header" style={{ flexShrink: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>
        {title}
      </Text>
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
      {o && 'hit' in it ? <EventPreview h={it.hit} o={o} words={marksOf(it.hit, words)} /> : <ItemView it={it} ctx={ctx} words={words} localWords={localWords} nowIso={nowIso} />}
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
  if (!hits.length) return <EmptyState icon={what === 'week' ? CalendarDays : what === 'mentions' ? AtSign : FileText} title={tr(`search.browse.${what}Empty`)}>{tr(`search.browse.${what}EmptyHint`)}</EmptyState>;
  return (
    <View testID={`search-browse-${what}-list`}>
      {hits.map((h) => (
        <ItemView key={h.occurrence_id && what === 'week' ? h.occurrence_id : h.id} it={{ kind: h.type, key: h.id, hit: h }} ctx={ctx} words={NO_WORDS} localWords={NO_WORDS} nowIso={nowIso} />
      ))}
    </View>
  );
}
const NO_WORDS: string[] = [];

/** Vor dem Tippen: zuletzt Gesuchtes (nur auf diesem Gerät), drei Listen, nach denen oft gesucht wird, und zwei Beispiele für Filter. */
function SearchStart({ onPick, onFilter, what, setWhat, nowIso }: { onPick: (term: string) => void; onFilter: (f: SearchFilters) => void; what: Browse | null; setWhat: (w: Browse | null) => void; nowIso: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const db = usePowerSync();
  const files = useModule('attachments');
  const recent = useQuery<{ id: string; term: string }>(Q_RECENT_SEARCHES).data;
  const writers = useQuery<{ id: string; name: string | null }>(Q_RECENT_WRITERS, [useMe()]).data;
  const blocked = useMyBlocks().data;
  const writer = writers.find((w) => w.name && !blocked.some((b) => b.member_id === w.id));
  const monday = mondayOf(todayValue());
  const tips: { key: string; icon: IconType; label: string; hint: string; filter: SearchFilters }[] = [
    ...(writer ? [{ key: 'person', icon: User, label: tr('search.tips.person', { name: writer.name! }), hint: tr('search.tips.personHint', { name: writer.name! }), filter: { author: writer.id } }] : []),
    { key: 'week', icon: CalendarDays, label: tr('search.tips.lastWeek'), hint: tr('search.tips.lastWeekHint'), filter: { from: addDays(monday, -7), to: addDays(monday, -1) } },
  ];
  const links: { key: Browse; icon: IconType; label: string }[] = [
    { key: 'week', icon: CalendarDays, label: tr('search.browse.week', { events: terms.event.other }) },
    { key: 'mentions', icon: AtSign, label: tr('search.browse.mentions') },
    ...(files ? [{ key: 'files' as const, icon: FileText, label: tr('search.browse.files') }] : []),
  ];
  const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12, minHeight: 48, borderBottomWidth: 1, borderBottomColor: t.divider };
  const press = (s: { pressed: boolean }) => [row, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.75 }];
  if (what)
    return (
      <View testID="search-browse" style={{ gap: 4 }}>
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
    <View testID="search-start" style={{ gap: 20 }}>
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
      <View testID="search-tips">
        <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.muted, paddingBottom: 6 }}>
          {tr('search.tips.title')}
        </Text>
        {tips.map((l) => (
          <Pressable key={l.key} testID={`search-tip-${l.key}`} accessibilityRole="button" onPress={() => onFilter(l.filter)} style={press}>
            <l.icon size={20} color={t.text} strokeWidth={2} />
            <View style={{ flex: 1, minWidth: 0, paddingVertical: 8 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{l.label}</Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{l.hint}</Text>
            </View>
            <ChevronRight size={18} color={t.faint} strokeWidth={2.2} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Nichts gefunden: ähnliche Wörter aus Titeln und Namen auf dem Gerät und drei Wege, direkt nachzusehen. */
function NothingFound({ q, suggested, onPick, onFiles }: { q: string; suggested: boolean; onPick: (term: string) => void; onFiles: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const files = useModule('attachments');
  const directory = useModule('directory');
  const texts = useQuery<{ text: string }>(Q_SEARCH_VOCABULARY).data;
  const similar = useMemo(() => similarQueries(q, texts.map((r) => r.text)), [q, texts]);
  const ways: { key: string; icon: IconType; label: string; onPress: () => void }[] = [
    { key: 'calendar', icon: CalendarDays, label: tr('nav.calendar'), onPress: () => router.push('/calendar') },
    ...(directory ? [{ key: 'members', icon: Users, label: cap(terms.member.other), onPress: () => router.push('/members') }] : []),
    ...(files ? [{ key: 'files', icon: FileText, label: tr('search.browse.files'), onPress: onFiles }] : []),
  ];
  return (
    <View testID="search-empty" style={{ gap: 20, paddingTop: 12 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
        {q ? tr('search.emptyFor', { q }) : tr('search.emptyFiltered')}
      </Text>
      {suggested ? <Text testID="search-try-filter" style={{ fontSize: FS.md, color: t.muted }}>{tr('search.tryFilter')}</Text> : null}
      {similar.length ? (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('search.didYouMean')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {similar.map((w) => (
              <Button key={w} testID="search-similar-word" kind="secondary" label={w} onPress={() => onPick(w)} />
            ))}
          </View>
        </View>
      ) : null}
      <View>
        <Text style={{ fontSize: FS.md, color: t.muted, paddingBottom: 6 }}>{tr('search.lookDirect')}</Text>
        {ways.map((l) => (
          <Pressable
            key={l.key}
            testID={`search-way-${l.key}`}
            accessibilityRole="button"
            onPress={l.onPress}
            style={(s) => [styles.way, { borderBottomColor: t.divider }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.75 }]}
          >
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
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const nowIso = useNowIso(60_000);
  const { width } = useWindowDimensions();
  const pane = useContext(NarrowPane);
  const wide = width >= WIDE && !pane;
  const params = useLocalSearchParams<{ q?: string; tab?: string; from?: string; to?: string; author?: string; rudel?: string; sort?: string }>();
  const [q, setQ] = useState(typeof params.q === 'string' ? params.q : '');
  const [filters, setFilters] = useState<SearchFilters>(() => filtersFromParams(params));
  const [tab, setTab] = useState<Tab>(() => (TABS.includes(params.tab as Tab) ? (params.tab as Tab) : 'all'));
  const [focused, setFocused] = useState(false);
  const [sheet, setSheet] = useState<'filter' | 'range' | 'group' | 'person' | null>(null);
  // Aus dem Filterblatt geöffnet, führt ein Blatt dorthin zurück
  const [back, setBack] = useState<'filter' | null>(null);
  const [what, setWhat] = useRemembered<Browse | null>('search.browse', null);
  const [sel, setSel] = useState<string | null>(null);
  // Treffer je Art vom Server; „Weitere laden“ hebt sie in Schritten an, ein neuer Begriff oder Filter beginnt von vorn
  const [limit, setLimit] = useState(SERVER_PAGE);
  const term = q.trim();
  const byDate = filters.sort === 'date';
  const filtered = hasFilters(filters);
  // Nur Filter, kein Wort: „alles von Nora“, was davon auf dem Gerät liegt
  const active = term.length >= 2 || (filtered && !term);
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
  const { hits, answered, words: serverWords, failed, searching } = useServerSearch(q, filters, limit);
  useEffect(() => setSel(null), [term]);

  const localWords = useMemo(() => searchWords(term).filter((w) => w.length >= 2), [term]);
  const wordSets = useWordGroups(localWords);
  // Ohne Antwort des Servers: die eingegebenen Wörter mit ihren Synonymen
  const words = useMemo(() => (serverWords.length ? serverWords : wordSets.flat()), [serverWords, wordSets]);

  // Auf dem Gerät: Termine, Nachrichten, Neuigkeiten aus dem Sync; Personen und Gruppen nur ohne Filter
  const local = useLocalSearch(active ? wordSets : NO_GROUPS, filters);
  const people = useDirectory(active && !filtered ? term : NONE, '', '', '').data;
  const mine = useMyRudel().data;
  const discover = useDiscoverRudel().data;
  const groupsAll = useMemo(() => [...mine, ...discover].filter((r, i, a) => a.findIndex((x) => x.id === r.id) === i && r.kind !== 'all_members' && !r.archived_at), [mine, discover]);

  // Vorschläge beim Tippen (B): „von to“ und „von: to“ fragen das Verzeichnis nach „to“
  const by = personTerm(q, locale);
  const named = useDirectory(by.length >= 2 ? by : NONE, '', '', '').data;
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

  const onDevice = useMemo(() => deviceHits(local, wordSets), [local, wordSets]);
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

  const items = useMemo(() => {
    if (!active) return [] as Item[];
    const lower = term.toLowerCase();
    const seen = new Set(onDevice.map((h) => `${h.type}-${h.id}`));
    const loc: Item[] = onDevice.map((h) => ({ kind: h.type, key: `${h.type}-${h.id}`, hit: h }));
    if (!filtered) {
      for (const p of byRank(people, (x) => (nameStarts(x, localWords) ? 0 : 1)).slice(0, 20)) loc.push({ kind: 'person', key: `person-${p.id}`, person: p });
      for (const r of groupsAll) if (r.name.toLowerCase().includes(lower)) loc.push({ kind: 'rudel', key: `rudel-${r.id}`, rudel: r });
    }
    const srv: Item[] = hits.filter((h) => !seen.has(`${h.type}-${h.id}`)).map((h) => ({ kind: h.type, key: `${h.type}-${h.id}`, hit: h }));
    return [...loc, ...srv]
      .map((it) => ({ it, r: itemRank(it, wordSets) }))
      .sort((a, b) => compareHits(a.r, b.r, nowIso))
      .map((x) => x.it);
  }, [active, term, onDevice, hits, people, groupsAll, filtered, localWords, wordSets, nowIso]);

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

  const offline = useOffline(term.length >= 2 && answered === term && !failed, failed);
  const label: Record<Kind, string> = {
    event: cap(terms.event.other),
    message: tr('search.messages'),
    news: tr('search.newsOther'),
    ride: tr('search.rides'),
    file: tr('search.files'),
    person: cap(terms.member.other),
    rudel: cap(terms.group.other),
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
  const groups = ORDER.filter((k) => tab === 'all' || tab === k)
      .map((k) => {
        const all = items.filter((r) => r.kind === k);
        if (best && k === 'event') all.sort((a, b) => Number(b.key === best.key) - Number(a.key === best.key));
        // Ein gewählter Treffer bleibt sichtbar, auch wenn später eingetroffene vor ihm stehen: Vorschau und Enter sprängen
        // sonst auf einen anderen
        const shownHere = tab === 'all' ? all.filter((r, i) => i < PREVIEW || (wide && r.key === sel)) : all;
        return { k, all: all.length, items: shownHere, rank: Math.min(...all.map((r) => itemRank(r, wordSets).rank)) };
      })
      .filter((g) => g.all > 0)
      // Arten mit dem Wort am Wortanfang zuerst; Personen führen nur dann die Liste an
      .sort((a, b) => a.rank - b.rank);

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
    () => (byDate ? timeline.flatMap(([, list]) => list) : groups.flatMap((g) => g.items)),
    [byDate, timeline, groups],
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
  const groupName = filters.rudel ? (groupsAll.find((r) => r.id === filters.rudel)?.name ?? cap(terms.group.one)) : null;
  const visible = items.filter(inTab).length;
  const widen = active && !searching && (filtered || tab !== 'all') && visible < 3;
  const serverPending = active && searching && !items.length;

  const openSheet = (k: 'range' | 'group' | 'person', from: 'filter' | null = null) => {
    setBack(from);
    setSheet(k);
  };
  const setCount = [filters.from || filters.to, filters.rudel, filters.author, byDate].filter(Boolean).length;
  // Breit stehen alle drei Filter da, schmal nur die gesetzten (die übrigen im Blatt „Filter“)
  const chips = !wide && !setCount ? null : (
    <>
      {wide || filters.from || filters.to ? (
      <FilterChip
        testID="search-filter-range"
        icon={CalendarDays}
        label={tr('search.filter.range')}
        value={rangeLabel(filters, locale) || null}
        onPress={() => openSheet('range')}
        onClear={() => setFilters((f) => ({ ...f, from: undefined, to: undefined }))}
      />
      ) : null}
      {wide || filters.rudel ? <FilterChip testID="search-filter-group" icon={Users} label={cap(terms.group.one)} value={groupName} onPress={() => openSheet('group')} onClear={() => setFilters((f) => ({ ...f, rudel: undefined }))} /> : null}
      {wide || filters.author ? (
      <FilterChip
        testID="search-filter-person"
        icon={User}
        label={tr('search.filter.person')}
        value={filters.author ? tr('search.filter.byName', { name: authorName ?? terms.member.one }) : null}
        onPress={() => openSheet('person')}
        onClear={() => setFilters((f) => ({ ...f, author: undefined }))}
      />
      ) : null}
      {!wide && byDate ? <FilterChip testID="search-filter-sort" icon={History} label={tr('search.sort.label')} value={tr('search.sort.date')} onPress={() => setSheet('filter')} onClear={() => setFilters((f) => ({ ...f, sort: undefined }))} /> : null}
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
        {it.key === best?.key ? <BestHit h={best.h} o={best.o} words={words} nowIso={nowIso} /> : <ItemView it={it} ctx={ctx} words={words} localWords={localWords} nowIso={nowIso} />}
      </ItemKey.Provider>
    ));
  const groupBlock = (g: (typeof groups)[number]) => (
    <View key={g.k} testID={`search-group-${g.k}`}>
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

  const notices = (
    <>
      {offline ? (
        <View testID="search-offline" accessibilityRole="alert" style={[styles.note, { flexDirection: 'row', gap: 8 }]}>
          <WifiOff size={16} color={t.muted} strokeWidth={2} />
          <Text style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{tr('search.offline')}</Text>
        </View>
      ) : null}
      {failed && !offline ? (
        <Text testID="search-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {tr('search.unavailable')}
        </Text>
      ) : null}
    </>
  );
  const results = (
    <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
      {byDate ? (
        timeline.map(([k, list]) => (
          <View key={k} testID={`search-time-${k}`}>
            <SectionHead testID={`search-time-${k}-head`} title={tr(`search.time.${k}`)} />
            {rows(list)}
          </View>
        ))
      ) : (
        groups.map(groupBlock)
      )}
      {canLoadMore ? (
        <View style={{ alignItems: 'flex-start', paddingTop: 8 }}>
          <Button
            testID="search-load-more"
            kind="secondary"
            label={searching ? tr('search.stillSearching') : tr('search.loadMore')}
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
      {serverPending && !offline ? <Loading spinner label={tr('search.running')} /> : null}
      {active && !searching && !local.fetching && items.length === 0 && (!failed || offline) && !widen ? (
        <NothingFound
          q={term}
          suggested={suggestions.length > 0}
          onPick={setQ}
          onFiles={() => {
            setWhat('files');
            setQ('');
          }}
        />
      ) : null}
      {searching && items.length && !offline && !canLoadMore ? (
        <Text testID="search-running" style={[styles.note, { fontSize: FS.sm, color: t.muted }]}>
          {tr('search.stillSearching')}
        </Text>
      ) : null}
      {active && !term && items.length ? <Text style={[styles.note, { fontSize: FS.sm, color: t.muted }]}>{tr('search.olderHint')}</Text> : null}
      {notices}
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
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" testID="search-suggestions" accessibilityLabel={tr('search.suggest.label')} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8 }}>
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
            style={(st) => [styles.suggestRow, { backgroundColor: t.tint }, (st as { focused?: boolean }).focused && focusRing(t), st.pressed && { opacity: 0.75 }]}
          >
            <Icon size={16} color={t.onTint} strokeWidth={2.2} />
            <Text numberOfLines={1} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.onTint }}>{text}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  ) : null;
  const sheets = (
    <>
      {sheet === 'filter' ? (
        <FilterSheet filters={filters} onChange={setFilters} groupName={groupName} authorName={authorName ?? null} onOpen={(k) => openSheet(k, 'filter')} onClose={() => setSheet(null)} />
      ) : null}
      {sheet === 'range' ? (
        <RangeSheet
          value={{ from: filters.from, to: filters.to }}
          onApply={(r) => {
            setFilters((f) => ({ ...f, from: r.from, to: r.to }));
            setSheet(back);
          }}
          onClose={() => setSheet(back)}
        />
      ) : null}
      {sheet === 'group' ? (
        <GroupSheet
          onPick={(id) => {
            setFilters((f) => ({ ...f, rudel: id ?? undefined }));
            setSheet(back);
          }}
          onClose={() => setSheet(back)}
        />
      ) : null}
      {sheet === 'person' ? (
        <PersonSheet
          onPick={(id) => {
            setFilters((f) => ({ ...f, author: id ?? undefined }));
            setSheet(back);
          }}
          onClose={() => setSheet(back)}
        />
      ) : null}
    </>
  );

  const start = !active && !term ? <SearchStart onPick={setQ} onFilter={(f) => setFilters((cur) => ({ ...cur, ...f }))} what={what} setWhat={setWhat} nowIso={nowIso} /> : null;
  // Eine Art allein braucht keine Auswahl
  const pills = active && items.length && (tabOptions.length > 2 || tab !== 'all') ? <Segmented compact value={tab} onChange={setTab} options={tabOptions} /> : null;

  if (wide)
    return (
      <Screen testID="search" wide>
        <ScreenHeader title={tr('nav.search')} />
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
            <View style={{ flexGrow: 1, flexBasis: 320, maxWidth: 720 }}>{field}</View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>{chips}</View>
          </View>
          {suggestionList}
          {pills || (active && items.length) ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
              <View style={{ flexShrink: 1, minWidth: 0 }}>{pills}</View>
              {sortToggle}
            </View>
          ) : null}
        </View>
        <View style={styles.columns}>
          <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
            {start}
            <Select.Provider value={select}>{results}</Select.Provider>
          </View>
          {active && shown.length ? (
            <View testID="search-preview-pane" style={[styles.preview, { width: width < 1200 ? 320 : 380, borderColor: t.divider }, Platform.OS === 'web' && ({ position: 'sticky', top: 16 } as object)]}>
              <Preview it={shown.find((it) => it.key === current)} ctx={ctx} words={words} localWords={localWords} nowIso={nowIso} />
            </View>
          ) : null}
        </View>
        {sheets}
      </Screen>
    );

  return (
    <Screen testID="search">
      <ScreenHeader title={tr('nav.search')} />
      <View style={styles.wrap}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0 }}>{field}</View>
          <Pressable
            testID="search-filter"
            accessibilityRole="button"
            accessibilityLabel={setCount ? tr('search.filter.count', { count: setCount }) : tr('search.filter.open')}
            onPress={() => setSheet('filter')}
            style={(s) => [styles.filter, { borderColor: setCount ? t.text : t.border, backgroundColor: t.surface }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.75 }]}
          >
            <SlidersHorizontal size={20} color={t.text} strokeWidth={2} />
          </Pressable>
        </View>
        {suggestionList}
        {chips ? <View style={styles.chips}>{chips}</View> : null}
        {pills}
        {start}
        {results}
      </View>
      {sheets}
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', gap: 12 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 14, paddingRight: 6, borderRadius: INPUT_RADIUS, borderWidth: 1 },
  input: { flex: 1, minWidth: 0, fontSize: FS.lg, minHeight: 46 },
  clear: { width: 44, height: 44, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  note: { marginTop: 14 },
  filter: { width: 50, height: 50, borderRadius: INPUT_RADIUS, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  way: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, borderBottomWidth: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  suggestRow: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12, borderRadius: 22, maxWidth: 320 },
  shead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, marginTop: 18 },
  ghead: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 12, marginBottom: 4 },
  widen: { marginTop: 16, padding: 14, borderRadius: CARD_RADIUS, borderWidth: 1, gap: 10 },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: 24, marginTop: 8 },
  preview: { borderLeftWidth: 1, paddingLeft: 24, gap: 12 },
  hit: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 11, paddingHorizontal: 4, borderBottomWidth: 1, borderRadius: CARD_RADIUS },
  main: { flex: 1, minWidth: 0, gap: 3 },
  iconBox: { width: 40, height: 40, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  thumb: { width: 48, height: 48, borderRadius: RADIUS, overflow: 'hidden', flexShrink: 0 },
  square: { width: 10, height: 10, borderRadius: 2 },
  tile: { width: 48, paddingVertical: 4, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', flexShrink: 0 },
  seat: { width: 11, height: 11, borderRadius: 3, borderWidth: 1.5 },
  best: { borderRadius: CARD_RADIUS, overflow: 'hidden', marginBottom: 6 },
  band: { paddingHorizontal: 14, paddingTop: 12, flexDirection: 'row', alignItems: 'flex-end', gap: 12, overflow: 'hidden' },
});
