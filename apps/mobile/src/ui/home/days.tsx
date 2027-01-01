/**
 * „Heute“ nach Tagen: zugesagte Termine und solche, bei denen die Antwort fehlt, in einer Reihenfolge (Auswahl in core,
 * `day-list.ts`). Alle Zeilen haben dieselbe Form: Uhrzeit, Titel, Gruppe und Belegung, rechts die Antwort oder die beiden
 * Knöpfe dafür. Nach dem Tippen bleibt die Zeile an ihrem Platz und bietet „Rückgängig“ an.
 */
import {
  answerDeadline,
  type CommitmentStatus,
  dateLocale,
  type DayItem,
  type DayList,
  type DaySection,
  type DaySectionKind,
  fmtDay,
  fmtDayLong,
  fmtTime,
  fmtWhen,
  holdAnswer,
  HOME_ANSWERS,
  isFull,
  localDate,
  meetingAndPlace,
  meetingIsOn,
  seats,
  softHyphens,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { takeBack, useTakenBack } from '../../answers';
import { SeatsLine } from '../seats';
import { eventGroups, type UpcomingRow } from '../../data';
import { useGroupTone } from '../../group-tones';
import { useI18n } from '../../i18n';
import { DAY, pressed } from '../calendar/parts';
import { dayParts } from '../dates';
import { FAMILY, FS } from '../fonts';
import { ChevronDown, ChevronUp } from '../icons';
import { openLink } from '../club-links';
import { AnswerBar, AnswerMark, Button, CHROME_TEXT_MAX, CONTROL_TEXT_MAX, Group, Section, Tag, Text, useTextScale } from '../kit';
import { useRowGestures } from '../row-answers';
import { SwipeRow } from '../swipe-row';
import { useTheme } from '../theme';

type Item = DayItem<UpcomingRow>;
type Held = ReadonlyMap<string, CommitmentStatus>;

/**
 * Übernommene Antworten schon zeigen, bevor die Abfrage der Termine nachkommt: Sie meldet sich etwas später als die der
 * gehaltenen, und bis dahin stünde die Zeile noch einmal offen da. Lehnt der Server die Zusage später ab, ist sie
 * wieder offen.
 */
export function useAnswered(rows: UpcomingRow[], held: Held): UpcomingRow[] {
  const [said, setSaid] = useState<Held>(new Map());
  useEffect(() => {
    if (held.size) setSaid((prev) => ([...held].every(([id, s]) => prev.get(id) === s) ? prev : new Map([...prev, ...held])));
  }, [held]);
  useEffect(() => {
    const open = new Set(rows.filter((o) => !o.my_status).map((o) => o.id));
    const keep = (id: string) => open.has(id) || held.has(id);
    setSaid((prev) => ([...prev.keys()].every(keep) ? prev : new Map([...prev].filter(([id]) => keep(id)))));
  }, [rows, held]);
  const release = (id: string) => setSaid((prev) => new Map([...prev].filter(([x]) => x !== id)));
  useTakenBack(release);
  const shown = useMemo(() => rows.map((o) => (!o.my_status && !held.has(o.id) && said.has(o.id) ? { ...o, my_status: said.get(o.id) as string } : o)), [rows, held, said]);
  return shown;
}

export function HomeDays({ list, held, nowIso }: { list: DayList<UpcomingRow>; held: Held; nowIso: string }) {
  const { t: tr, locale } = useI18n();
  const title = (kind: DaySectionKind, day: string) => {
    const noon = `${day}T12:00:00.000Z`;
    if (kind === 'today') return tr('home.days.today');
    if (kind === 'tomorrow') return tr('home.days.tomorrow', { weekday: dayParts(noon, dateLocale(locale)).weekday });
    return fmtDayLong(noon, dateLocale(locale), 'other', new Date(nowIso));
  };
  if (!list.sections.length) return null;
  const all = list.open > HOME_ANSWERS ? <Button testID="answers-all" kind="ghost" label={tr('home.answers.all')} onPress={() => router.push('/calendar?filter=offen' as never)} /> : undefined;
  return (
    <View testID="home-days" style={{ gap: 20 }}>
      {list.sections.map((s, i) => (
        <Day key={s.day} section={s} title={title(s.kind, s.day)} action={i === 0 ? all : undefined} held={held} nowIso={nowIso} />
      ))}
      {list.more ? (
        <View style={{ flexDirection: 'row' }}>
          <Button testID="home-days-more" kind="secondary" label={tr('home.days.more', { count: list.more })} onPress={() => router.navigate('/calendar')} />
        </View>
      ) : null}
    </View>
  );
}

/** Ein Tag; was über die ersten Termine hinausgeht, klappt an Ort und Stelle auf, mit Uhrzeit und Titel als Vorgeschmack. */
function Day({ section: s, title, action, held, nowIso }: { section: DaySection<UpcomingRow>; title: string; action: ReactNode; held: Held; nowIso: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const rest = s.items.filter((i) => i.folded);
  const rows = open ? s.items : s.items.filter((i) => !i.folded);
  return (
    <Section testID={`home-day-${s.day}`} title={title} action={action}>
      <Group>
        {rows.map((item) => (
          <DayRowItem key={item.row.id} item={item} kind={s.kind} held={held.get(item.row.id)} nowIso={nowIso} />
        ))}
        {rest.length ? (
          <Pressable
            testID={`home-rest-${s.day}`}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            aria-expanded={open}
            onPress={() => setOpen(!open)}
            style={(st) => [styles.rest, ...pressed(t)(st as never)]}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>{open ? tr('home.days.less') : tr(`home.days.rest.${s.kind}`, { count: rest.length })}</Text>
              {open ? null : (
                <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, color: t.muted }}>{rest.map((i) => `${fmtTime(i.row.start_at, dateLocale(locale))} ${i.row.title}`).join(', ')}</Text>
              )}
            </View>
            {open ? <ChevronUp size={18} color={t.muted} /> : <ChevronDown size={18} color={t.muted} />}
          </Pressable>
        ) : null}
      </Group>
    </Section>
  );
}

