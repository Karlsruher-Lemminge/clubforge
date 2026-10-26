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
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';

import { dayColors, eventGroups, occurrenceColors, type UpcomingRow, useCanCreateEvent, useDismissed, useNowIso, useUpcoming } from '../src/data';
import { useCalm, useDisplay } from '../src/display';
import { useI18n } from '../src/i18n';
import { daysBetween, dayParts, untilStart } from '../src/ui/dates';
import { FAMILY, FS } from '../src/ui/fonts';
import { Check, ChevronLeft, ChevronRight, Plus } from '../src/ui/icons';
import { OpenPolls } from '../src/ui/poll';
import { RulesPrompt } from '../src/ui/report';
import { Button, CHROME_TEXT_MAX, EmptyState, GroupChips, IconButton, PrimaryAction, Screen, ScreenHeader, ScreenScroll, Segmented, StatusPill, Tag, Text } from '../src/ui/kit';
import { calendarStart, dayStartIso, JumpSheet, Legend, MiniMonth, StepNav, useSlide, useWeekKeys, weekBounds, weekMonday, WeekStrip } from '../src/ui/week-nav';
import { type ArchiveState, useArchiveCut, useCalendarRange, useEarliestDay } from '../src/archive';
import { useAllTerms, useModule, useModules } from '../src/club-config';
import { useNewsHome, useNewsTargets } from '../src/news';
import { newsMeta } from '../src/ui/news';
import { CalendarGroupsHint } from '../src/ui/calendar-groups';
import { PreviewCard, type PreviewRow, PreviewToggle, usePreviews, usePreviewsShown } from '../src/ui/event-preview';
import { ExtCards } from '../src/ui/extensions';
import { useWeekSide, useWidthClass } from '../src/ui/layout';
import { OnboardingGate } from '../src/ui/onboarding';
import { accentText, focusRing, onFill, RADIUS, statusDot, type Theme, useTheme } from '../src/ui/theme';
import { calmFill, CalmDayHead, CalmLine, CalmMark, CalmTile, occurrenceColor } from '../src/ui/calm';
import { RouteBadge } from '../src/ui/occurrence-attachments';
import { useRemembered } from '../src/ui/remember';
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
  // Ansicht „Minimalistisch“ (F-DAR-04): ohne Karte des nächsten Starts und Wochenleiste, Neuigkeiten als eine Zeile, Liste nach Tagen
  const calm = useCalm();
  // Ab Tablet-Breite Liste, Woche und Monat zur Wahl, die Woche als Standard (F-EVT-01 AK2); am Handy Liste und Monat
  const size = useWidthClass();
  const wide = size !== 'phone';
  // Ansicht, Woche und Monat bleiben, wenn man aus einem Termin zurückkommt (remember.ts)
  const [mode, setMode] = useRemembered<'list' | 'week' | 'month'>('calendar.mode', () => (wide && !calm ? 'week' : 'list'));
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
  const [offset, setOffset] = useRemembered('calendar.list.offset', 0);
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
  // Aus dem Monat in die Woche (Klick auf Tag oder KW): Woche der Wochenansicht vorgeben, den Tag dort hervorheben
  const [, setWeekOffset] = useRemembered('calendar.week.offset', 0);
  const [weekFocus, setWeekFocus] = useState<string | null>(null);
  const changeMode = (m: 'list' | 'week' | 'month') => {
    setWeekFocus(null);
    setMode(m);
  };
  const openWeek = (key: string) => {
    setWeekOffset(Math.min(bounds.max, Math.max(bounds.min, daysBetween(weekMonday(range.today, 0), weekMonday(key, 0)) / 7)));
    setWeekFocus(key);
    setMode('week');
  };
  const create = () => router.push('/termin/neu');
  const createLabel = tr('calendar.createOne', { one: E.one });
  const fill = onFill(t);
  const filter = (
    <View testID="calendar-filter" style={{ flexDirection: 'row', flexShrink: 1 }}>
      <Segmented
        value={mine ? 'mine' : 'all'}
        onChange={(k) => setMine(k === 'mine')}
        options={[
          { key: 'all', label: tr('calendar.filter.all', { events: E.other }), testID: 'filter-all' },
          { key: 'mine', label: tr('calendar.filter.mine', { events: E.other }), testID: 'filter-mine' },
        ]}
      />
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Screen testID="calendar" remember={`calendar.${mode}`} wide={wide && mode !== 'list'}>
        <ScreenHeader
          title={tr('nav.calendar')}
          actions={
            wide ? (
              <>
                <Segmented
                  value={mode}
                  onChange={changeMode}
                  options={[
                    { key: 'list', label: tr('calendar.list'), testID: 'mode-list' },
                    { key: 'week', label: tr('calendar.week'), testID: 'mode-week' },
                    { key: 'month', label: tr('calendar.month'), testID: 'mode-month' },
                  ]}
                />
                {canCreate ? <PrimaryAction compact={size === 'tablet'} testID="event-new-btn" label={createLabel} onPress={create} /> : null}
              </>
            ) : null
          }
        />
        <OnboardingGate>
          {/* Am Handy „Liste | Kalender“ (der Kalender ist der Monat, der auf eine Woche zuklappt) und darunter der Filter.
              Ab Tablet steht der Filter in Woche und Monat in deren Titelzeile, damit die Tage höher beginnen */}
          {wide ? null : (
            <>
              <View style={{ flexDirection: 'row' }}>
                <Segmented
                  value={month ? 'month' : 'list'}
                  onChange={changeMode}
                  options={[
                    { key: 'list', label: tr('calendar.list'), testID: 'mode-list' },
                    { key: 'month', label: tr('calendar.calendar'), testID: 'mode-month' },
                  ]}
                />
              </View>
              <View style={{ flexDirection: 'row', maxWidth: 720 }}>{filter}</View>
            </>
          )}
          <RulesPrompt />
          {grid || calm ? null : <NextStart rows={upcoming.data} />}
          {grid || calm ? null : (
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
          {/* Woche und Monat (Grundlage der Kalenderansichten): oben nur die wichtige bzw. angeheftete Neuigkeit als eine
              Zeile, alles andere unter den Tagen, damit der Kalender und die Termine des Tages zuerst zu sehen sind. Die Liste
              wie bisher; „Minimalistisch“ stellt Hinweis und Integrationen schon dort unter die Tage (F-DAR-04 AK9) */}
          {modules.news ? grid ? <NewsLead /> : calm ? <CalmNews /> : <NewsStrip /> : null}
          {grid || calm || upcoming.isLoading || mine ? null : <CalendarGroupsHint upcoming={upcoming.data.length} previews={shown.length} />}
          {modules.integrations && !calm && !grid ? <ExtCards /> : null}
          {modules.polls && !calm && !grid ? <OpenPolls /> : null}
          {wide && !grid ? <View style={{ flexDirection: 'row', maxWidth: 720 }}>{filter}</View> : null}
          {month ? (
            <MonthView previews={showPreviews && !mine} mine={mine} wide={wide} onWeek={openWeek} filter={wide ? filter : null} />
          ) : week ? (
            <WeekView previews={showPreviews && !mine} mine={mine} focus={weekFocus} filter={filter} />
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
              calm={calm}
              onShowAll={() => setMine(false)}
            />
            </>
          )}
          {previews.data.length && !mine ? <PreviewToggle shown={showPreviews} onChange={setShowPreviews} /> : null}
          {modules.news && grid ? calm ? <CalmNews skipLead /> : <NewsStrip skipLead /> : null}
          {modules.polls && (calm || grid) ? <OpenPolls line={calm} /> : null}
          {modules.integrations && (calm || grid) ? <ExtCards /> : null}
          {(calm || grid) && !upcoming.isLoading && !mine ? <CalendarGroupsHint upcoming={upcoming.data.length} previews={shown.length} /> : null}
          {/* Platz, damit die letzte Zeile über dem schwebenden Knopf steht */}
          {canCreate && !wide ? <View style={{ height: 64 }} /> : null}
        </OnboardingGate>
      </Screen>
      {canCreate && !wide ? (
        month ? (
          // Im Kalender rund, damit der Knopf keine Tage des Rasters verdeckt
          <Pressable
            testID="event-new-btn"
            accessibilityRole="button"
            accessibilityLabel={createLabel}
            onPress={create}
            style={(s) => [styles.fabRound, { backgroundColor: fill.bg }, t.shadow as object, ...pressed(t)(s as never)]}
          >
            <Plus size={26} color={fill.fg} strokeWidth={2.4} />
          </Pressable>
        ) : (
          <Button testID="event-new-btn" label={createLabel} icon={Plus} onPress={create} style={{ ...styles.fab, ...(t.shadow as object) }} />
        )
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
  return fmtDayLong(iso, fmtLocale, 'other');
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
const since = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** Angeheftete bzw. „Wichtig“ (NEWS_IMPORTANT_DAYS lang): steht über allem, auch über Woche und Monat. */
function leadOf<N extends { pinned?: unknown; important?: unknown; published_at?: string | null }>(data: N[]): N | undefined {
  return data.find((n) => n.pinned || (n.important && (n.published_at ?? '') > since(NEWS_IMPORTANT_DAYS)));
}

/**
 * Über Woche und Monat nur die angeheftete bzw. wichtige Neuigkeit als eine Zeile (ohne sie nichts); die übrigen stehen
 * unter den Tagen (`skipLead`).
 */
function NewsLead() {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const { data } = useNewsHome();
  const n = leadOf(data);
  if (!n) return null;
  const label = n.important ? tr('news.important') : tr('news.pinned');
  return (
    <View testID="news-lead" style={calm ? { maxWidth: 720 } : [styles.news, { borderColor: t.border }]}>
      <Pressable
        testID={`news-${n.id}`}
        accessibilityRole="button"
        onPress={() => router.push(`/neuigkeiten/${n.id}`)}
        style={(s) => [styles.newsRow, calm && { paddingHorizontal: 0 }, ...pressed(t)(s as never)]}
      >
        {calm ? (
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: FS.md - 1, color: t.muted }}>
            <Text style={{ fontWeight: '700', color: n.important ? t.signal : t.text }}>{label}: </Text>
            <Text style={{ color: t.text }}>{n.title}</Text>
          </Text>
        ) : (
          <>
            {n.important ? <StatusPill testID="news-important" label={label} color={t.signal} /> : <Tag testID="news-pinned" tone="muted" label={label} />}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
                {n.title}
              </Text>
              <Text numberOfLines={1} style={{ fontSize: FS.sm - 1, color: t.muted }}>
                {newsMeta(n, locale)}
              </Text>
            </View>
          </>
        )}
        <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}

function NewsStrip({ skipLead }: { /** die Zeile über dem Kalender zeigt sie schon (`NewsLead`) */ skipLead?: boolean }) {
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
  const lead = leadOf(data);
  const newest = [...data]
    .filter((n) => n !== lead && (n.published_at ?? '') > since(NEWS_HOME_DAYS))
    .sort((a, b) => ((a.published_at ?? '') < (b.published_at ?? '') ? 1 : -1))[0];
  const rows = [skipLead ? undefined : lead, newest].filter((n): n is NonNullable<typeof n> => !!n);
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
        style={(s) => [styles.newsAll, { borderTopColor: rows.length ? t.divider : 'transparent' }, ...pressed(t)(s as never)]}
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
  calm,
  onShowAll,
}: {
  data: UpcomingRow[];
  previews: PreviewRow[];
  isLoading: boolean;
  /** Tage der gewählten Woche, die auch ohne Termin dastehen */
  week: { from: string; to: string };
  focus: { key: string; n: number } | null;
  mine: boolean;
  calm: boolean;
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
  if (calm) return <CalmDays days={days} />;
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
function DaySection({
  dayKey,
  items,
  previews,
  onRef,
  selected,
}: {
  dayKey?: string;
  items: UpcomingRow[];
  previews: PreviewRow[];
  onRef?: (v: View | null) => void;
  /** im Kalender des Handys der angetippte Tag */
  selected?: boolean;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const first = items[0]?.start_at ?? previews[0]?.start_at ?? `${dayKey}T12:00:00.000Z`;
  const long = fmtDayLong(first, fmtLocale, 'other');
  const diff = daysBetween(localDate(new Date().toISOString()), localDate(first));
  const head = diff === 0 ? tr('calendar.todayWithWeekday', { weekday: long }) : diff === 1 ? tr('calendar.home.tomorrowWithDay', { day: long }) : long;
  const empty = !items.length && !previews.length;
  return (
    <View ref={onRef} testID={`day-${localDate(first)}`}>
      <Text accessibilityRole="header" style={{ marginTop: 12, marginBottom: 2, fontSize: FS.md - 1, fontWeight: selected ? '900' : '700', color: selected ? accentText(t) : t.muted }}>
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

// ------------------------------------------------------------------------------------------------- Minimalistisch

/**
 * Liste der Ansicht „Minimalistisch“ (F-DAR-04): je Tag ein Kopf mit großer Ziffer, darunter die Termine als farbige Zeilen.
 * Aufeinanderfolgende Tage ohne Termin stehen als eine leise Zeile da, ein neuer Wochenbeginn als schmale Trennzeile.
 * Ab Tablet steht der Tageskopf links neben den Terminen.
 */
function CalmDays({ days }: { days: [string, { items: UpcomingRow[]; previews: PreviewRow[] }][] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const side = useWidthClass() !== 'phone';
  const nowIso = useNowIso(60_000);
  const todayKey = localDate(nowIso);
  const thisWeek = isoWeek(todayKey);
  const out: ReactNode[] = [];
  let prevWeek = thisWeek.week;
  for (let i = 0; i < days.length; i++) {
    const [key, d] = days[i];
    const wk = isoWeek(key);
    if (wk.week !== prevWeek && i > 0) {
      const next = daysBetween(weekMonday(todayKey, 0), key) < 14;
      out.push(
        <Text key={`w-${key}`} testID={`calm-week-${key}`} style={[styles.calmWeek, { color: t.muted, borderTopColor: t.divider }]}>
          {next ? tr('calendar.calm.nextWeek') : tr('calendar.weekNav.kw', { week: wk.week })}
        </Text>,
      );
    }
    prevWeek = wk.week;
    const empty = !d.items.length && !d.previews.length;
    if (empty && key !== todayKey) {
      // Leere Tage derselben Woche zusammenfassen
      let j = i;
      while (j + 1 < days.length && !days[j + 1][1].items.length && !days[j + 1][1].previews.length && isoWeek(days[j + 1][0]).week === wk.week) j++;
      const short = (k: string) => {
        const p = dayParts(`${k}T12:00:00.000Z`, fmtLocale);
        return tr('calendar.calm.short', { weekday: p.weekdayShort, day: p.day });
      };
      const range = j === i ? short(key) : tr('calendar.calm.range', { from: short(key), to: short(days[j][0]) });
      out.push(
        <View key={key} testID={`day-free-${key}`} style={[styles.calmFree, side && { gap: 24 }]}>
          <Text style={{ minWidth: side ? 136 : 96, fontSize: FS.sm, fontWeight: '700', color: t.muted }}>{range}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.weekNav.free')}</Text>
        </View>,
      );
      i = j;
      continue;
    }
    const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
    const diff = daysBetween(todayKey, key);
    const line1 = diff === 0 ? tr('calendar.today') : diff === 1 ? tr('calendar.calm.tomorrow') : p.weekday;
    const line2 = diff <= 1 ? p.weekday : i === 0 || p.day === '1' ? p.month : undefined;
    out.push(
      <View key={key} testID={`day-${key}`} style={[styles.calmDay, side && { flexDirection: 'row', gap: 24, alignItems: 'flex-start' }]}>
        <View style={side ? { width: 136 } : null}>
          <CalmDayHead day={p.day} line1={line1} line2={line2} today={diff === 0} side={side} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
          {empty ? <Text style={{ fontSize: FS.sm, color: t.muted, paddingVertical: 4 }}>{tr('calendar.weekNav.free')}</Text> : null}
          {/* Vorschauen nach der Uhrzeit zwischen den eigenen Terminen */}
          {[...d.items.map((o) => ({ at: o.start_at, node: <CalmOccurrence key={o.id} o={o} nowIso={nowIso} /> })), ...d.previews.map((pr) => ({ at: pr.start_at, node: <CalmPreview key={pr.id} p={pr} /> }))]
            .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
            .map((x) => x.node)}
        </View>
      </View>,
    );
  }
  return (
    <View testID="calm-days" style={{ maxWidth: side ? 860 : 720, width: '100%', gap: 22, paddingTop: 6 }}>
      {out}
    </View>
  );
}

/** Zeile eines Termins: Uhrzeit, Titel, darunter nur, was gerade zutrifft (bald, Ort, Plätze knapp oder Warteliste). */
function CalmOccurrence({ o, nowIso }: { o: UpcomingRow; nowIso: string }) {
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!o.cancelled_at;
  const color = occurrenceColor(o);
  const now = new Date(nowIso).getTime();
  const soon =
    !cancelled && localDate(o.start_at) === localDate(nowIso) && new Date(o.end_at).getTime() > now && untilStart(o.start_at, o.end_at, now).kind !== 'days'
      ? untilText(tr, o, nowIso)
      : '';
  const seats = !cancelled && (o.capacity || o.waitlist) ? attendanceLabel(tr, o) : '';
  const sub = [soon, o.location ?? '', seats].filter(Boolean).join(', ');
  return (
    <CalmLine
      testID={`occ-${o.id}`}
      color={color}
      kind={cancelled || o.my_status === 'declined' ? 'quiet' : 'strong'}
      time={fmtTime(o.start_at, fmtLocale)}
      title={o.title}
      sub={sub}
      struck={cancelled}
      onPress={() => router.push(`/termin/${o.id}`)}
      mark={(ink, fill) => <CalmMark status={o.my_status} waitlistPos={o.my_waitlist_pos} pending={o.pending > 0} cancelled={cancelled} ink={ink} fill={fill} />}
    />
  );
}

/**
 * Termin in der Woche am Desktop („Minimalistisch“): Fläche in der Gruppenfarbe. In der schmalen Spalte nur Marken ohne
 * Wort; „Nicht dabei“ und Absage zeigt der Rahmen statt der Fläche, ausgeschrieben im Screenreader-Text.
 */
function CalmWeekItem({ o }: { o: UpcomingRow }) {
  const { locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!o.cancelled_at;
  const time = fmtTime(o.start_at, fmtLocale);
  const status = cancelled ? null : o.my_status;
  const label = [time, o.title, o.location, status ? statusLabel(status, locale) : null].filter(Boolean).join(', ');
  return (
    <CalmTile
      testID={`week-item-${o.id}`}
      color={occurrenceColor(o)}
      kind={cancelled || o.my_status === 'declined' ? 'quiet' : 'strong'}
      accessibilityLabel={label}
      time={time}
      title={o.title}
      sub={o.location}
      struck={cancelled}
      onPress={() => router.push(`/termin/${o.id}`)}
      mark={status && status !== 'declined' ? (ink, fill) => <CalmMark status={status} waitlistPos={o.my_waitlist_pos} ink={ink} fill={fill} /> : undefined}
    />
  );
}

/** Vorschau eines Termins anderer Gruppen (Migration 0032): gestrichelt, mit den Gruppen, Tippen öffnet die Vorschau. */
function CalmPreview({ p }: { p: PreviewRow }) {
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!p.cancelled_at;
  const names = eventGroups(p)
    .map((g) => g.name)
    .join(', ');
  return (
    <CalmLine
      testID={`preview-${p.id}`}
      kind="preview"
      color={null}
      time={p.all_day ? tr('calendar.allDay') : fmtTime(p.start_at, fmtLocale)}
      title={p.title}
      sub={[cancelled ? tr('calendar.previewCancelled') : tr('calendar.preview'), names].filter(Boolean).join(', ')}
      struck={cancelled}
      onPress={() => router.push(`/vorschau/${p.id}`)}
    />
  );
}

/**
 * Neuigkeiten in der Ansicht „Minimalistisch“: eine Zeile mit der wichtigsten bzw. neuesten, daneben „Alle“. Ohne Neuigkeit nur
 * der Weg zum Schreiben (wer darf) bzw. zur Liste, damit der Weg zu den Neuigkeiten bleibt.
 */
function CalmNews({ skipLead }: { skipLead?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { data: all } = useNewsHome();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  const top = skipLead ? leadOf(all) : undefined;
  const data = top ? all.filter((n) => n !== top) : all;
  const lead = data.find((n) => n.important || n.pinned) ?? [...data].sort((a, b) => ((a.published_at ?? '') < (b.published_at ?? '') ? 1 : -1))[0];
  if (!lead && !canWrite) return null;
  return (
    <View testID="news-home" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 720 }}>
      {lead ? (
        <Pressable
          testID={`news-${lead.id}`}
          accessibilityRole="button"
          onPress={() => router.push(`/neuigkeiten/${lead.id}`)}
          style={(s) => [{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' }, ...pressed(t)(s as never)]}
        >
          <Text numberOfLines={1} style={{ fontSize: FS.md - 1, color: t.muted }}>
            <Text style={{ fontWeight: '700', color: t.text }}>{lead.important ? tr('news.important') : tr('calendar.calm.news')}: </Text>
            {lead.title}
          </Text>
        </Pressable>
      ) : (
        <Pressable
          testID="news-home-write"
          accessibilityRole="button"
          onPress={() => router.push('/neuigkeiten/neu')}
          style={(s) => [{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' }, ...pressed(t)(s as never)]}
        >
          <Text numberOfLines={1} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
            {tr('news.write')}
          </Text>
        </Pressable>
      )}
      <Pressable
        testID="news-all"
        accessibilityRole="button"
        accessibilityLabel={tr('news.all')}
        onPress={() => router.push('/neuigkeiten')}
        style={(s) => [{ minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' }, ...pressed(t)(s as never)]}
      >
        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text, textDecorationLine: 'underline' }}>{tr('calendar.calm.allNews')}</Text>
      </Pressable>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Woche (ab Tablet)

/**
 * Woche ab Tablet-Breite: mit genug Platz links das Monatsblatt (eine Zeile wählt ihre Woche) und die Gruppen der Woche,
 * rechts der Zeitraum als Titel, Pfeile und „Heute“ als eine Gruppe, darunter die sieben Tage; schmaler stehen die Gruppen
 * als Zeile über den Tagen. ← → und T, Wischen mit zwei Fingern; die Spalten gleiten in die Richtung, in die man blättert.
 * Karten tragen die Farbe der Gruppe, die eigene Antwort als Punkt.
 */
function WeekView({
  previews,
  mine,
  focus,
  filter,
}: {
  previews: boolean;
  mine: boolean;
  /** Tag, über den man aus dem Monat kam */
  focus: string | null;
  /** „Alle | Meine“ in der Titelzeile */
  filter: ReactNode;
}) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const canCreate = useCanCreateEvent();
  const [todayKey] = useState(() => localDate(new Date().toISOString()));
  const earliest = useEarliestDay();
  const bounds = useMemo(() => weekBounds(todayKey, earliest), [todayKey, earliest]);
  const [offset, setOffset] = useRemembered('calendar.week.offset', 0);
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
          {/* „Minimalistisch“: nur das Monatsblatt; die Farben erklären die Termine selbst, die Tasten bleiben */}
          {calm ? null : <Legend rows={groups} />}
          {calm ? null : <Text style={{ fontSize: FS.xs, lineHeight: 17, color: t.faint }}>{tr('calendar.weekNav.keys')}</Text>}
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
          {filter}
          <StepNav
            id="week"
            atToday={offset === 0}
            onToday={() => go(0)}
            prev={{ label: tr('calendar.previousWeek'), disabled: offset <= bounds.min, onPress: () => step(-1) }}
            next={{ label: tr('calendar.nextWeek'), disabled: offset >= bounds.max, onPress: () => step(1) }}
          />
        </View>
        {side || calm ? null : <Legend rows={groups} horizontal />}
        <ArchiveNote state={week.archive} />
        <Animated.View style={[styles.week, calm && { gap: 14 }, slide.style]}>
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
                style={[
                  calm ? [styles.dayCalm, { borderTopColor: today ? t.text : t.divider }] : [styles.day, { backgroundColor: t.surface, borderColor: t.divider }],
                  today && !calm && { borderTopColor: accentText(t), borderTopWidth: 3 },
                  key === focus && (calm ? { backgroundColor: t.surface2 } : { borderColor: accentText(t), borderWidth: 2 }),
                  past && { opacity: 0.62 },
                ]}
              >
                {/* Schmale Spalten (Tablet, große Schrift): „+“ rutscht unter den Tag statt über den Rand */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {calm ? (
                    // Heute ohne Fläche: Ziffer und Wochentag in der Vereinsfarbe wie im Kopf der Liste
                    <View style={styles.weekHeadCalm}>
                      <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 34, color: today ? t.primary : t.text }}>{p.day}</Text>
                      <Text style={{ fontSize: FS.sm, fontWeight: today ? '700' : '500', color: today ? t.primary : t.muted }}>{p.weekdayShort}</Text>
                    </View>
                  ) : (
                    <View style={[styles.weekHead, today && { backgroundColor: t.primary }]}>
                      <Text style={{ fontSize: FS.xs, fontWeight: '500', color: today ? t.onPrimary : t.muted }}>{p.weekdayShort}</Text>
                      <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 24, color: today ? t.onPrimary : t.text }}>{p.day}</Text>
                    </View>
                  )}
                  <View style={{ flexGrow: 1 }} />
                  {/* „Minimalistisch“: angelegt wird über „Termin anlegen“, nicht an jedem Tag */}
                  {canCreate && !past && !calm ? (
                    <IconButton testID={`week-new-${key}`} icon={Plus} size={18} label={tr('calendar.createOnDate', { date: fmtDateValue(key, fmtLocale) })} onPress={() => router.push(`/termin/neu?date=${key}` as never)} />
                  ) : null}
                </View>
                {calm ? items.map((o) => <CalmWeekItem key={o.id} o={o} />) : null}
                {calm
                  ? extra.map((o) => (
                      <CalmTile
                        key={o.id}
                        testID={`week-preview-${o.id}`}
                        kind="preview"
                        color={null}
                        accessibilityLabel={tr('calendar.previewTitle', { title: o.title })}
                        time={fmtTime(o.start_at, fmtLocale)}
                        title={o.title}
                        struck={!!o.cancelled_at}
                        onPress={() => router.push(`/vorschau/${o.id}`)}
                      />
                    ))
                  : null}
                {(calm ? [] : items).map((o) => {
                  const stripe = occurrenceColors(o)[0] ?? t.primary;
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
                {(calm ? [] : extra).map((o) => (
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
 * Monatsraster (Mo–So). Nach vorn bis +12 Monate (Sync-Fenster, SPEC-v2 § 2.3), zurück online bis zum frühesten Termin
 * (archive.ts). „Meine Termine“ und die Vorschau anderer Gruppen gelten wie in der Woche.
 * Am Handy („Kalender“, SPEC-darstellung § 1.2): kompakte Tage mit Punkten, darunter die Woche des gewählten Tages wie in
 * der Liste. Ein Tipp auf einen Tag klappt den Monat auf dessen Woche zu, die Pfeile blättern dann Wochen; der Griff klappt
 * wieder auf. Ab Tablet: links die Kalenderwochen, im Tag die ersten Titel; Tag und KW öffnen die Woche mit diesem Tag.
 */
function MonthView({
  previews,
  mine,
  wide,
  onWeek,
  filter,
}: {
  previews: boolean;
  mine: boolean;
  wide: boolean;
  onWeek: (key: string) => void;
  /** ab Tablet „Alle | Meine“ in der Titelzeile */
  filter: ReactNode;
}) {
  const t = useTheme();
  const calm = useCalm();
  const readable = useDisplay().prefs.readable;
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const terms = useAllTerms();
  const E = terms.event;
  const scrollTo = useContext(ScreenScroll);
  const todayKey = localDate(new Date().toISOString());
  const thisMonth = todayKey.slice(0, 7);
  const first = calendarStart(todayKey, useEarliestDay()).slice(0, 7);
  const last = localDate(new Date(Date.now() + 365 * DAY).toISOString()).slice(0, 7);
  const [ym, setYm] = useRemembered('calendar.month.ym', thisMonth);
  const [selected, setSelected] = useRemembered<string | null>('calendar.month.day', todayKey);
  const [folded, setFolded] = useRemembered('calendar.month.folded', false);
  const fold = !wide && folded;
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
  // Ohne Wahl (anderer Monat als der laufende) der erste Tag mit Terminen, sonst der Erste: unter dem Raster steht immer eine Woche
  const sel = selected ?? days.find((k) => k.startsWith(ym) && byDay.get(k)?.items.length) ?? `${ym}-01`;
  const monday = weekMonday(sel, 0);
  const go = (n: number) => {
    const next = addMonths(ym, n);
    setYm(next);
    setSelected(next === thisMonth ? todayKey : null);
  };
  const inRange = (key: string) => monthsBetween(first, key.slice(0, 7)) >= 0 && monthsBetween(key.slice(0, 7), last) >= 0;
  const stepWeek = (dir: -1 | 0 | 1) => {
    const k = dir === 0 ? todayKey : addDays(sel, dir * 7);
    setSelected(k);
    setYm(k.slice(0, 7));
  };
  // Nach dem Zuklappen den Kopf des Monats nach oben holen, wenn er schon aus dem Bild gescrollt war
  const top = useRef<View>(null);
  const [jumped, setJumped] = useState(0);
  useEffect(() => {
    if (!jumped || !top.current) return;
    const el = top.current as unknown as { getBoundingClientRect?: () => { top: number } };
    if (el.getBoundingClientRect && el.getBoundingClientRect().top >= 0) return;
    scrollTo(top.current);
  }, [jumped, scrollTo]);
  const pick = (key: string) => {
    setSelected(key);
    setYm(key.slice(0, 7));
    setFolded(true);
    setJumped((n) => n + 1);
  };
  const weekdays = days.slice(0, 7).map((k) => dayParts(`${k}T12:00:00.000Z`, fmtLocale).weekdayShort);
  const rows = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7)).filter((r) => !fold || r[0] === monday);
  const week = isoWeek(monday).week;

  const cell = (key: string) => {
    const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
    const inMonth = fold || key.slice(0, 7) === ym;
    const today = key === todayKey;
    const active = !wide && sel === key;
    const day = byDay.get(key);
    const items = (day?.items ?? []).filter((o) => !o.cancelled_at);
    const count = items.length + (day?.previews.length ?? 0);
    let label = tr('calendar.home.dayA11y', { weekday: p.weekday, day: p.day, month: p.month });
    if (today) label = tr('calendar.home.dayA11yToday', { label });
    if (items.length) label = `${label}, ${tr('calendar.home.dayCount', { count: items.length, one: E.one, other: E.other })}`;
    const fg = today ? (calm ? t.primary : t.onPrimary) : inMonth ? t.text : t.faint;
    return (
      <Pressable
        key={key}
        testID={`month-day-${key}`}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={wide ? tr('calendar.opensWeek') : undefined}
        accessibilityState={{ selected: active }}
        onPress={() => (wide ? onWeek(key) : pick(key))}
        style={(s) => [
          styles.monthDay,
          wide ? { minHeight: 96 } : styles.monthDayPhone,
          // „Minimalistisch“: keine Kästen, nur eine Linie über dem Tag; der gewählte Tag leise hinterlegt
          calm
            ? [styles.monthDayCalm, wide && { alignItems: 'flex-start' }, { borderTopColor: t.divider, backgroundColor: active ? t.surface2 : 'transparent' }]
            : { borderColor: active ? accentText(t) : t.divider, backgroundColor: active ? t.surface2 : inMonth ? t.surface : 'transparent' },
          ...pressed(t)(s as never),
        ]}
      >
        <View style={[styles.monthNum, !wide && styles.monthNumPhone, today && !calm && { backgroundColor: t.primary }]}>
          <Text style={{ fontSize: FS.sm, fontWeight: today && calm ? '900' : '700', color: fg, fontVariant: ['tabular-nums'] }}>{p.day}</Text>
        </View>
        {wide ? (
          <View style={{ alignSelf: 'stretch' }}>
            {/* Die Titel sind kein eigenes Ziel (als 44 px hohe Knöpfe wäre der Monat höher als das Fenster): ein Klick in den
                Tag öffnet die Woche, dort steht jeder Termin als Knopf */}
            {items.slice(0, 3).map((o) => {
              const mark = calm ? calmFill(t, occurrenceColor(o), readable).fill : (occurrenceColors(o)[0] ?? accentText(t));
              return (
                <Text key={o.id} numberOfLines={1} style={{ fontSize: FS.xs, lineHeight: 19, paddingHorizontal: 3, color: inMonth ? t.text : t.muted }}>
                  <Text style={{ fontWeight: '700', color: mark }}>{calm ? '▎' : '■'} </Text>
                  {`${fmtTime(o.start_at, fmtLocale)} ${o.title}`}
                </Text>
              );
            })}
            {count > 3 ? <Text style={{ fontSize: FS.xs, color: t.muted, paddingHorizontal: 3 }}>{tr('calendar.moreCount', { count: count - Math.min(3, items.length) })}</Text> : null}
          </View>
        ) : calm ? (
          <View style={styles.bars}>
            {dayColors(items, t.primary, 4).map((c) => (
              <View key={c} style={[styles.bar, { backgroundColor: c }]} />
            ))}
          </View>
        ) : (
          <View style={styles.dots}>
            {dayColors(items, t.primary, 4).map((c) => (
              <View key={c} style={[styles.dot, { backgroundColor: c }]} />
            ))}
          </View>
        )}
      </Pressable>
    );
  };

  return (
    <View testID="month-view" style={{ gap: wide ? 10 : 6, maxWidth: wide ? undefined : 720 }}>
      <View ref={top} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 6 }}>
        <View style={{ flex: 1, minWidth: 160 }}>
          <Text testID="month-title" accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
            {fmtMonth(ym, fmtLocale)}
          </Text>
          {fold ? (
            <Text testID="month-kw" style={{ fontSize: FS.sm, color: t.muted }}>
              {tr('calendar.weekNav.kw', { week })}
            </Text>
          ) : null}
        </View>
        {filter}
        {fold ? (
          <StepNav
            id="month-week"
            atToday={monday === weekMonday(todayKey, 0)}
            onToday={() => stepWeek(0)}
            prev={{ label: tr('calendar.previousWeek'), disabled: !inRange(addDays(sel, -7)), onPress: () => stepWeek(-1) }}
            next={{ label: tr('calendar.nextWeek'), disabled: !inRange(addDays(sel, 7)), onPress: () => stepWeek(1) }}
          />
        ) : (
          <StepNav
            id="month"
            atToday={ym === thisMonth}
            onToday={() => go(monthsBetween(ym, thisMonth))}
            prev={{ label: tr('calendar.previousMonth'), disabled: monthsBetween(first, ym) <= 0, onPress: () => go(-1) }}
            next={{ label: tr('calendar.nextMonth'), disabled: monthsBetween(ym, last) <= 0, onPress: () => go(1) }}
          />
        )}
      </View>
      <ArchiveNote state={range.archive} />
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.monthRow}>
        {wide ? (
          <Text style={[styles.kw, { fontSize: FS.xs, fontWeight: '700', color: t.muted, textAlign: 'center' }]}>{tr('calendar.kwShort')}</Text>
        ) : null}
        {weekdays.map((w) => (
          <Text key={w} style={{ flex: 1, textAlign: 'center', fontSize: FS.xs, fontWeight: '700', color: t.muted }}>
            {w}
          </Text>
        ))}
      </View>
      {rows.map((r) => (
        <View key={r[0]} style={styles.monthRow}>
          {wide ? (
            <Pressable
              testID={`month-kw-${r[0]}`}
              accessibilityRole="button"
              accessibilityLabel={tr('calendar.openWeek', { week: isoWeek(r[0]).week })}
              onPress={() => onWeek(r[0])}
              style={(s) => [styles.kw, styles.kwCell, (s as { hovered?: boolean }).hovered && { backgroundColor: t.surface2 }, ...pressed(t)(s as never)]}
            >
              <Text style={{ fontSize: FS.xs, color: calm ? t.faint : t.muted, fontVariant: ['tabular-nums'] }}>{isoWeek(r[0]).week}</Text>
            </Pressable>
          ) : null}
          {r.map(cell)}
        </View>
      ))}
      {wide ? null : (
        <>
          <Pressable
            testID="month-fold"
            accessibilityRole="button"
            accessibilityState={{ expanded: !fold }}
            aria-expanded={!fold}
            accessibilityLabel={fold ? tr('calendar.showMonth') : tr('calendar.showWeek')}
            onPress={() => setFolded(!fold)}
            style={(s) => [styles.grab, ...pressed(t)(s as never)]}
          >
            <View style={[styles.grabBar, { backgroundColor: calm ? t.divider : t.border }]} />
            <Text style={{ fontSize: FS.xs, fontWeight: '700', color: t.muted }}>{fold ? tr('calendar.month') : tr('calendar.week')}</Text>
          </Pressable>
          <View testID="month-day-list" style={{ maxWidth: 720, width: '100%' }}>
            {calm ? (
              <CalmDays days={Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((k) => [k, byDay.get(k) ?? { items: [], previews: [] }])} />
            ) : (
              Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((k) => (
                <DaySection key={k} dayKey={k} items={byDay.get(k)?.items ?? []} previews={byDay.get(k)?.previews ?? []} selected={k === sel} />
              ))
            )}
          </View>
        </>
      )}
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
  calmDay: { gap: 10 },
  calmFree: { flexDirection: 'row', alignItems: 'baseline', gap: 12, paddingVertical: 2 },
  calmWeek: { paddingTop: 8, borderTopWidth: 1, fontSize: FS.sm, fontWeight: '700' },
  week: { flexDirection: 'row', gap: 8 },
  weekWrap: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  weekSide: { width: 212, gap: 18, paddingTop: 4 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  day: { flex: 1, minHeight: 320, borderWidth: 1, borderRadius: RADIUS, padding: 8, gap: 6 },
  weekHead: { alignItems: 'center', minWidth: 40, paddingVertical: 2, paddingHorizontal: 6, borderRadius: RADIUS },
  dayCalm: { flex: 1, minHeight: 320, borderTopWidth: 2, paddingTop: 8, gap: 6 },
  weekHeadCalm: { flexDirection: 'row', alignItems: 'baseline', gap: 6, minHeight: 36 },
  weekItem: { minHeight: 44, borderRadius: RADIUS, borderLeftWidth: 4, padding: 6, gap: 2 },
  weekPreview: { borderLeftWidth: 1, borderWidth: 1, borderStyle: 'dashed' },
  // Abstand 3: bei 360 px Breite bleibt jeder Tag mindestens 44 px breit
  monthRow: { flexDirection: 'row', gap: 3 },
  monthDay: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: RADIUS, padding: 4, gap: 4, alignItems: 'center' },
  monthDayCalm: { borderWidth: 0, borderTopWidth: 1, borderRadius: 0, paddingTop: 6 },
  bars: { gap: 2, alignItems: 'center' },
  bar: { width: 14, height: 3, borderRadius: 1.5 },
  monthNum: { minWidth: 26, height: 26, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  // Handy: 44 hoch statt fast quadratisch, damit unter fünf Wochen noch Termine stehen
  monthDayPhone: { minHeight: 44, paddingVertical: 3, gap: 3, justifyContent: 'center' },
  monthNumPhone: { height: 24 },
  kw: { width: 44, flexShrink: 0 },
  kwCell: { alignItems: 'center', justifyContent: 'center', borderRadius: RADIUS },
  grab: { minHeight: 44, alignItems: 'center', justifyContent: 'center', gap: 4 },
  grabBar: { width: 36, height: 4, borderRadius: 2 },
  fabRound: { position: 'absolute', right: 16, bottom: 16, width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', elevation: 6 },
});
