/**
 * Kalender (Entwurf „Startblock“): oben der nächste eigene Start, die Woche als Leiste und eine kompakte Zeile mit den
 * Neuigkeiten, darunter die Termine nach Tagen. Am Handy schwebt „Termin anlegen“ über der Reiterleiste; am Desktop steht
 * die Aktion im Kopf, dazu die Wochenansicht. Die Monatsansicht gibt es überall (am Handy über den Knopf im Kopf).
 */
import { addMonths, CALENDAR_MINE, dateLocale, fmtDateValue, fmtDayLong, fmtMonth, fmtTime, isMyOccurrence, localDate, monthGrid, monthsBetween, statusLabel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { eventGroups, type UpcomingRow, useCanCreateEvent, useDismissed, useNowIso, useUpcoming } from '../src/data';
import { useI18n } from '../src/i18n';
import { daysBetween, dayParts, startOfWeek, untilStart, weekDays } from '../src/ui/dates';
import { FAMILY, FS } from '../src/ui/fonts';
import { CalendarDays, Check, ChevronLeft, ChevronRight, ListIcon, Plus } from '../src/ui/icons';
import { OpenPolls } from '../src/ui/poll';
import { RulesPrompt } from '../src/ui/report';
import { Button, EmptyState, GroupChips, IconButton, PrimaryAction, Screen, ScreenHeader, Segmented, StatusPill, Tag, Text } from '../src/ui/kit';
import { useAllTerms, useModule, useModules } from '../src/club-config';
import { useNewsHome, useNewsTargets } from '../src/news';
import { newsMeta } from '../src/ui/news';
import { CalendarGroupsHint } from '../src/ui/calendar-groups';
import { PreviewCard, type PreviewRow, PreviewToggle, usePreviews, usePreviewsShown } from '../src/ui/event-preview';
import { ExtCards } from '../src/ui/extensions';
import { OnboardingGate } from '../src/ui/onboarding';
import { accentText, focusRing, RADIUS, statusDot, type Theme, useTheme } from '../src/ui/theme';
import { RouteBadge } from '../src/ui/occurrence-attachments';
import { RideHint } from '../src/ui/rides';

const DAY = 86_400_000;
const HEX = /^#[0-9a-f]{6}$/i;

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
  const wide = useWindowDimensions().width >= 900;
  const [mode, setMode] = useState<'list' | 'week' | 'month'>('list');
  // Tag aus der Wochenleiste: zeigt nur diesen Tag in der Liste (null = alle)
  const [day, setDay] = useState<string | null>(null);
  const canCreate = useCanCreateEvent();
  const E = useAllTerms().event;
  // Fenster bewusst fest beim ersten Rendern, sonst würde die Abfrage bei jedem Rendern neu starten
  const [range] = useState(() => {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: new Date(from.getTime() + 90 * DAY).toISOString() };
  });
  const upcoming = useUpcoming(range.from, range.to);
  // Terminvorschau anderer Gruppen (Migration 0032): unter den echten Terminen des Tages, abschaltbar je Gerät
  const previews = usePreviews(range.from, range.to);
  const [showPreviews, setShowPreviews] = usePreviewsShown();
  const [mine, setMine] = useCalendarMine();
  // „Meine Termine“ gilt für Wochenleiste, Liste und Wochenansicht; Vorschauen anderer Gruppen gehören nicht dazu
  const rows = useMemo(() => (mine ? upcoming.data.filter(isMyOccurrence) : upcoming.data), [mine, upcoming.data]);
  const shown = showPreviews && !mine ? previews.data : [];
  const week = wide && mode === 'week';
  const month = mode === 'month';
  // Ohne Liste stehen „Dein nächster Start“ und die Wochenleiste nicht da: Woche und Monat zeigen die Tage selbst
  const grid = week || month;
  const create = () => router.push('/termin/neu');
  const createLabel = tr('calendar.createOne', { one: E.one });
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Screen testID="calendar">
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
                {canCreate ? <PrimaryAction testID="event-new-btn" label={createLabel} onPress={create} /> : null}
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
          {grid ? null : <WeekStrip rows={rows} selected={day} onSelect={setDay} />}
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
            <ListView
              data={rows}
              previews={shown}
              isLoading={upcoming.isLoading}
              day={day}
              onClearDay={() => setDay(null)}
              mine={mine}
              onShowAll={() => setMine(false)}
            />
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

