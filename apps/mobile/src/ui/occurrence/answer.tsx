/**
 * „Deine Antwort“ am Termin: fest am unteren Rand, bei großer Schrift und im Querformat im Inhalt (`answerSticks`). Was
 * sich wählen lässt, sagt `answerState` in core; die Antwort geht wie immer als Command über `setCommitment`, auch offline.
 */
import { addDays, answerDeadline, answerState, answerSticks, type CommitmentStatus, dateLocale, fmtDay, fmtTime, localDate, setCommitment, statusLabel, withHeld } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useRef } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { takeBack } from '../../answers';
import { type OccurrenceRow, useNotYetOpen, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { useMe } from '../../session';
import { FS } from '../fonts';
import { AddGuest } from '../guests';
import { AnswerBar, Tag, Text, useTextScale } from '../kit';
import { useHeldAnswer } from '../row-answers';
import { useDetailWidth } from '../split';
import { useSectionSurface, useTheme } from '../theme';
import { useReserveToastSpace } from '../toast-space';

/** Steht die Antwort fest am Rand? Abgesagt oder vorbei gibt es nichts mehr zu antworten, dann scrollt sie mit. */
export function useStickyAnswer(o: OccurrenceRow): boolean {
  const { width, height } = useWindowDimensions();
  const scale = useTextScale();
  const now = useNowIso(60_000);
  // Die Bildschirmtastatur verkleinert unter Android das Fenster: Die Leiste soll dabei nicht den Platz wechseln
  const seen = useRef({ width, height });
  seen.current = seen.current.width === width ? { width, height: Math.max(height, seen.current.height) } : { width, height };
  return !o.cancelled_at && o.end_at > now && answerSticks(seen.current.height, scale);
}

export function OccurrenceAnswer({ o: row, sticky }: { o: OccurrenceRow; sticky: boolean }) {
  // Neben der Liste (iPad) gerade in der Zeile beantwortet: hier dieselbe Antwort zeigen
  const held = useHeldAnswer(row.id);
  const o = withHeld(row, held);
  const t = useTheme();
  const surface = useSectionSurface();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const db = usePowerSync();
  const me = useMe();
  const now = useNowIso(30_000);
  const wide = useDetailWidth() >= 760;
  const reserve = useReserveToastSpace(sticky);
  // Der Beginn soll auf die Sekunde gelten, `now` läuft nur alle 30 s weiter
  const early = useNotYetOpen(o.rsvp_opens_at);
  const opens = o.rsvp_opens_at;
  const state = answerState(o, !early && opens && opens > now ? opens : now);
  const deadline = answerDeadline(o);
  const day = localDate(deadline) === localDate(now) ? tr('calendar.detail.today') : localDate(deadline) === addDays(localDate(now), 1) ? tr('calendar.detail.tomorrow') : fmtDay(deadline, dl);
  const when = { day, time: fmtTime(deadline, dl) };
  const note =
    state.reason === 'cancelled'
      ? tr('calendar.cancelled')
      : state.reason === 'closed'
        ? tr('errors.rsvp_closed')
        : state.reason === 'early' && opens
          ? tr('calendar.signupFrom', { day: fmtDay(opens, dl), time: fmtTime(opens, dl) })
          : state.reason === 'full'
            ? tr('home.answers.full')
            : o.my_status
              ? tr('calendar.detail.changeUntil', when)
              : tr('calendar.signupUntil', when);
  const strong = { fontSize: FS.md, fontWeight: '700', color: t.text } as const;
  const head = (
    <View style={[styles.head, wide && sticky && { flex: 1 }]}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 2 }}>
      <View style={styles.title}>
        <Text accessibilityRole="header" style={strong}>
          {o.my_status && !o.pending ? tr('calendar.detail.answerIs') : tr('calendar.yourAnswer')}
        </Text>
        {o.pending > 0 ? (
          <Tag testID="pending" tone="muted" label={tr('calendar.sending')} />
        ) : o.my_status ? (
          <Text testID="my-status" style={strong}>
            {o.my_status === 'waitlist' ? tr('calendar.waitlistPlace', { pos: o.my_waitlist_pos ?? '' }) : statusLabel(o.my_status, locale)}
          </Text>
        ) : null}
      </View>
      <Text testID="answer-note" style={{ fontSize: FS.sm, color: t.muted }}>
        {note}
      </Text>
      </View>
      <AddGuest o={o} />
    </View>
  );
  const bar = (
    <AnswerBar
      size="large"
      options={state.options}
      value={o.my_status}
      full={state.waitlist}
      isDisabled={(s) => !state.enabled.has(s as CommitmentStatus)}
      onSelect={(s) => void (held ? takeBack(db, o.id) : Promise.resolve()).then(() => setCommitment(db, me, o.id, s as CommitmentStatus))}
    />
  );
  if (!sticky)
    return (
      <View testID="occ-answer" style={[surface, { gap: 10 }]}>
        {head}
        {bar}
      </View>
    );
  return (
    <View testID="occ-answer" onLayout={reserve} style={{ backgroundColor: t.surface, borderTopWidth: 1, borderTopColor: t.border }}>
      <View style={[styles.sticky, wide && { flexDirection: 'row', alignItems: 'center', gap: 24 }]}>
        {head}
        {wide ? <View style={{ flex: 1, maxWidth: 480 }}>{bar}</View> : bar}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 5 },
  sticky: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12, gap: 8 },
});
