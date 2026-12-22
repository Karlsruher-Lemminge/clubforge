/**
 * Kalender (Entwurf „Startblock“): die Woche als Leiste, darunter die Termine nach Tagen. Am Handy schwebt „Termin anlegen“
 * über der Reiterleiste; ab Tablet-Breite steht die Aktion im Kopf, dazu die Wochenansicht als Standard. Die Monatsansicht
 * gibt es überall. Was als Nächstes ansteht, Neuigkeiten, Umfragen und Karten zeigt „Heute“ (`ui/home`).
 * Wochen wechseln (Entwurf „Wochenwechsel“): Bausteine in `src/ui/week-nav.tsx`.
 */
import { addDays, CALENDAR_MINE, type CalendarMode, canAnswer, dismissBanner, isMyOccurrence, localDate } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useGlobalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useArchiveCut, useCalendarRange, useEarliestDay } from '../../archive';
import { useAllTerms } from '../../club-config';
import { useCanCreateEvent, useDismissed, useDismissedLoading, useNowIso, useUpcoming } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { CalendarGroupsHint, useGroupCounts } from '../calendar-groups';
import { daysBetween } from '../dates';
import { PreviewToggle, usePreviews, usePreviewsShown } from '../event-preview';
import { Plus } from '../icons';
import { Button, PrimaryAction, Screen, ScreenHeader, Segmented } from '../kit';
import { useWidthClass } from '../layout';
import { OnboardingGate } from '../onboarding';
import { useRemembered } from '../remember';
import { useCompactPane, useSelectedOccurrence } from '../split';
import { onFill, useTheme } from '../theme';
import { dayStartIso, JumpSheet, weekBounds, weekMonday, WeekStrip } from '../week-nav';
import { ListView } from './list';
import { useCalendarMode } from './mode';
import { MonthView } from './month';
import { ArchiveNote, type CalendarOnly, DAY, type OccurrenceFilter, pressed } from './parts';
import { WeekView } from './week';

/** „Meine Termine“ je Gerät und Verein merken (lokale Tabelle `dismissed_banner` wie die Vorschau-Einstellung). */
function useCalendarMine(): [boolean, (mine: boolean) => void] {
  const db = usePowerSync();
  const mine = useDismissed().has(CALENDAR_MINE);
  const set = (on: boolean) => void dismissBanner(db, CALENDAR_MINE, on);
  return [mine, set];
}

