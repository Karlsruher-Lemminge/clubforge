/**
 * Kalender (Entwurf „Startblock“): oben der nächste eigene Start, die Woche als Leiste und eine kompakte Zeile mit den
 * Neuigkeiten, darunter die Termine nach Tagen. Am Handy schwebt „Termin anlegen“ über der Reiterleiste; ab Tablet-Breite
 * steht die Aktion im Kopf, dazu die Wochenansicht als Standard. Die Monatsansicht gibt es überall (am Handy über den Knopf
 * im Kopf).
 * Wochen wechseln (Entwurf „Wochenwechsel“): Bausteine in `src/ui/week-nav.tsx`.
 */
import {
  addDays,
  addMonths,
  CALENDAR_MINE,
  dateLocale,
  fmtDateValue,
  fmtDayLong,
  fmtMonth,
  fmtTime,
  isMyOccurrence,
  isoWeek,
  localDate,
  monthGrid,
  monthsBetween,
  statusLabel,
  weekRange,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';

import { eventGroups, type UpcomingRow, useCanCreateEvent, useDismissed, useNowIso, useUpcoming } from '../src/data';
import { useI18n } from '../src/i18n';
import { daysBetween, dayParts, untilStart } from '../src/ui/dates';
import { FAMILY, FS } from '../src/ui/fonts';
import { CalendarDays, Check, ChevronLeft, ChevronRight, ListIcon, Plus } from '../src/ui/icons';
import { OpenPolls } from '../src/ui/poll';
import { RulesPrompt } from '../src/ui/report';
import { Button, CHROME_TEXT_MAX, EmptyState, GroupChips, IconButton, PrimaryAction, Screen, ScreenHeader, ScreenScroll, Segmented, StatusPill, Tag, Text } from '../src/ui/kit';
import { calendarStart, dayStartIso, JumpSheet, Legend, MiniMonth, useSlide, useWeekKeys, weekBounds, weekMonday, WeekStrip } from '../src/ui/week-nav';
import { type ArchiveState, useArchiveCut, useCalendarRange, useEarliestDay } from '../src/archive';
import { useAllTerms, useModule, useModules } from '../src/club-config';
import { useNewsHome, useNewsTargets } from '../src/news';
import { newsMeta } from '../src/ui/news';
import { CalendarGroupsHint } from '../src/ui/calendar-groups';
import { PreviewCard, type PreviewRow, PreviewToggle, usePreviews, usePreviewsShown } from '../src/ui/event-preview';
import { ExtCards } from '../src/ui/extensions';
import { useWeekSide, useWidthClass } from '../src/ui/layout';
import { OnboardingGate } from '../src/ui/onboarding';
import { accentText, focusRing, RADIUS, statusDot, type Theme, useTheme } from '../src/ui/theme';
import { RouteBadge } from '../src/ui/occurrence-attachments';
import { RideHint } from '../src/ui/rides';

const DAY = 86_400_000;
const HEX = /^#[0-9a-f]{6}$/i;
/** Startseite: „Wichtig“ steht so lange oben, die neueste Neuigkeit so lange darunter. */
const NEWS_IMPORTANT_DAYS = 14;
const NEWS_HOME_DAYS = 30;

type Tr = ReturnType<typeof useI18n>['t'];

/** „Meine Termine“ je Gerät und Verein merken (lokale Tabelle `dismissed_banner` wie die Vorschau-Einstellung). */
function useCalendarMine(): [boolean, (mine: boolean) => void] {
  const db = usePowerSync();
  const mine = useDismissed().has(CALENDAR_MINE);
  const set = (on: boolean) =>
    void (on
      ? db.execute('INSERT OR REPLACE INTO dismissed_banner (id, dismissed_at) VALUES (?, ?)', [CALENDAR_MINE, new Date().toISOString()])
      : db.execute('DELETE FROM dismissed_banner WHERE id = ?', [CALENDAR_MINE]));
  return [mine, set];
}

/** Gedrückt und Fokus (Web) wie die Bausteine im Kit. */
const pressed = (t: Theme) => (s: { pressed: boolean; focused?: boolean }) => [s.focused ? focusRing(t) : null, s.pressed ? { opacity: 0.8 } : null];

export default function Calendar() {
  const modules = useModules();
  const { t: tr } = useI18n();
  const t = useTheme();
  // Ab Tablet-Breite Liste, Woche und Monat zur Wahl, die Woche als Standard (F-EVT-01 AK2); am Handy Liste und Monat
  const size = useWidthClass();
  const wide = size !== 'phone';
  const [mode, setMode] = useState<'list' | 'week' | 'month'>(() => (wide ? 'week' : 'list'));
  const canCreate = useCanCreateEvent();
  const E = useAllTerms().event;
  // Fenster bewusst fest beim ersten Rendern, sonst würde die Abfrage bei jedem Rendern neu starten
  const [range] = useState(() => {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: new Date(from.getTime() + 90 * DAY).toISOString(), today: localDate(from.toISOString()) };
  });
  const upcoming = useUpcoming(range.from, range.to);
  // Terminvorschau anderer Gruppen (Migration 0032): unter den echten Terminen des Tages, abschaltbar je Gerät
  const previews = usePreviews(range.from, range.to);
  const [showPreviews, setShowPreviews] = usePreviewsShown();
  const [mine, setMine] = useCalendarMine();
  // Woche der Leiste (0 = laufende). Abseits davon beginnt die Liste am Montag dieser Woche statt heute; eigene
  // Abfrage, in der laufenden Woche leer (dort gilt `upcoming`, keine zweite Beobachtung derselben Zeilen)
  const [offset, setOffset] = useState(0);
  const [jump, setJump] = useState(false);
  // Tag, zu dem die Liste scrollen soll; `n` zählt mit, damit derselbe Tag nochmal scrollt
  const [focus, setFocus] = useState<{ key: string; n: number } | null>(null);
  const earliest = useEarliestDay();
  const bounds = useMemo(() => weekBounds(range.today, earliest), [range.today, earliest]);
  const monday = weekMonday(range.today, offset);
  const cut = useArchiveCut();
  const list = useMemo(() => {
    if (offset === 0) return { from: '9', to: '0' };
    const from = dayStartIso(monday);
    // Vor dem Sync-Fenster acht Wochen (online nachgeladen, Grenze des Servers 62 Tage), sonst 90 Tage
    return { from, to: new Date(new Date(from).getTime() + (from < cut ? 56 : 90) * DAY).toISOString() };
  }, [offset, monday, cut]);
  const later = useCalendarRange(list.from, list.to);
  const laterPreviews = usePreviews(list.from, list.to);
  // Leiste: vorige, gezeigte und nächste Woche, damit beim Wischen schon Punkte da sind
  const strip = useCalendarRange(dayStartIso(weekMonday(range.today, offset - 1)), dayStartIso(weekMonday(range.today, offset + 2)));
  // „Meine Termine“ gilt für Wochenleiste, Liste und Wochenansicht; Vorschauen anderer Gruppen gehören nicht dazu
  const source = offset === 0 ? upcoming : later;
  const rows = useMemo(() => (mine ? source.data.filter(isMyOccurrence) : source.data), [mine, source.data]);
  const stripRows = useMemo(() => (mine ? strip.data.filter(isMyOccurrence) : strip.data), [mine, strip.data]);
  const shown = showPreviews && !mine ? previews.data : [];
  const listPreviews = showPreviews && !mine ? (offset === 0 ? previews.data : laterPreviews.data) : [];
  const toDay = useCallback(
    (key: string) => {
      setOffset(Math.min(bounds.max, Math.max(bounds.min, Math.floor(daysBetween(weekMonday(range.today, 0), key) / 7))));
      setFocus((f) => ({ key, n: (f?.n ?? 0) + 1 }));
    },
    [bounds, range.today],
  );
  const week = wide && mode === 'week';
  const month = mode === 'month';
  // Ohne Liste stehen „Dein nächster Start“ und die Wochenleiste nicht da: Woche und Monat zeigen die Tage selbst
  const grid = week || month;
  const create = () => router.push('/termin/neu');
  const createLabel = tr('calendar.createOne', { one: E.one });
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Screen testID="calendar" wide={wide && mode !== 'list'}>
        <ScreenHeader
          title={tr('nav.calendar')}
          actions={
            wide ? (
              <>
                <Segmented
                  value={mode}
                  onChange={setMode}
                  options={[
                    { key: 'list', label: tr('calendar.list'), testID: 'mode-list' },
                    { key: 'week', label: tr('calendar.week'), testID: 'mode-week' },
                    { key: 'month', label: tr('calendar.month'), testID: 'mode-month' },
                  ]}
                />
                {canCreate ? <PrimaryAction compact={size === 'tablet'} testID="event-new-btn" label={createLabel} onPress={create} /> : null}
              </>
            ) : (
              <IconButton
                testID={month ? 'mode-list' : 'mode-month'}
                icon={month ? ListIcon : CalendarDays}
                label={month ? tr('calendar.listView') : tr('calendar.monthView')}
                onPress={() => setMode(month ? 'list' : 'month')}
              />
            )
          }
        />
        <OnboardingGate>
          <RulesPrompt />
          {grid ? null : <NextStart rows={upcoming.data} />}
          {grid ? null : (
            <WeekStrip
              offset={offset}
              bounds={bounds}
              todayKey={range.today}
              rows={stripRows}
              selected={focus?.key ?? null}
              onOffset={setOffset}
              onDay={toDay}
              onJump={() => setJump(true)}
            />
          )}
          {jump ? (
            <JumpSheet
              todayKey={range.today}
              monday={monday}
              mine={mine}
              onClose={() => setJump(false)}
              onPick={(key) => {
                setJump(false);
                toDay(key);
              }}
            />
          ) : null}
          {modules.news ? <NewsStrip /> : null}
          {/* Der Kalender zeigt nur Termine des Vereins und der eigenen Gruppen: erklären, Beitreten direkt von hier */}
          {upcoming.isLoading || mine ? null : <CalendarGroupsHint upcoming={upcoming.data.length} previews={shown.length} />}
          {modules.integrations ? <ExtCards /> : null}
          {modules.polls ? <OpenPolls /> : null}
          <View testID="calendar-filter" style={{ flexDirection: 'row', maxWidth: 720 }}>
            <Segmented
              value={mine ? 'mine' : 'all'}
              onChange={(k) => setMine(k === 'mine')}
              options={[
                { key: 'all', label: tr('calendar.filter.all', { events: E.other }), testID: 'filter-all' },
                { key: 'mine', label: tr('calendar.filter.mine', { events: E.other }), testID: 'filter-mine' },
              ]}
            />
          </View>
          {month ? (
            <MonthView previews={showPreviews && !mine} mine={mine} wide={wide} />
          ) : week ? (
            <WeekView previews={showPreviews && !mine} mine={mine} />
          ) : (
            <>
              <ArchiveNote state={offset === 0 ? 'none' : later.archive} />
              <ListView
              data={rows}
              previews={listPreviews}
              isLoading={source.isLoading}
              week={{ from: offset === 0 ? range.today : monday, to: addDays(monday, 6) }}
              focus={focus}
              mine={mine}
              onShowAll={() => setMine(false)}
            />
            </>
          )}
          {previews.data.length && !mine ? <PreviewToggle shown={showPreviews} onChange={setShowPreviews} /> : null}
          {/* Platz, damit die letzte Zeile über dem schwebenden Knopf steht */}
          {canCreate && !wide ? <View style={{ height: 64 }} /> : null}
        </OnboardingGate>
      </Screen>
      {canCreate && !wide ? (
        <Button testID="event-new-btn" label={createLabel} icon={Plus} onPress={create} style={{ ...styles.fab, ...(t.shadow as object) }} />
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Nächster Start

/** „heute“, „morgen“, Wochentag (bis in 6 Tagen) oder das Datum. */
function dayWord(tr: Tr, iso: string, nowIso: string, fmtLocale: string): string {
  const diff = daysBetween(localDate(nowIso), localDate(iso));
  if (diff <= 0) return tr('calendar.home.todayWord');
  if (diff === 1) return tr('calendar.home.tomorrowWord');
  if (diff < 7) return dayParts(iso, fmtLocale).weekday;
  return fmtDayLong(iso, fmtLocale);
}

function untilText(tr: Tr, o: UpcomingRow, nowIso: string): string {
  const u = untilStart(o.start_at, o.end_at, new Date(nowIso).getTime());
  if (u.kind === 'running') return tr('calendar.home.running');
  if (u.kind === 'minutes') return tr('calendar.home.inMinutes', { count: u.count });
  if (u.kind === 'hours') return tr('calendar.home.inHours', { count: u.count });
  return tr('calendar.home.inDays', { count: u.count });
}

/**
 * Karte „Dein nächster Start“: der nächste Termin mit eigener Zusage „Dabei“, der noch nicht vorbei ist. Ohne Zusage im
 * Zeitraum der nächste sichtbare Termin, auf den ich nicht abgesagt habe („Als Nächstes“). Abgesagte Termine zählen nicht.
 * Ohne passenden Termin entfällt die Karte. Bewusst ohne Mitfahrt- und Strecken-Hinweis: die Zeile in der Liste hat sie.
 */
function NextStart({ rows }: { rows: UpcomingRow[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const nowIso = useNowIso(60_000);
  const nowMs = new Date(nowIso).getTime();
  const live = rows.filter((o) => !o.cancelled_at && new Date(o.end_at).getTime() > nowMs);
  const o = live.find((r) => r.my_status === 'going') ?? live.find((r) => r.my_status !== 'declined');
  if (!o) return null;
  const mine = o.my_status === 'going';
  const when = dayWord(tr, o.start_at, nowIso, fmtLocale);
  const accent = accentText(t);
  const groups = eventGroups(o);
  return (
    <Pressable
      testID="next-start"
      accessibilityRole="button"
      onPress={() => router.push(`/termin/${o.id}`)}
      style={(s) => [styles.next, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }, ...pressed(t)(s as never)]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ fontSize: FS.md - 1, color: t.muted, flexShrink: 1 }}>
          {mine ? tr('calendar.home.nextStart', { when }) : tr('calendar.home.upNext', { when })}
        </Text>
        <Text testID="next-start-until" style={{ fontSize: FS.md - 1, fontWeight: '700', color: accent }}>
          {untilText(tr, o, nowIso)}
        </Text>
      </View>
      {/* Reicht der Platz neben der großen Uhrzeit nicht (breite Schrift, „Gut lesbar“), rutscht der Titel darunter */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', columnGap: 14, rowGap: 4 }}>
        <Text numberOfLines={1} style={{ fontFamily: FAMILY.display, fontSize: 76, lineHeight: 72, color: accent, letterSpacing: -1, fontVariant: ['tabular-nums'] }}>
          {fmtTime(o.start_at, fmtLocale)}
        </Text>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0, gap: 2, paddingBottom: 4 }}>
          <Text numberOfLines={2} style={{ fontSize: FS.xl, fontWeight: '700', lineHeight: 25, color: t.text }}>
            {o.title}
          </Text>
          {o.location ? (
            <Text numberOfLines={1} style={{ fontSize: FS.md - 1, color: t.muted }}>
              {o.location}
            </Text>
          ) : groups.length ? (
            <GroupChips groups={groups} />
          ) : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
        {mine ? (
          <View style={[styles.mark, { backgroundColor: t.primary }]}>
            <Check size={14} color={t.onPrimary} strokeWidth={3} />
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.onPrimary }}>{tr('calendar.home.youreIn')}</Text>
          </View>
        ) : o.my_status ? (
          <StatusTag o={o} plain />
        ) : null}
        <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{attendanceLabel(tr, o)}</Text>
      </View>
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------- Neuigkeiten

/**
 * Neuigkeiten als kompakte Zeilen statt Karten: die angeheftete bzw. wichtige oben, dazu die neueste, je eine Zeile zur
 * Neuigkeit, darunter „Alle Neuigkeiten“. Ein Lesestand pro Person fehlt im Datenmodell, darum kein „ungelesen“.
 */
function NewsStrip() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { data } = useNewsHome();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  if (!data.length) {
    if (!canWrite) return null;
    return (
      <View testID="news-home" style={[styles.news, { borderColor: t.border }]}>
        <Pressable
          testID="news-home-write"
          accessibilityRole="button"
          onPress={() => router.push('/neuigkeiten/neu')}
          style={(s) => [styles.newsRow, ...pressed(t)(s as never)]}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>{tr('news.write')}</Text>
            <Text testID="news-home-empty" numberOfLines={2} style={{ fontSize: FS.sm - 1, color: t.muted }}>
              {tr('news.homeEmpty')}
            </Text>
          </View>
          <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
        </Pressable>
      </View>
    );
  }
  // Ältere fallen von der Startseite (unter „Alle Neuigkeiten“ bleiben sie): angeheftet solange angeheftet, „Wichtig“
  // NEWS_IMPORTANT_DAYS, sonst NEWS_HOME_DAYS nach dem Veröffentlichen
  const since = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const lead = data.find((n) => n.pinned || (n.important && (n.published_at ?? '') > since(NEWS_IMPORTANT_DAYS)));
  const newest = [...data]
    .filter((n) => n !== lead && (n.published_at ?? '') > since(NEWS_HOME_DAYS))
    .sort((a, b) => ((a.published_at ?? '') < (b.published_at ?? '') ? 1 : -1))[0];
  const rows = [lead, newest].filter((n): n is NonNullable<typeof n> => !!n);
  return (
    <View testID="news-home" style={[styles.news, { borderColor: t.border }]}>
      {rows.map((n, i) => (
        <Pressable
          key={n.id}
          testID={`news-${n.id}`}
          accessibilityRole="button"
          onPress={() => router.push(`/neuigkeiten/${n.id}`)}
          style={(s) => [styles.newsRow, i > 0 && { borderTopWidth: 1, borderTopColor: t.divider }, ...pressed(t)(s as never)]}
        >
          {n.important ? (
            <StatusPill testID="news-important" label={tr('news.important')} color={t.signal} />
          ) : n.pinned ? (
            <Tag testID="news-pinned" tone="muted" label={tr('news.pinned')} />
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
              {n.title}
            </Text>
            <Text numberOfLines={1} style={{ fontSize: FS.sm - 1, color: t.muted }}>
              {newsMeta(n, locale)}
            </Text>
          </View>
          <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
        </Pressable>
      ))}
      <Pressable
        testID="news-all"
        accessibilityRole="button"
        onPress={() => router.push('/neuigkeiten')}
        style={(s) => [styles.newsAll, { borderTopColor: t.divider }, ...pressed(t)(s as never)]}
      >
        <Text style={{ flex: 1, fontSize: FS.sm, fontWeight: '700', color: accentText(t) }}>{tr('news.all')}</Text>
        <ChevronRight size={16} color={accentText(t)} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Liste

/**
 * Termine nach Tagen ab heute bzw. ab dem Montag der gewählten Woche. Tage dieser Woche ohne Termin stehen leise mit da,
 * damit ein Tipp in der Leiste immer ein Ziel hat (nur wenn es überhaupt Termine gibt, sonst der leere Zustand).
 */
function ListView({
  data,
  previews,
  isLoading,
  week,
  focus,
  mine,
  onShowAll,
}: {
  data: UpcomingRow[];
  previews: PreviewRow[];
  isLoading: boolean;
  /** Tage der gewählten Woche, die auch ohne Termin dastehen */
  week: { from: string; to: string };
  focus: { key: string; n: number } | null;
  mine: boolean;
  onShowAll: () => void;
}) {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const scrollTo = useContext(ScreenScroll);
  const refs = useRef(new Map<string, View>());
  const done = useRef(0);
  const days = useMemo(() => {
    const map = new Map<string, { items: UpcomingRow[]; previews: PreviewRow[] }>();
    const at = (k: string) => {
      if (!map.has(k)) map.set(k, { items: [], previews: [] });
      return map.get(k)!;
    };
    for (const o of data) at(localDate(o.start_at)).items.push(o);
    for (const p of previews) at(localDate(p.start_at)).previews.push(p);
    if (map.size) for (let k = week.from; k <= week.to; k = addDays(k, 1)) at(k);
    return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }, [data, previews, week.from, week.to]);
  // Scrollen, sobald der Tag gerendert ist (nach dem Wechsel der Woche kommen die Zeilen erst mit der Abfrage)
  useEffect(() => {
    if (!focus || focus.n === done.current) return;
    const node = refs.current.get(focus.key);
    if (!node) return;
    done.current = focus.n;
    scrollTo(node);
  }, [focus, days, scrollTo]);

  if (!isLoading && days.length === 0)
    return mine ? (
      <View testID="calendar-mine-empty" style={{ gap: 8, alignItems: 'flex-start', maxWidth: 720 }}>
        <EmptyState>{tr('calendar.filter.emptyMine')}</EmptyState>
        <Button testID="filter-show-all" kind="secondary" label={tr('calendar.filter.showAll', { events: terms.event.other })} onPress={onShowAll} />
      </View>
    ) : (
      <EmptyState>{tr('calendar.emptyRange', { none: terms.event.none.nom })}</EmptyState>
    );
  return (
    <View style={{ maxWidth: 720, width: '100%' }}>
      {days.map(([k, d]) => (
        <DaySection
          key={k}
          dayKey={k}
          items={d.items}
          previews={d.previews}
          onRef={(v) => {
            if (v) refs.current.set(k, v);
            else refs.current.delete(k);
          }}
        />
      ))}
    </View>
  );
}

/** Tagesüberschrift gedämpft und halbfett („Heute, Freitag, 23. Oktober“), darunter die Termine, dann Vorschauen. */
function DaySection({ dayKey, items, previews, onRef }: { dayKey?: string; items: UpcomingRow[]; previews: PreviewRow[]; onRef?: (v: View | null) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const first = items[0]?.start_at ?? previews[0]?.start_at ?? `${dayKey}T12:00:00.000Z`;
  const long = fmtDayLong(first, fmtLocale);
  const diff = daysBetween(localDate(new Date().toISOString()), localDate(first));
  const head = diff === 0 ? tr('calendar.todayWithWeekday', { weekday: long }) : diff === 1 ? tr('calendar.home.tomorrowWithDay', { day: long }) : long;
  const empty = !items.length && !previews.length;
  return (
    <View ref={onRef} testID={`day-${localDate(first)}`}>
      <Text accessibilityRole="header" style={{ marginTop: 12, marginBottom: 2, fontSize: FS.md - 1, fontWeight: '700', color: t.muted }}>
        {head}
      </Text>
      {empty ? (
        <Text testID={`day-free-${dayKey}`} style={{ paddingVertical: 8, fontSize: FS.sm, color: t.faint, borderBottomWidth: 1, borderBottomColor: t.divider }}>
          {tr('calendar.weekNav.free')}
        </Text>
      ) : null}
      {items.map((o) => (
        <OccurrenceRow key={o.id} o={o} />
      ))}
      {previews.length ? (
        <View style={{ gap: 8, paddingTop: 8 }}>
          {previews.map((p) => (
            <PreviewCard key={p.id} p={p} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function attendanceLabel(tr: Tr, o: UpcomingRow): string {
  const count = (o.going ?? 0) + (o.guests ?? 0);
  const going = o.capacity ? tr('calendar.goingOf', { count, capacity: o.capacity }) : tr('calendar.goingCount', { count });
  if (!o.waitlist) return going;
  return tr('calendar.goingWithWaitlist', { going, waitlist: o.waitlist });
}

/**
 * Zeile ohne Fläche direkt auf dem Hintergrund (Entwurf): links Beginn groß und „bis“, in der Mitte Titel, Gruppen bzw.
 * Ort und Zusagen, rechts die eigene Antwort als Marke.
 */
function OccurrenceRow({ o }: { o: UpcomingRow }) {
  const t = useTheme();
  const rides = useModule('rides');
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!o.cancelled_at;
  const groups = eventGroups(o);
  const meta = [o.location ?? '', cancelled || o.archived ? '' : attendanceLabel(tr, o)].filter(Boolean).join(', ');
  const square = HEX.test(o.color ?? '') ? (o.color as string) : t.primary;
  return (
    <Pressable
      testID={`occ-${o.id}`}
      accessibilityRole="button"
      onPress={() => router.push(`/termin/${o.id}`)}
      style={(s) => [styles.row, { borderBottomColor: t.divider }, ...pressed(t)(s as never)]}
    >
      <View style={styles.time}>
        <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: cancelled ? t.muted : t.text, fontVariant: ['tabular-nums'] }}>
          {fmtTime(o.start_at, fmtLocale)}
        </Text>
        <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('calendar.home.until', { time: fmtTime(o.end_at, fmtLocale) })}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ fontSize: FS.lg, fontWeight: '700', lineHeight: 21, color: cancelled ? t.muted : t.text, textDecorationLine: cancelled ? 'line-through' : 'none' }}>
          {o.title}
        </Text>
        <GroupChips testID={`occ-groups-${o.id}`} groups={groups} />
        {meta ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {groups.length ? null : <View style={[styles.square, { backgroundColor: square }]} />}
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: FS.sm, color: t.muted }}>
              {meta}
            </Text>
          </View>
        ) : null}
        {cancelled || !rides ? null : <RideHint o={o} />}
        {cancelled ? null : <RouteBadge o={o} />}
      </View>
      <MyStatus o={o} />
    </Pressable>
  );
}

/** Eigene Antwort im Ton des Entwurfs: dabei ruhig, vielleicht gedämpft, Warteliste gestrichelt, nicht dabei mit Rahmen. */
function StatusTag({ o, plain }: { o: UpcomingRow; /** ohne testID (Karte des nächsten Starts, die Zeile hat sie) */ plain?: boolean }) {
  const { t: tr, locale } = useI18n();
  if (!o.my_status) return null;
  const label = o.my_status === 'waitlist' ? tr('calendar.waitlistPos', { pos: o.my_waitlist_pos ?? '' }) : statusLabel(o.my_status, locale);
  const tone = o.my_status === 'going' ? 'chip' : o.my_status === 'maybe' ? 'muted' : o.my_status === 'waitlist' ? 'dashed' : 'outline';
  return <Tag testID={plain ? undefined : `pill-${o.my_status}`} tone={tone} label={label} />;
}

function MyStatus({ o }: { o: UpcomingRow }) {
  const { t: tr } = useI18n();
  if (o.pending > 0) return <Tag testID="pill-pending" tone="outline" label={tr('calendar.sending')} />;
  if (o.cancelled_at) return <Tag testID="pill-cancelled" tone="signal" label={tr('calendar.cancelled')} />;
  return <StatusTag o={o} />;
}

// ------------------------------------------------------------------------------------------------- Woche (ab Tablet)

/**
 * Woche ab Tablet-Breite: mit genug Platz links das Monatsblatt (eine Zeile wählt ihre Woche) und die Gruppen der Woche,
 * rechts der Zeitraum als Titel, Pfeile und „Heute“ als eine Gruppe, darunter die sieben Tage; schmaler stehen die Gruppen
 * als Zeile über den Tagen. ← → und T, Wischen mit zwei Fingern; die Spalten gleiten in die Richtung, in die man blättert.
 * Karten tragen die Farbe der Gruppe, die eigene Antwort als Punkt.
 */
function WeekView({ previews, mine }: { previews: boolean; mine: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const canCreate = useCanCreateEvent();
  const [todayKey] = useState(() => localDate(new Date().toISOString()));
  const earliest = useEarliestDay();
  const bounds = useMemo(() => weekBounds(todayKey, earliest), [todayKey, earliest]);
  const [offset, setOffset] = useState(0);
  const monday = weekMonday(todayKey, offset);
  const from = useMemo(() => dayStartIso(monday), [monday]);
  const to = useMemo(() => dayStartIso(addDays(monday, 7)), [monday]);
  const week = useCalendarRange(from, to);
  const data = useMemo(() => (mine ? week.data.filter(isMyOccurrence) : week.data), [mine, week.data]);
  const preview = usePreviews(from, to);
  const others = previews ? preview.data : [];
  const go = useCallback((n: number) => setOffset(Math.min(bounds.max, Math.max(bounds.min, n))), [bounds]);
  const step = useCallback((dir: -1 | 1) => setOffset((o) => Math.min(bounds.max, Math.max(bounds.min, o + dir))), [bounds]);
  const area = useRef<View>(null);
  useWeekKeys(area, step, () => go(0));
  const slide = useSlide(offset);
  const groups = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; color: string | null }>();
    for (const o of data) for (const g of eventGroups(o)) seen.set(g.id, g);
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);
  // Am Tablet braucht die Woche die ganze Breite: ohne Monatsblatt, die Legende steht über den Tagen
  const side = useWeekSide();
  const kw = isoWeek(monday);
  const when = offset === 0 ? tr('calendar.weekNav.thisWeek') : offset === 1 ? tr('calendar.nextWeek') : offset === -1 ? tr('calendar.previousWeek') : '';
  return (
    <View testID="week-view" style={styles.weekWrap}>
      {side ? (
        <View style={styles.weekSide}>
          <MiniMonth todayKey={todayKey} monday={monday} mine={mine} onPickWeek={(m) => go(daysBetween(weekMonday(todayKey, 0), m) / 7)} />
          <Legend rows={groups} />
          <Text style={{ fontSize: FS.xs, lineHeight: 17, color: t.faint }}>{tr('calendar.weekNav.keys')}</Text>
        </View>
      ) : null}
      <View ref={area} style={{ flex: 1, minWidth: 0, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text testID="week-title" accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 36, color: t.text }}>
              {weekRange(monday, fmtLocale)}
            </Text>
            <Text testID="week-sub" style={{ fontSize: FS.sm, color: t.muted }}>
              {[tr('calendar.weekNav.kwYear', { week: kw.week, year: kw.year }), when].filter(Boolean).join(', ')}
            </Text>
          </View>
          <View style={[styles.btnGroup, { borderColor: t.border }]}>
            <IconButton testID="week-prev" icon={ChevronLeft} size={20} label={tr('calendar.previousWeek')} disabled={offset <= bounds.min} onPress={() => step(-1)} />
            <Pressable
              testID="week-today"
              accessibilityRole="button"
              disabled={offset === 0}
              onPress={() => go(0)}
              style={(s) => [styles.btnToday, { borderColor: t.border }, ...pressed(t)(s as never)]}
            >
              <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: offset === 0 ? t.faint : t.text }}>{tr('calendar.today')}</Text>
            </Pressable>
            <IconButton testID="week-next" icon={ChevronRight} size={20} label={tr('calendar.nextWeek')} disabled={offset >= bounds.max} onPress={() => step(1)} />
          </View>
        </View>
        {side ? null : <Legend rows={groups} horizontal />}
        <ArchiveNote state={week.archive} />
        <Animated.View style={[styles.week, slide.style]}>
          {Array.from({ length: 7 }, (_, i) => {
            const key = addDays(monday, i);
            const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
            const today = key === todayKey;
            const past = key < todayKey;
            const items = data.filter((o) => localDate(o.start_at) === key);
            const extra = others.filter((o) => localDate(o.start_at) === key);
            return (
              <View
                key={key}
                testID={`week-col-${key}`}
                style={[styles.day, { backgroundColor: t.surface, borderColor: t.divider }, today && { borderTopColor: accentText(t), borderTopWidth: 3 }, past && { opacity: 0.62 }]}
              >
                {/* Schmale Spalten (Tablet, große Schrift): „+“ rutscht unter den Tag statt über den Rand */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <View style={[styles.weekHead, today && { backgroundColor: t.primary }]}>
                    <Text style={{ fontSize: FS.xs, fontWeight: '500', color: today ? t.onPrimary : t.muted }}>{p.weekdayShort}</Text>
                    <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 24, color: today ? t.onPrimary : t.text }}>{p.day}</Text>
                  </View>
                  <View style={{ flexGrow: 1 }} />
                  {canCreate && !past ? (
                    <IconButton testID={`week-new-${key}`} icon={Plus} size={18} label={tr('calendar.createOnDate', { date: fmtDateValue(key, fmtLocale) })} onPress={() => router.push(`/termin/neu?date=${key}` as never)} />
                  ) : null}
                </View>
                {items.map((o) => {
                  const g = eventGroups(o)[0];
                  const stripe = g && HEX.test(g.color ?? '') ? (g.color as string) : HEX.test(o.color ?? '') ? (o.color as string) : t.primary;
                  return (
                    <Pressable
                      key={o.id}
                      testID={`week-item-${o.id}`}
                      accessibilityRole="button"
                      onPress={() => router.push(`/termin/${o.id}`)}
                      style={(s) => [styles.weekItem, { backgroundColor: t.surface2, borderLeftColor: stripe }, ...pressed(t)(s as never)]}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={{ flex: 1, fontFamily: FAMILY.display, fontSize: FS.md, color: o.cancelled_at ? t.muted : t.text }}>{fmtTime(o.start_at, fmtLocale)}</Text>
                        {o.my_status ? (
                          <View
                            accessible
                            accessibilityLabel={statusLabel(o.my_status, locale)}
                            style={[styles.statusDot, { backgroundColor: statusDot(t, o.my_status) }]}
                          />
                        ) : null}
                      </View>
                      <Text
                        numberOfLines={3}
                        style={{ color: o.cancelled_at ? t.muted : t.text, fontSize: FS.xs, fontWeight: '700', textDecorationLine: o.cancelled_at ? 'line-through' : 'none' }}
                      >
                        {o.title}
                      </Text>
                      {o.location ? (
                        <Text numberOfLines={1} style={{ color: t.muted, fontSize: FS.xs }}>
                          {o.location}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })}
                {extra.map((o) => (
                  <Pressable
                    key={o.id}
                    testID={`week-preview-${o.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={tr('calendar.previewTitle', { title: o.title })}
                    onPress={() => router.push(`/vorschau/${o.id}`)}
                    style={(s) => [styles.weekItem, styles.weekPreview, { borderColor: t.border }, ...pressed(t)(s as never)]}
                  >
                    <Text numberOfLines={3} style={{ color: t.muted, fontSize: FS.xs, fontWeight: '700' }}>
                      {tr('calendar.previewLine', { time: fmtTime(o.start_at, fmtLocale), title: o.title })}
                    </Text>
                  </Pressable>
                ))}
              </View>
            );
          })}
        </Animated.View>
      </View>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Monat

/**
 * Monatsraster (Mo–So) mit Punkten in den Farben der Termine, am Desktop mit den ersten Titeln. Tippen wählt den Tag
 * (zu Beginn heute), darunter stehen seine Termine wie in der Liste. Nach vorn bis +12 Monate (Sync-Fenster, SPEC-v2 § 2.3),
 * zurück online bis zum frühesten Termin (archive.ts). „Meine Termine“ und die Vorschau anderer Gruppen gelten wie in der Woche.
 */
function MonthView({ previews, mine, wide }: { previews: boolean; mine: boolean; wide: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const terms = useAllTerms();
  const E = terms.event;
  const todayKey = localDate(new Date().toISOString());
  const thisMonth = todayKey.slice(0, 7);
  const first = calendarStart(todayKey, useEarliestDay()).slice(0, 7);
  const last = localDate(new Date(Date.now() + 365 * DAY).toISOString()).slice(0, 7);
  const [ym, setYm] = useState(thisMonth);
  const [selected, setSelected] = useState<string | null>(todayKey);
  const days = useMemo(() => monthGrid(ym), [ym]);
  // Grenzen in Gerätezeit wie die Wochenansicht; ein Tag Rand, damit nichts an der Zeitzone hängen bleibt
  const from = useMemo(() => new Date(new Date(`${days[0]}T00:00:00`).getTime() - DAY).toISOString(), [days]);
  const to = useMemo(() => new Date(new Date(`${days[days.length - 1]}T00:00:00`).getTime() + 2 * DAY).toISOString(), [days]);
  const range = useCalendarRange(from, to);
  const data = useMemo(() => (mine ? range.data.filter(isMyOccurrence) : range.data), [mine, range.data]);
  const preview = usePreviews(from, to);
  const others = previews ? preview.data : [];
  const byDay = useMemo(() => {
    const map = new Map<string, { items: UpcomingRow[]; previews: PreviewRow[] }>();
    const at = (iso: string) => {
      const k = localDate(iso);
      if (!map.has(k)) map.set(k, { items: [], previews: [] });
      return map.get(k)!;
    };
    for (const o of data) at(o.start_at).items.push(o);
    for (const p of others) at(p.start_at).previews.push(p);
    return map;
  }, [data, others]);
  const go = (n: number) => {
    const next = addMonths(ym, n);
    setYm(next);
    setSelected(next === thisMonth ? todayKey : null);
  };
  const chosen = selected ? byDay.get(selected) : undefined;
  const weekdays = days.slice(0, 7).map((k) => dayParts(`${k}T12:00:00.000Z`, fmtLocale).weekdayShort);

  return (
    <View testID="month-view" style={{ gap: 10, maxWidth: wide ? undefined : 720 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text testID="month-title" accessibilityRole="header" style={{ flex: 1, fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
          {fmtMonth(ym, fmtLocale)}
        </Text>
        <IconButton testID="month-prev" icon={ChevronLeft} label={tr('calendar.previousMonth')} disabled={monthsBetween(first, ym) <= 0} onPress={() => go(-1)} />
        {ym !== thisMonth ? <Button testID="month-today" kind="ghost" label={tr('calendar.today')} onPress={() => go(monthsBetween(ym, thisMonth))} /> : null}
        <IconButton testID="month-next" icon={ChevronRight} label={tr('calendar.nextMonth')} disabled={monthsBetween(ym, last) <= 0} onPress={() => go(1)} />
      </View>
      <ArchiveNote state={range.archive} />
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.monthRow}>
        {weekdays.map((w) => (
          <Text key={w} style={{ flex: 1, textAlign: 'center', fontSize: FS.xs, fontWeight: '700', color: t.muted }}>
            {w}
          </Text>
        ))}
      </View>
      {Array.from({ length: days.length / 7 }, (_, w) => (
        <View key={w} style={styles.monthRow}>
          {days.slice(w * 7, w * 7 + 7).map((key) => {
            const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
            const inMonth = key.slice(0, 7) === ym;
            const today = key === todayKey;
            const active = selected === key;
            const day = byDay.get(key);
            const items = (day?.items ?? []).filter((o) => !o.cancelled_at);
            const count = items.length + (day?.previews.length ?? 0);
            const colors = [...new Set(items.map((o) => (HEX.test(o.color ?? '') ? (o.color as string) : t.primary)))].slice(0, 4);
            let label = tr('calendar.home.dayA11y', { weekday: p.weekday, day: p.day, month: p.month });
            if (today) label = tr('calendar.home.dayA11yToday', { label });
            if (items.length) label = `${label}, ${tr('calendar.home.dayCount', { count: items.length, one: E.one, other: E.other })}`;
            const fg = today ? t.onPrimary : inMonth ? t.text : t.faint;
            return (
              <Pressable
                key={key}
                testID={`month-day-${key}`}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: active }}
                onPress={() => setSelected(key)}
                style={(s) => [
                  styles.monthDay,
                  { minHeight: wide ? 96 : 52, borderColor: active ? accentText(t) : t.divider, backgroundColor: active ? t.surface2 : inMonth ? t.surface : 'transparent' },
                  ...pressed(t)(s as never),
                ]}
              >
                <View style={[styles.monthNum, today && { backgroundColor: t.primary }]}>
                  <Text style={{ fontSize: FS.sm, fontWeight: '700', color: fg, fontVariant: ['tabular-nums'] }}>{p.day}</Text>
                </View>
                {wide ? (
                  <View style={{ gap: 2, alignSelf: 'stretch' }}>
                    {items.slice(0, 3).map((o) => (
                      <Text key={o.id} numberOfLines={1} style={{ fontSize: FS.xs, color: inMonth ? t.text : t.muted }}>
                        <Text style={{ fontWeight: '700', color: HEX.test(o.color ?? '') ? (o.color as string) : accentText(t) }}>■ </Text>
                        {`${fmtTime(o.start_at, fmtLocale)} ${o.title}`}
                      </Text>
                    ))}
                    {count > 3 ? <Text style={{ fontSize: FS.xs, color: t.muted }}>{tr('calendar.moreCount', { count: count - Math.min(3, items.length) })}</Text> : null}
                  </View>
                ) : (
                  <View style={styles.dots}>
                    {colors.map((c) => (
                      <View key={c} style={[styles.dot, { backgroundColor: c }]} />
                    ))}
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>
      ))}
      {selected ? (
        <View testID="month-day-list" style={{ maxWidth: 720, width: '100%' }}>
          {chosen && (chosen.items.length || chosen.previews.length) ? (
            <DaySection items={chosen.items} previews={chosen.previews} />
          ) : (
            <EmptyState>{mine ? tr('calendar.filter.emptyMineDay') : tr('calendar.home.emptyDay', { none: terms.event.none.nom })}</EmptyState>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** Zeile über Termintagen vor dem Sync-Fenster: lädt, nur mit Verbindung oder Fehler; geladen nichts. */
function ArchiveNote({ state }: { state: ArchiveState }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  if (state === 'none' || state === 'ready') return null;
  return (
    <Text testID={`archive-${state}`} accessibilityLiveRegion="polite" style={{ fontSize: FS.sm, color: state === 'error' ? t.danger : t.muted, maxWidth: 720 }}>
      {tr(`calendar.archive.${state}`, { events: E.other })}
    </Text>
  );
}

const styles = StyleSheet.create({
  fab: { position: 'absolute', right: 16, bottom: 16, minHeight: 52, paddingLeft: 16, paddingRight: 20, elevation: 6 },
  next: { padding: 16, paddingTop: 14, borderRadius: RADIUS, gap: 6, maxWidth: 720 },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, paddingHorizontal: 10, borderRadius: RADIUS },
  dots: { flexDirection: 'row', gap: 3, height: 6 },
  dot: { width: 6, height: 6, borderRadius: 1 },
  news: { borderWidth: 1, borderRadius: RADIUS, maxWidth: 720, overflow: 'hidden' },
  newsRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingVertical: 8, paddingHorizontal: 12 },
  newsAll: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12, borderTopWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, minHeight: 52, borderBottomWidth: 1 },
  // Mindestbreite statt fester Breite: die Uhrzeit bricht sonst je nach Schriftpaar und „Gut lesbar“ um
  time: { minWidth: 68, flexShrink: 0 },
  square: { width: 9, height: 9, borderRadius: 2, flexShrink: 0 },
  week: { flexDirection: 'row', gap: 8 },
  weekWrap: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  weekSide: { width: 212, gap: 18, paddingTop: 4 },
  btnGroup: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: RADIUS, overflow: 'hidden' },
  btnToday: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderLeftWidth: 1, borderRightWidth: 1 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  day: { flex: 1, minHeight: 320, borderWidth: 1, borderRadius: RADIUS, padding: 8, gap: 6 },
  weekHead: { alignItems: 'center', minWidth: 40, paddingVertical: 2, paddingHorizontal: 6, borderRadius: RADIUS },
  weekItem: { minHeight: 44, borderRadius: RADIUS, borderLeftWidth: 4, padding: 6, gap: 2 },
  weekPreview: { borderLeftWidth: 1, borderWidth: 1, borderStyle: 'dashed' },
  // Abstand 3: bei 360 px Breite bleibt jeder Tag mindestens 44 px breit
  monthRow: { flexDirection: 'row', gap: 3 },
  monthDay: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: RADIUS, padding: 4, gap: 4, alignItems: 'center' },
  monthNum: { minWidth: 26, height: 26, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
});