function DayRowItem({ item, kind, held, nowIso }: { item: Item; kind: DaySectionKind; held: CommitmentStatus | undefined; nowIso: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const loc = dateLocale(locale);
  const { row: o, mark, next } = item;
  const when = fmtWhen(o.start_at, loc);
  const a11y = { title: o.title, when };
  const full = isFull(o);
  const gestures = useRowGestures(o, nowIso);
  // Der getippte Knopf verschwindet: Fokus auf die Zeile, sonst beginnt die Tastatur wieder oben auf der Seite
  const box = useRef<View>(null);
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) return;
    touched.current = false;
    if (Platform.OS === 'web') (box.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
  }, [held]);
  const answer = (status: CommitmentStatus) => {
    touched.current = true;
    void holdAnswer(db, o.id, status);
  };
  const undo = () => {
    touched.current = true;
    void takeBack(db, o.id);
  };

  const asking = mark === 'open';
  const join = o.my_status !== 'declined' && held !== 'declined' && meetingIsOn(o, nowIso) ? meetingAndPlace(o).meeting : null;
  const deadline = answerDeadline(o);
  const soon = !!o.rsvp_deadline_min && Date.parse(deadline) - Date.parse(nowIso) < 3 * DAY;
  const note = !asking ? '' : full ? tr('home.days.fullWait') : soon ? tr('home.answers.until', { day: fmtDay(deadline, loc), time: fmtTime(deadline, loc) }) : '';
  const facts = [
    item.running ? tr('calendar.home.running') : null,
    // Begonnen an einem anderen Tag: Die Uhrzeit links allein führte in die Irre
    kind === 'today' && localDate(o.start_at) < localDate(nowIso) ? tr('home.days.since', { day: fmtDay(o.start_at, loc) }) : null,
    item.lastDay ? tr('home.days.until', { day: fmtDay(o.end_at, loc) }) : null,
  ].filter((x): x is string => !!x);
  // Mit der gehaltenen Zusage, die erst nach „Rückgängig“ zum Command wird
  const going = mark === 'cancelled' ? null : seats(held === 'going' && !full && o.my_status !== 'going' ? { ...o, going: (o.going ?? 0) + 1 } : o, locale);
  const bar = asking ? (
    <AnswerBar
      size="small"
      // Voll: Der Server setzt aus „Dabei“ die Warteliste, wie auf der Terminseite
      options={[full ? 'waitlist' : 'going', 'declined']}
      onSelect={(s) => answer(s === 'declined' ? 'declined' : 'going')}
      testIDPrefix={`answer-${o.id}`}
      label={tr('home.days.answerFor', { title: o.title })}
      a11yLabels={{ going: tr('home.answers.goingA11y', a11y), waitlist: tr('home.answers.waitlistA11y', a11y), declined: tr('home.answers.declinedA11y', a11y) }}
    />
  ) : null;
  const scale = useTextScale();
  // Neben zwei Knöpfen bliebe sonst kein Platz für den Titel
  const stack = scale >= 1.5 || useWindowDimensions().width / scale < 330;
  const side = held ? (
    <Button testID={`answer-${o.id}-undo`} kind="ghost" label={tr('home.answers.undo')} a11yLabel={tr('home.answers.undoA11y', a11y)} onPress={undo} />
  ) : asking ? (
    bar
  ) : (
    <Mark item={item} />
  );
  return (
    <View testID={`home-occ-${o.id}`}>
      <SwipeRow {...gestures.swipe} background={t.surface}>
      <View testID={next ? 'home-next' : undefined}>
        <View
          ref={box}
          tabIndex={-1}
          testID={asking || held ? `answer-${o.id}` : undefined}
          accessibilityLiveRegion={held ? 'polite' : undefined}
          style={styles.box}
        >
          <View style={[styles.row, stack && styles.rowStacked]}>
            <Pressable testID={asking ? `answer-${o.id}-open` : undefined} accessibilityRole="button" {...gestures.press} onPress={() => router.push(`/events/${o.id}`)} style={(s) => [styles.main, stack && styles.mainStacked, ...pressed(t)(s as never)]}>
              <Text
                maxFontSizeMultiplier={CHROME_TEXT_MAX}
                style={[
                  styles.time,
                  { color: mark === 'cancelled' ? t.muted : t.text, textDecorationLine: mark === 'cancelled' ? 'line-through' : 'none' },
                ]}
              >
                {fmtTime(o.start_at, loc)}
              </Text>
              {/* Der Druck gilt der Karte, auch wenn ein Sync den Text darin austauscht (`calendar/list.tsx`) */}
              <View pointerEvents="none" style={[styles.text, stack && { flex: undefined }]}>
                <Text numberOfLines={stack ? undefined : 2} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.lg - 1, lineHeight: 21, fontWeight: '700', color: t.text }}>{softHyphens(o.title)}</Text>
                {held ? (
                  <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} testID={`answer-${o.id}-said`} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
                    {held === 'declined' ? tr('home.answers.saidDeclined') : held === 'maybe' ? tr('home.answers.saidMaybe') : full ? tr('home.answers.saidWaitlist') : tr('home.answers.saidGoing')}
                  </Text>
                ) : (
                  <Facts o={o} facts={facts} tail={going && !going.bar ? going.text : null} />
                )}
                <SeatsLine a={going} />
                {note ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{note}</Text> : null}
              </View>
            </Pressable>
            {stack && side ? <View style={{ alignSelf: 'flex-start' }}>{side}</View> : side}
          </View>
          {join ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID={`home-join-${o.id}`} label={tr('calendar.video.join')} a11yLabel={tr('calendar.video.joinA11y', { title: o.title })} onPress={() => openLink(join.url)} />
            </View>
          ) : null}
        </View>
      </View>
      </SwipeRow>
    </View>
  );
}

