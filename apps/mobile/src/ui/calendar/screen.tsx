/**
 * Kalender (Entwurf 0.8.3). Am Handy: Monat und Kalenderwoche als Seitentitel (der Pfeil daneben öffnet die Monatsansicht), die Woche als
 * Leiste, eine Reihe Filter, darunter die Termine nach Tagen; „+“ im Kopf legt an. Ab Tablet-Breite Woche, Monat und Liste
 * zur Wahl, die Woche als Standard. Hinweis und Schalter zu Terminen anderer Gruppen stehen immer unter den Terminen.
 * Was als Nächstes ansteht, Neuigkeiten, Umfragen und Karten zeigt „Heute“ (`ui/home`).
 */
import { CALENDAR_MINE, CALENDAR_TITLE_HINT, type CalendarMode, canAnswer, cap, dateLocale, dismissBanner, fmtMonth, isMyOccurrence, isoWeek, localDate, weekRange } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router, useGlobalSearchParams } from 'expo-router';
import { type ComponentProps, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';

import { useArchiveCut, useCalendarRange, useEarliestDay } from '../../archive';
import { useAllTerms } from '../../club-config';
import { useCanCreateEvent, useDismissed, useNowIso, useUpcoming } from '../../data';
import { useI18n } from '../../i18n';
import { useMe } from '../../session';
import { CalendarGroupsHint, useGroupsHint } from '../calendar-groups';
import { dayParts, daysBetween } from '../dates';
import { PreviewToggle, usePreviews, usePreviewsShown } from '../event-preview';
import { FS } from '../fonts';
import { ChevronDown, ChevronUp, Plus, X } from '../icons';
import { Button, IconButton, Screen, ScreenHeader, Segmented, Text, useTextScale } from '../kit';
import { useWidthClass } from '../layout';
import { ListPlaceholders, useFirstSync } from '../list-placeholders';
import { OnboardingGate } from '../onboarding';
import { useRemembered } from '../remember';
import { useCompactPane, useInListPane, useSelectedOccurrence } from '../split';
import { useTabAgain } from '../tab-again';
import { ACTION_RADIUS, useTheme } from '../theme';
import { dayStartIso, JumpSheet, weekBounds, weekMonday, weekMonth, WeekStrip } from '../week-nav';
import { ListView } from './list';
import { useCalendarMode } from './mode';
import { MonthView, useMonthState } from './month';
import { ArchiveNote, type CalendarOnly, DAY, type OccurrenceFilter, pressed } from './parts';
import { useWeekSub, WeekView } from './week';

/** „Meine Termine“ je Gerät und Verein merken (lokale Tabelle `dismissed_banner` wie die Vorschau-Einstellung). */
function useCalendarMine(): [boolean, (mine: boolean) => void] {
  const db = usePowerSync();
  const mine = useDismissed().has(CALENDAR_MINE);
  const set = (on: boolean) => void dismissBanner(db, CALENDAR_MINE, on);
  return [mine, set];
}

/** Einmaliger Hinweis am Handy, dass der Pfeil im Kopf den Monat öffnet; weg nach dem ersten Mal oder über das Kreuz. */
function useTitleHint(): { loading: boolean; shown: boolean; done: () => void } {
  const db = usePowerSync();
  const q = useQuery('SELECT id FROM dismissed_banner WHERE id = ?', [CALENDAR_TITLE_HINT]);
  const shown = !q.isLoading && !q.data.length;
  return { loading: q.isLoading, shown, done: () => void (shown && dismissBanner(db, CALENDAR_TITLE_HINT)) };
}

/** Pfeil im Kopf neben dem Titel: klappt den Monat auf und zu. Rückt an den Titel heran, damit der Kopf ab 360 px einzeilig bleibt. */
function Unfold({ testID, label, open, onPress }: { testID: string; label: string; open: boolean; onPress: () => void }) {
  const t = useTheme();
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-expanded={open}
      onPress={onPress}
      style={(s) => [{ width: 44, height: 44, marginLeft: -12, borderRadius: ACTION_RADIUS, alignItems: 'center', justifyContent: 'center' }, ...pressed(t)(s as never)]}
    >
      <Icon size={22} color={t.text} />
    </Pressable>
  );
}