// ------------------------------------------------------------------------------------------------- Wochenleiste

/**
 * Die laufende Woche (Mo–So) mit Punkten in den Farben der Termine des Tages. Tippen zeigt nur diesen Tag in der Liste,
 * nochmal Tippen alle. Vergangene Tage sind leise und nicht wählbar: die Liste beginnt heute.
 */
function WeekStrip({ rows, selected, onSelect }: { rows: UpcomingRow[]; selected: string | null; onSelect: (day: string | null) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const E = useAllTerms().event;
  const todayKey = localDate(new Date().toISOString());
  const days = useMemo(() => weekDays(startOfWeek(new Date())), [todayKey]);
  const byDay = useMemo(() => {
    const map = new Map<string, UpcomingRow[]>();
    for (const o of rows) {
      if (o.cancelled_at) continue;
      const k = localDate(o.start_at);
      map.set(k, [...(map.get(k) ?? []), o]);
    }
    return map;
  }, [rows]);
  return (
    <View testID="week-strip" accessibilityRole="toolbar" style={styles.strip}>
      {days.map((d) => {
        const iso = d.toISOString();
        const p = dayParts(iso, fmtLocale);
        const today = p.key === todayKey;
        const past = p.key < todayKey;
        const active = selected === p.key;
        const items = byDay.get(p.key) ?? [];
        const colors = [...new Set(items.map((o) => (HEX.test(o.color ?? '') ? (o.color as string) : t.primary)))].slice(0, 4);
        const fg = today ? t.onPrimary : past ? t.faint : t.text;
        let label = tr('calendar.home.dayA11y', { weekday: p.weekdayShort, day: p.day, month: p.month });
        if (today) label = tr('calendar.home.dayA11yToday', { label });
        if (items.length) label = `${label}, ${tr('calendar.home.dayCount', { count: items.length, one: E.one, other: E.other })}`;
        return (
          <Pressable
            key={p.key}
            testID={`week-day-${p.key}`}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: active, disabled: past }}
            disabled={past}
            onPress={() => onSelect(active ? null : p.key)}
            style={(s) => [
              styles.stripDay,
              { backgroundColor: today ? t.primary : active ? t.surface2 : 'transparent', borderColor: active ? accentText(t) : 'transparent' },
              ...pressed(t)(s as never),
            ]}
          >
            <Text style={{ fontSize: FS.sm - 1, fontWeight: '500', color: fg }}>{p.weekdayShort}</Text>
            <Text style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 26, color: fg, fontVariant: ['tabular-nums'] }}>{p.day}</Text>
            <View style={styles.dots}>
              {colors.map((c) => (
                <View key={c} style={[styles.dot, { backgroundColor: today ? t.onPrimary : c }]} />
              ))}
            </View>
          </Pressable>
        );
      })}
    </View>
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
  const lead = data.find((n) => n.important || n.pinned);
  const newest = [...data].filter((n) => n !== lead).sort((a, b) => ((a.published_at ?? '') < (b.published_at ?? '') ? 1 : -1))[0];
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

function ListView({
  data,
  previews,
  isLoading,
  day,
  onClearDay,
  mine,
  onShowAll,
}: {
  data: UpcomingRow[];
  previews: PreviewRow[];
  isLoading: boolean;
  day: string | null;
  onClearDay: () => void;
  mine: boolean;
  onShowAll: () => void;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const days = useMemo(() => {
    const map = new Map<string, { items: UpcomingRow[]; previews: PreviewRow[] }>();
    const at = (iso: string) => {
      const k = localDate(iso);
      if (!map.has(k)) map.set(k, { items: [], previews: [] });
      return map.get(k)!;
    };
    for (const o of data) at(o.start_at).items.push(o);
    for (const p of previews) at(p.start_at).previews.push(p);
    return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }, [data, previews]);
  const visible = day ? days.filter(([k]) => k === day) : days;

  const filter = day ? (
    <View testID="day-filter" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 720 }}>
      <Text style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{tr('calendar.home.onlyDay', { day: fmtDateValue(day, dateLocale(locale)) })}</Text>
      <Button testID="day-filter-clear" kind="ghost" label={tr('calendar.home.showAllDays')} onPress={onClearDay} />
    </View>
  ) : null;
  if (!isLoading && visible.length === 0)
    return (
      <>
        {filter}
        {mine ? (
          <View testID="calendar-mine-empty" style={{ gap: 8, alignItems: 'flex-start', maxWidth: 720 }}>
            <EmptyState>{day ? tr('calendar.filter.emptyMineDay') : tr('calendar.filter.emptyMine')}</EmptyState>
            <Button testID="filter-show-all" kind="secondary" label={tr('calendar.filter.showAll', { events: terms.event.other })} onPress={onShowAll} />
          </View>
        ) : (
          <EmptyState>{day ? tr('calendar.home.emptyDay', { none: terms.event.none.nom }) : tr('calendar.emptyRange', { none: terms.event.none.nom })}</EmptyState>
        )}
      </>
    );
  return (
    <View style={{ maxWidth: 720, width: '100%' }}>
      {filter}
      {visible.map(([k, d]) => (
        <DaySection key={k} items={d.items} previews={d.previews} />
      ))}
    </View>
  );
}