/** Farbpunkte und Namen der Gruppen mit dem Übrigen in einer Zeile, die umbricht. */
function Facts({ o, facts, tail }: { o: UpcomingRow; facts: string[]; tail: string | null }) {
  const t = useTheme();
  const tone = useGroupTone();
  const groups = eventGroups(o);
  const names = groups.slice(0, 2).map((g) => g.name);
  if (groups.length > 2) names.push(`+${groups.length - 2}`);
  const colors = [...new Set(groups.map((g) => tone(g.id, g.color)).filter((c): c is string => /^#[0-9a-f]{6}$/i.test(c ?? '')))].slice(0, 3);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
      {colors.map((c) => (
        <View key={c} style={[styles.dot, { backgroundColor: c }]} />
      ))}
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ flexShrink: 1, fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{[...facts, ...names, tail].filter(Boolean).join(', ')}</Text>
    </View>
  );
}

/** Eigene Antwort rechts in der Zeile, in Worten; „Dabei“ grün mit Haken. */
function Mark({ item }: { item: Item }): ReactNode {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { row: o, mark } = item;
  if (mark === 'cancelled') return <Tag testID={`home-cancelled-${o.id}`} tone="signal" label={tr('calendar.cancelled')} />;
  return (
    <View style={{ alignItems: 'flex-end' }}>
      <AnswerMark testID={`home-status-${o.id}`} status={mark} waitlistPos={o.my_waitlist_pos} size={FS.md - 1} />
      {o.pending > 0 ? <Text style={{ fontSize: FS.xs, color: t.muted }}>{tr('calendar.sending')}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { paddingVertical: 10, paddingHorizontal: 14, gap: 10, outlineStyle: 'none' as never },
  rest: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  main: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12 },
  // Mit großer Schrift steht die Antwort unter dem Text
  rowStacked: { flexDirection: 'column', alignItems: 'stretch' },
  mainStacked: { flexDirection: 'column', alignItems: 'stretch', flexGrow: 0, flexShrink: 0, flexBasis: 'auto', gap: 4 },
  time: { fontFamily: FAMILY.display, fontSize: 21, lineHeight: 25, minWidth: 48, fontVariant: ['tabular-nums'] },
  text: { flex: 1, minWidth: 0, gap: 2 },
  dot: { width: 9, height: 9, borderRadius: 2 },
});