export function CalendarScreen() {
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const t = useTheme();
  const size = useWidthClass();
  const wide = size !== 'phone';
  // Ansicht, Woche und Monat bleiben, wenn man aus einem Termin zurückkommt (remember.ts)
  const [mode, setMode] = useCalendarMode();
  // Liste links neben einem geöffneten Termin (split.tsx); in der schmalen Spalte stehen die Ansichten unter dem Titel
  const compact = useCompactPane();
  const opened = useSelectedOccurrence();
  const canCreate = useCanCreateEvent();
  const E = useAllTerms().event;
  // Fenster bewusst fest beim ersten Rendern, sonst würde die Abfrage bei jedem Rendern neu starten
  const [range] = useState(() => {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: new Date(from.getTime() + 90 * DAY).toISOString(), today: localDate(from.toISOString()) };
  });
  const upcoming = useUpcoming(range.from, range.to);
  // Terminvorschau anderer Gruppen (Migration 0032): nach der Uhrzeit zwischen den Terminen, abschaltbar je Gerät
  const previews = usePreviews(range.from, range.to);
  const [showPreviews, setShowPreviews] = usePreviewsShown();
  const [mine, setMine] = useCalendarMine();
  // „Ohne Antwort“ nur für diese Sitzung gemerkt: beim nächsten Start soll niemand Termine vermissen
  const me = useMe();
  const [open, setOpen] = useRemembered('calendar.open', false);
  const only: CalendarOnly = open ? 'open' : mine ? 'mine' : 'all';
  const setOnly = (k: CalendarOnly) => {
    setOpen(k === 'open');
    if (k !== 'open') setMine(k === 'mine');
  };
  const minute = useNowIso(60_000);
  const now = only === 'open' ? minute : '';
  const match = useMemo<OccurrenceFilter>(() => (only === 'open' ? (o) => canAnswer(o, now) : only === 'mine' ? (o) => isMyOccurrence(o, me) : null), [only, now, me]);
  // Woche der Leiste (0 = laufende). Abseits davon beginnt die Liste am Montag dieser Woche statt heute; eigene
  // Abfrage, in der laufenden Woche leer (dort gilt `upcoming`, keine zweite Beobachtung derselben Zeilen)
  const [offset, setOffsetOnly] = useRemembered('calendar.list.offset', 0);
  const [jump, setJump] = useState(false);
  // Tag, zu dem die Liste scrollen soll; `n` zählt mit, damit derselbe Tag nochmal scrollt
  const [focus, setFocus] = useState<{ key: string; n: number } | null>(null);
  // Beim Blättern gilt der angetippte Tag nicht mehr: leer stünde er sonst in einer fremden Woche
  const setOffset = useCallback(
    (n: number) => {
      setOffsetOnly(n);
      setFocus(null);
    },
    [setOffsetOnly],
  );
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
  // Der Filter gilt für Wochenleiste, Liste, Woche und Monat; Vorschauen anderer Gruppen gehören nicht dazu
  const source = offset === 0 ? upcoming : later;
  const rows = useMemo(() => (match ? source.data.filter(match) : source.data), [match, source.data]);
  const stripRows = useMemo(() => (match ? strip.data.filter(match) : strip.data), [match, strip.data]);
  const shown = showPreviews && only === 'all' ? previews.data : [];
  const listPreviews = showPreviews && only === 'all' ? (offset === 0 ? previews.data : laterPreviews.data) : [];
  // Vorschauen und der Hinweis zum Titel stehen zwischen bzw. über den Terminen: Kämen sie erst nach der Liste, spränge sie
  // unter dem Finger weg. Deshalb alles gemeinsam zeigen; die Abfragen laufen nebeneinander
  const hint = useGroupsHint();
  const titleHint = useTitleHint();
  const firstSync = useFirstSync();
  const settled = !upcoming.isLoading && !previews.isLoading && !titleHint.loading;
  const toDay = useCallback(
    (key: string) => {
      setOffsetOnly(Math.min(bounds.max, Math.max(bounds.min, Math.floor(daysBetween(weekMonday(range.today, 0), key) / 7))));
      setFocus((f) => ({ key, n: (f?.n ?? 0) + 1 }));
    },
    [bounds, range.today, setOffsetOnly],
  );
  const week = wide && mode === 'week';
  const month = mode === 'month';
  // Ohne Liste steht die Wochenleiste nicht da: Woche und Monat zeigen die Tage selbst
  const grid = week || month;
  // Aus dem Monat in die Woche (Klick auf Tag oder KW): Woche der Wochenansicht vorgeben, den Tag dort hervorheben
  const [weekOffset, setWeekOffset] = useRemembered('calendar.week.offset', 0);
  const [weekFocus, setWeekFocus] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const weekStart = weekMonday(range.today, weekOffset);
  const weekSub = useWeekSub(weekStart, weekOffset);
  const months = useMonthState(range.today);
  // Reiter „Kalender“ noch einmal angetippt: in der gewählten Ansicht zurück zu heute, `Screen` scrollt nach oben
  useTabAgain(useInListPane(), () => {
    const today = localDate(new Date().toISOString());
    setOffset(0);
    setWeekOffset(0);
    setWeekFocus(null);
    months.setYm(today.slice(0, 7));
    months.setSelected(today);
  });
  const changeMode = (m: CalendarMode) => {
    setWeekFocus(null);
    setPanel(false);
    setMode(m);
    // Woche und Monat brauchen die ganze Breite: der rechts geöffnete Termin stünde sonst allein da
    if (opened && m !== 'list') router.navigate('/calendar');
  };
  // Am Handy: der Pfeil neben dem Titel öffnet den Monat der gezeigten Woche und führt zurück zur Liste
  const toggleMonth = () => {
    titleHint.done();
    if (month) return changeMode('list');
    months.setYm(offset === 0 ? range.today.slice(0, 7) : weekMonth(monday));
    months.setSelected(offset === 0 ? range.today : monday);
    months.setFolded(false);
    changeMode('month');
  };
  const openWeek = (key: string) => {
    setWeekOffset(Math.min(bounds.max, Math.max(bounds.min, daysBetween(weekMonday(range.today, 0), weekMonday(key, 0)) / 7)));
    setWeekFocus(key);
    setMode('week');
  };
  // „Alle offenen“ auf „Heute“: `/calendar?filter=offen` zeigt die Liste ab heute, einmalig und nicht bei jedem Zurück
  // Global, weil die Liste zweispaltig neben der Route steht (SplitFrame) und deren eigene Parameter nicht sieht
  const { filter: wanted } = useGlobalSearchParams<{ filter?: string }>();
  useEffect(() => {
    if (wanted !== 'offen') return;
    setOpen(true);
    setMode('list');
    setOffset(0);
    router.replace('/calendar');
  }, [wanted, setOpen, setMode, setOffset]);
  const create = () => router.push('/events/new');
  const createLabel = tr('calendar.createOne', { one: E.one });
  const filter = (
    <View testID="calendar-filter" style={{ flexDirection: 'row', flexShrink: 1 }}>
      <Segmented
        value={only}
        onChange={setOnly}
        options={[
          { key: 'all', label: tr('calendar.filter.all', { events: E.other }), testID: 'filter-all' },
          { key: 'mine', label: tr('calendar.filter.mine', { events: E.other }), testID: 'filter-mine' },
          { key: 'open', label: tr('calendar.filter.open'), testID: 'filter-open' },
        ]}
      />
    </View>
  );
  const modes = (
    <Segmented
      value={mode}
      onChange={changeMode}
      options={[
        { key: 'week', label: tr('calendar.week'), testID: 'mode-week' },
        { key: 'month', label: tr('calendar.month'), testID: 'mode-month' },
        { key: 'list', label: tr('calendar.list'), testID: 'mode-list' },
      ]}
    />
  );
  const monthName = (ym: string) => dayParts(`${ym}-15T12:00:00.000Z`, fmtLocale).month;
  const { width: windowWidth } = useWindowDimensions();
  // Neben den vier Knöpfen im Kopf reicht der Platz für das lange Wort erst ab 390 pt
  const large = useTextScale() >= 1.5 || windowWidth < 390;
  const kwLong = (m: string) => (large ? `${tr('calendar.kwShort')} ${isoWeek(m).week}` : tr('calendar.weekNav.weekLong', { week: isoWeek(m).week }));
  // Der Titel sagt, was man sieht: am Handy den Monat, am Rechner den Zeitraum der Woche bzw. den Monat
  const header: ComponentProps<typeof ScreenHeader> = !wide
    ? {
        title: monthName(month ? months.ym : weekMonth(monday)),
        testID: month ? 'month-title' : 'week-title',
        subtitle: month ? months.ym.slice(0, 4) : kwLong(monday),
      }
    : month
      ? { title: fmtMonth(months.ym, fmtLocale), testID: 'month-title' }
      : week
        ? { title: weekRange(weekStart, fmtLocale), testID: 'week-title', subtitle: weekSub }
        : { title: tr('nav.calendar') };
  // Neben dem Titel: am Handy der ganze Monat, in der Woche das Monatsblatt
  const unfold = !wide ? (
    <Unfold testID={month ? 'mode-list' : 'mode-month'} label={tr(month ? 'calendar.weekNav.showList' : 'calendar.showMonth')} open={month} onPress={toggleMonth} />
  ) : week ? (
    <Unfold testID="week-month" label={tr('calendar.weekNav.jump')} open={panel} onPress={() => setPanel((p) => !p)} />
  ) : null;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Screen testID="calendar" remember={`calendar.${mode}`} wide={wide && mode !== 'list'}>
        <ScreenHeader
          {...header}
          actions={
            <>
              {unfold}
              {wide && !compact ? modes : null}
              {!canCreate ? null : size === 'desktop' && !compact ? (
                <Button testID="event-new-btn" label={cap(E.one)} a11yLabel={createLabel} icon={Plus} onPress={create} />
              ) : (
                <IconButton testID="event-new-btn" icon={Plus} label={createLabel} filled={wide} onPress={create} />
              )}
            </>
          }
        />
        <OnboardingGate redirect={!opened}>
          {compact ? <View style={{ flexDirection: 'row' }}>{modes}</View> : null}
          {grid ? (
            // Am Handy steht der Filter sonst mit den Pfeilen unter der Leiste, ab Tablet in der Zeile der Pfeile
            wide ? null : <View style={{ flexDirection: 'row' }}>{filter}</View>
          ) : (
            <WeekStrip
              offset={offset}
              bounds={bounds}
              todayKey={range.today}
              rows={stripRows}
              selected={focus?.key ?? null}
              onOffset={setOffset}
              onDay={toDay}
              onJump={wide ? () => setJump(true) : undefined}
              filter={filter}
            />
          )}
          {jump ? (
            <JumpSheet
              todayKey={range.today}
              monday={monday}
              match={match}
              onClose={() => setJump(false)}
              onPick={(key) => {
                setJump(false);
                toDay(key);
              }}
            />
          ) : null}
          {wide || month || !settled || !titleHint.shown ? null : (
            <View testID="calendar-title-hint" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginVertical: -10 }}>
              <Text style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{tr('calendar.weekNav.titleHint')}</Text>
              <IconButton testID="calendar-title-hint-close" icon={X} size={16} label={tr('calendar.hideHint')} onPress={titleHint.done} />
            </View>
          )}
          {wide && !grid && settled ? <View style={{ flexDirection: 'row' }}>{filter}</View> : null}
          {month ? (
            <MonthView state={months} previews={showPreviews && only === 'all'} match={match} wide={wide} onWeek={openWeek} filter={wide ? filter : null} />
          ) : week ? (
            <WeekView
              todayKey={range.today}
              offset={weekOffset}
              onOffset={setWeekOffset}
              bounds={bounds}
              previews={showPreviews && only === 'all'}
              match={match}
              focus={weekFocus}
              filter={filter}
              panel={panel}
              onPanel={setPanel}
            />
          ) : (
            <>
              <ArchiveNote state={offset === 0 ? 'none' : later.archive} />
              {settled ? (
                <ListView
                  data={rows}
                  previews={listPreviews}
                  isLoading={source.isLoading || firstSync}
                  focus={focus}
                  only={only}
                  onShowAll={() => setOnly('all')}
                />
              ) : (
                <ListPlaceholders testID="calendar-loading" />
              )}
            </>
          )}
          {/* Nie über den Terminen (Entwurf 0.8.3), aber in jeder Ansicht erreichbar */}
          {settled && only === 'all' ? (
            <View style={{ gap: 12, marginTop: 8 }}>
              {previews.data.length ? <PreviewToggle shown={showPreviews} onChange={setShowPreviews} /> : null}
              <CalendarGroupsHint state={hint} upcoming={upcoming.data.length} previews={shown.length} />
            </View>
          ) : null}
        </OnboardingGate>
      </Screen>
    </View>
  );
}