export function CalendarScreen() {
  const { t: tr } = useI18n();
  const t = useTheme();
  // Ansicht „Minimalistisch“ (F-DAR-04): ohne Wochenleiste, Liste nach Tagen
  const calm = useCalm();
  // Ab Tablet-Breite Liste, Woche und Monat zur Wahl, die Woche als Standard (F-EVT-01 AK2); am Handy Liste und Monat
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
  // Terminvorschau anderer Gruppen (Migration 0032): unter den echten Terminen des Tages, abschaltbar je Gerät
  const previews = usePreviews(range.from, range.to);
  const [showPreviews, setShowPreviews] = usePreviewsShown();
  const [mine, setMine] = useCalendarMine();
  // „Ohne Antwort“ nur für diese Sitzung gemerkt: beim nächsten Start soll niemand Termine vermissen
  const [open, setOpen] = useRemembered('calendar.open', false);
  const only: CalendarOnly = open ? 'open' : mine ? 'mine' : 'all';
  const setOnly = (k: CalendarOnly) => {
    setOpen(k === 'open');
    if (k !== 'open') setMine(k === 'mine');
  };
  const minute = useNowIso(60_000);
  const now = only === 'open' ? minute : '';
  const match = useMemo<OccurrenceFilter>(() => (only === 'open' ? (o) => canAnswer(o, now) : only === 'mine' ? isMyOccurrence : null), [only, now]);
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
  // Der Filter gilt für Wochenleiste, Liste, Woche und Monat; Vorschauen anderer Gruppen gehören nicht dazu
  const source = offset === 0 ? upcoming : later;
  const rows = useMemo(() => (match ? source.data.filter(match) : source.data), [match, source.data]);
  const stripRows = useMemo(() => (match ? strip.data.filter(match) : strip.data), [match, strip.data]);
  const shown = showPreviews && only === 'all' ? previews.data : [];
  const listPreviews = showPreviews && only === 'all' ? (offset === 0 ? previews.data : laterPreviews.data) : [];
  // Hinweis und Vorschauen stehen über bzw. zwischen den Terminen: Kämen sie erst nach der Liste, spränge sie unter dem
  // Finger weg. Deshalb alles gemeinsam zeigen; die Abfragen laufen nebeneinander
  const groupsLoading = useGroupCounts().loading;
  const dismissedLoading = useDismissedLoading();
  const settled = !upcoming.isLoading && !previews.isLoading && !groupsLoading && !dismissedLoading;
  const toDay = useCallback(
    (key: string) => {
      setOffset(Math.min(bounds.max, Math.max(bounds.min, Math.floor(daysBetween(weekMonday(range.today, 0), key) / 7))));
      setFocus((f) => ({ key, n: (f?.n ?? 0) + 1 }));
    },
    [bounds, range.today],
  );
  const week = wide && mode === 'week';
  const month = mode === 'month';
  // Ohne Liste steht die Wochenleiste nicht da: Woche und Monat zeigen die Tage selbst
  const grid = week || month;
  // Aus dem Monat in die Woche (Klick auf Tag oder KW): Woche der Wochenansicht vorgeben, den Tag dort hervorheben
  const [, setWeekOffset] = useRemembered('calendar.week.offset', 0);
  const [weekFocus, setWeekFocus] = useState<string | null>(null);
  const changeMode = (m: CalendarMode) => {
    setWeekFocus(null);
    setMode(m);
    // Woche und Monat brauchen die ganze Breite: der rechts geöffnete Termin stünde sonst allein da
    if (opened && m !== 'list') router.navigate('/kalender');
  };
  const openWeek = (key: string) => {
    setWeekOffset(Math.min(bounds.max, Math.max(bounds.min, daysBetween(weekMonday(range.today, 0), weekMonday(key, 0)) / 7)));
    setWeekFocus(key);
    setMode('week');
  };
  // „Alle offenen“ auf „Heute“: `/kalender?filter=offen` zeigt die Liste ab heute, einmalig und nicht bei jedem Zurück
  // Global, weil die Liste zweispaltig neben der Route steht (SplitFrame) und deren eigene Parameter nicht sieht
  const { filter: wanted } = useGlobalSearchParams<{ filter?: string }>();
  useEffect(() => {
    if (wanted !== 'offen') return;
    setOpen(true);
    setMode('list');
    setOffset(0);
    router.replace('/kalender');
  }, [wanted, setOpen, setMode, setOffset]);
  const create = () => router.push('/termin/neu');
  const createLabel = tr('calendar.createOne', { one: E.one });
  const fill = onFill(t);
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
        { key: 'list', label: tr('calendar.list'), testID: 'mode-list' },
        { key: 'week', label: tr('calendar.week'), testID: 'mode-week' },
        { key: 'month', label: tr('calendar.month'), testID: 'mode-month' },
      ]}
    />
  );
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Screen testID="calendar" remember={`calendar.${mode}`} wide={wide && mode !== 'list'}>
        <ScreenHeader
          title={tr('nav.calendar')}
          actions={
            wide ? (
              <>
                {compact ? null : modes}
                {canCreate ? <PrimaryAction compact={size === 'tablet'} testID="event-new-btn" label={createLabel} onPress={create} /> : null}
              </>
            ) : null
          }
        />
        <OnboardingGate redirect={!opened}>
          {compact ? <View style={{ flexDirection: 'row' }}>{modes}</View> : null}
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
              match={match}
              onClose={() => setJump(false)}
              onPick={(key) => {
                setJump(false);
                toDay(key);
              }}
            />
          ) : null}
          {grid || calm || !settled || only !== 'all' ? null : <CalendarGroupsHint upcoming={upcoming.data.length} previews={shown.length} />}
          {wide && !grid && settled ? <View style={{ flexDirection: 'row', maxWidth: 720 }}>{filter}</View> : null}
          {month ? (
            <MonthView previews={showPreviews && only === 'all'} match={match} wide={wide} onWeek={openWeek} filter={wide ? filter : null} />
          ) : week ? (
            <WeekView previews={showPreviews && only === 'all'} match={match} focus={weekFocus} filter={filter} />
          ) : (
            <>
              <ArchiveNote state={offset === 0 ? 'none' : later.archive} />
              {settled ? (
                <ListView
                  data={rows}
                  previews={listPreviews}
                  isLoading={source.isLoading}
                  week={{ from: offset === 0 ? range.today : monday, to: addDays(monday, 6) }}
                  focus={focus}
                  only={only}
                  calm={calm}
                  onShowAll={() => setOnly('all')}
                />
              ) : null}
            </>
          )}
          {previews.data.length && only === 'all' ? <PreviewToggle shown={showPreviews} onChange={setShowPreviews} /> : null}
          {(calm || grid) && settled && only === 'all' ? <CalendarGroupsHint upcoming={upcoming.data.length} previews={shown.length} /> : null}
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

const styles = StyleSheet.create({
  fab: { position: 'absolute', right: 16, bottom: 16, minHeight: 52, paddingLeft: 16, paddingRight: 20, elevation: 6 },
  fabRound: { position: 'absolute', right: 16, bottom: 16, width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', elevation: 6 },
});