/** Tagesüberschrift gedämpft und halbfett („Heute, Freitag, 23. Oktober“), darunter die Termine, dann Vorschauen. */
function DaySection({ items, previews }: { items: UpcomingRow[]; previews: PreviewRow[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const first = (items[0] ?? previews[0]).start_at;
  const long = fmtDayLong(first, fmtLocale);
  const diff = daysBetween(localDate(new Date().toISOString()), localDate(first));
  const head = diff === 0 ? tr('calendar.todayWithWeekday', { weekday: long }) : diff === 1 ? tr('calendar.home.tomorrowWithDay', { day: long }) : long;
  return (
    <View testID={`day-${localDate(first)}`}>
      <Text accessibilityRole="header" style={{ marginTop: 12, marginBottom: 2, fontSize: FS.md - 1, fontWeight: '700', color: t.muted }}>
        {head}
      </Text>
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
  const meta = [o.location ?? '', cancelled ? '' : attendanceLabel(tr, o)].filter(Boolean).join(', ');
  const square = HEX.test(o.color ?? '') ? (o.color as string) : t.primary;
  return (
    <Pressable
      testID={`occ-${o.id}`}
      accessibilityRole="button"
      onPress={() => router.push(`/termin/${o.id}`)}
      style={(s) => [styles.row, { borderBottomColor: t.divider }, ...pressed(t)(s as never)]}
    >
      <View style={styles.time}>
        <Text numberOfLines={1} style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: cancelled ? t.muted : t.text, fontVariant: ['tabular-nums'] }}>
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

// ------------------------------------------------------------------------------------------------- Woche (Desktop)

function WeekView({ previews, mine }: { previews: boolean; mine: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const canCreate = useCanCreateEvent();
  const [offset, setOffset] = useState(0);
  const start = useMemo(() => startOfWeek(new Date(), offset), [offset]);
  const end = useMemo(() => startOfWeek(new Date(), offset + 1), [offset]);
  const week = useUpcoming(start.toISOString(), end.toISOString());
  const data = mine ? week.data.filter(isMyOccurrence) : week.data;
  const preview = usePreviews(start.toISOString(), end.toISOString());
  const others = previews ? preview.data : [];
  const days = weekDays(start);
  const todayKey = localDate(new Date().toISOString());
  return (
    <View testID="week-view" style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="secondary" label={tr('calendar.previousWeek')} onPress={() => setOffset(offset - 1)} />
        <Button kind="secondary" label={tr('calendar.today')} onPress={() => setOffset(0)} />
        <Button kind="secondary" label={tr('calendar.nextWeek')} onPress={() => setOffset(offset + 1)} />
      </View>
      <View style={styles.week}>
        {days.map((d) => {
          const p = dayParts(d.toISOString(), fmtLocale);
          const key = p.key;
          const today = key === todayKey;
          const past = key < todayKey;
          const items = data.filter((o) => localDate(o.start_at) === key);
          const extra = others.filter((o) => localDate(o.start_at) === key);
          return (
            <View key={key} style={[styles.day, { backgroundColor: t.surface, borderColor: today ? accentText(t) : t.divider }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={[styles.weekHead, today && { backgroundColor: t.primary }]}>
                  <Text style={{ fontSize: FS.xs, fontWeight: '500', color: today ? t.onPrimary : past ? t.faint : t.muted }}>{p.weekdayShort}</Text>
                  <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 24, color: today ? t.onPrimary : past ? t.faint : t.text }}>{p.day}</Text>
                </View>
                <View style={{ flex: 1 }} />
                {canCreate ? (
                  <IconButton testID={`week-new-${key}`} icon={Plus} size={18} label={tr('calendar.createOnDate', { date: fmtDateValue(key, fmtLocale) })} onPress={() => router.push(`/termin/neu?date=${key}` as never)} />
                ) : null}
              </View>
              {items.map((o) => (
                <Pressable
                  key={o.id}
                  accessibilityRole="button"
                  onPress={() => router.push(`/termin/${o.id}`)}
                  style={(s) => [
                    styles.weekItem,
                    { backgroundColor: t.surface2, borderLeftColor: o.my_status ? statusDot(t, o.my_status) : HEX.test(o.color ?? '') ? (o.color as string) : t.primary },
                    ...pressed(t)(s as never),
                  ]}
                >
                  <Text style={{ fontFamily: FAMILY.display, fontSize: FS.md, color: o.cancelled_at ? t.muted : t.text }}>{fmtTime(o.start_at, fmtLocale)}</Text>
                  <Text
                    numberOfLines={3}
                    style={{ color: o.cancelled_at ? t.muted : t.text, fontSize: FS.xs, fontWeight: '700', textDecorationLine: o.cancelled_at ? 'line-through' : 'none' }}
                  >
                    {o.title}
                  </Text>
                </Pressable>
              ))}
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
      </View>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Monat

/**
 * Monatsraster (Mo–So) mit Punkten in den Farben der Termine, am Desktop mit den ersten Titeln. Tippen wählt den Tag
 * (zu Beginn heute), darunter stehen seine Termine wie in der Liste. Blättern nur, so weit Termine auf dem Gerät liegen (Sync-Fenster
 * −30 Tage … +12 Monate, SPEC-v2 § 2.3). „Meine Termine“ und die Vorschau anderer Gruppen gelten wie in der Woche.
 */
function MonthView({ previews, mine, wide }: { previews: boolean; mine: boolean; wide: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const terms = useAllTerms();
  const E = terms.event;
  const todayKey = localDate(new Date().toISOString());
  const thisMonth = todayKey.slice(0, 7);
  const first = localDate(new Date(Date.now() - 30 * DAY).toISOString()).slice(0, 7);
  const last = localDate(new Date(Date.now() + 365 * DAY).toISOString()).slice(0, 7);
  const [ym, setYm] = useState(thisMonth);
  const [selected, setSelected] = useState<string | null>(todayKey);
  const days = useMemo(() => monthGrid(ym), [ym]);
  // Grenzen in Gerätezeit wie die Wochenansicht; ein Tag Rand, damit nichts an der Zeitzone hängen bleibt
  const from = useMemo(() => new Date(new Date(`${days[0]}T00:00:00`).getTime() - DAY).toISOString(), [days]);
  const to = useMemo(() => new Date(new Date(`${days[days.length - 1]}T00:00:00`).getTime() + 2 * DAY).toISOString(), [days]);
  const range = useUpcoming(from, to);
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

const styles = StyleSheet.create({
  fab: { position: 'absolute', right: 16, bottom: 16, minHeight: 52, paddingLeft: 16, paddingRight: 20, elevation: 6 },
  next: { padding: 16, paddingTop: 14, borderRadius: RADIUS, gap: 6, maxWidth: 720 },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, paddingHorizontal: 10, borderRadius: RADIUS },
  strip: { flexDirection: 'row', gap: 4, maxWidth: 720 },
  stripDay: { flex: 1, minWidth: 0, height: 64, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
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
  day: { flex: 1, minHeight: 320, borderWidth: 1, borderRadius: RADIUS, padding: 8, gap: 6 },
  weekHead: { alignItems: 'center', minWidth: 40, paddingVertical: 2, paddingHorizontal: 6, borderRadius: RADIUS },
  weekItem: { borderRadius: RADIUS, borderLeftWidth: 4, padding: 6, gap: 2 },
  weekPreview: { borderLeftWidth: 1, borderWidth: 1, borderStyle: 'dashed' },
  monthRow: { flexDirection: 'row', gap: 4 },
  monthDay: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: RADIUS, padding: 4, gap: 4, alignItems: 'center' },
  monthNum: { minWidth: 26, height: 26, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
});
