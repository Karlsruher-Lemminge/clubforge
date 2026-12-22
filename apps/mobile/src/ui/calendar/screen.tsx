/**
 * Kalender (Entwurf „Startblock“): oben der nächste eigene Start, die Woche als Leiste und eine kompakte Zeile mit den
 * Neuigkeiten, darunter die Termine nach Tagen. Am Handy schwebt „Termin anlegen“ über der Reiterleiste; ab Tablet-Breite
 * steht die Aktion im Kopf, dazu die Wochenansicht als Standard. Die Monatsansicht gibt es überall (am Handy über den Knopf
 * im Kopf).
 * Wochen wechseln (Entwurf „Wochenwechsel“): Bausteine in `src/ui/week-nav.tsx`.
 */
import { addDays, CALENDAR_MINE, type CalendarMode, dismissBanner, isMyOccurrence, localDate } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useArchiveCut, useCalendarRange, useEarliestDay } from '../../archive';
import { useAllTerms, useModules } from '../../club-config';
import { useCanCreateEvent, useDismissed, useUpcoming } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { CalendarGroupsHint } from '../calendar-groups';
import { daysBetween } from '../dates';
import { PreviewToggle, usePreviews, usePreviewsShown } from '../event-preview';
import { ExtCards } from '../extensions';
import { CalmNews, NewsLead, NewsStrip } from '../home/news';
import { NextStart } from '../home/next-start';
import { Plus } from '../icons';
import { Button, PrimaryAction, Screen, ScreenHeader, Segmented } from '../kit';
import { useWidthClass } from '../layout';
import { OnboardingGate } from '../onboarding';
import { OpenPolls } from '../poll';
import { useRemembered } from '../remember';
import { RulesPrompt } from '../report';
import { useCompactPane, useSelectedOccurrence } from '../split';
import { onFill, useTheme } from '../theme';
import { dayStartIso, JumpSheet, weekBounds, weekMonday, WeekStrip } from '../week-nav';
import { ListView } from './list';
import { useCalendarMode } from './mode';
import { MonthView } from './month';
import { ArchiveNote, DAY, pressed } from './parts';
import { WeekView } from './week';

/** „Meine Termine“ je Gerät und Verein merken (lokale Tabelle `dismissed_banner` wie die Vorschau-Einstellung). */
function useCalendarMine(): [boolean, (mine: boolean) => void] {
  const db = usePowerSync();
  const mine = useDismissed().has(CALENDAR_MINE);
  const set = (on: boolean) => void dismissBanner(db, CALENDAR_MINE, on);
  return [mine, set];
}

export function CalendarScreen() {
  const modules = useModules();
  const { t: tr } = useI18n();
  const t = useTheme();
  // Ansicht „Minimalistisch“ (F-DAR-04): ohne Karte des nächsten Starts und Wochenleiste, Neuigkeiten als eine Zeile, Liste nach Tagen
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

const styles = StyleSheet.create({
  fab: { position: 'absolute', right: 16, bottom: 16, minHeight: 52, paddingLeft: 16, paddingRight: 20, elevation: 6 },
  fabRound: { position: 'absolute', right: 16, bottom: 16, width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', elevation: 6 },
});
