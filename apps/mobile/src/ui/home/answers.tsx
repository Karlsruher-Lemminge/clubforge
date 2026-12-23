/**
 * „Antworten“ auf „Heute“: Termine, bei denen die eigene Antwort fehlt (Regel in core `open-answers.ts`), mit den Knöpfen
 * in der Zeile. Nach dem Tippen bleibt die Zeile kurz mit „Rückgängig“ stehen.
 */
import { answerDeadline, type CommitmentStatus, dateLocale, fmtDay, fmtTime, HOME_ANSWERS, holdAnswer, isFull, undoAnswer } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { useHeldAnswers } from '../../answers';
import { eventGroups, type UpcomingRow } from '../../data';
import { useI18n } from '../../i18n';
import { attendanceLabel, DAY, pressed } from '../calendar/parts';
import { FS } from '../fonts';
import { Check, X } from '../icons';
import { Button, Group, GroupChips, Section, Text } from '../kit';
import { useWidthClass } from '../layout';
import { useTheme } from '../theme';

export function HomeAnswers({ rows, nowIso }: { rows: UpcomingRow[]; nowIso: string }) {
  const { t: tr } = useI18n();
  const held = useHeldAnswers();
  // Übernommene Antworten gleich ausblenden: Die Abfrage der Termine meldet sich etwas später als die der gehaltenen
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (held.size) setAnswered((prev) => ([...held.keys()].every((id) => prev.has(id)) ? prev : new Set([...prev, ...held.keys()])));
  }, [held]);
  const release = (id: string) => setAnswered((prev) => new Set([...prev].filter((x) => x !== id)));
  // Ist der Termin aus den offenen verschwunden, ist die Abfrage nachgekommen. Lehnt der Server die Zusage später ab,
  // steht er wieder da
  useEffect(() => {
    const ids = new Set(rows.map((o) => o.id));
    setAnswered((prev) => ([...prev].every((id) => ids.has(id) || held.has(id)) ? prev : new Set([...prev].filter((id) => ids.has(id) || held.has(id)))));
  }, [rows, held]);
  const open = rows.filter((o) => held.has(o.id) || !answered.has(o.id));
  if (!open.length) return null;
  return (
    <Section
      testID="home-answers"
      title={tr('home.answers.title')}
      action={open.length > HOME_ANSWERS ? <Button testID="answers-all" kind="ghost" label={tr('home.answers.all')} onPress={() => router.push('/kalender?filter=offen' as never)} /> : undefined}
    >
      <Group>
        {open.slice(0, HOME_ANSWERS).map((o) => (
          <AnswerItem key={o.id} o={o} held={held.get(o.id)} nowIso={nowIso} onUndo={() => release(o.id)} />
        ))}
      </Group>
    </Section>
  );
}

function AnswerItem({ o, held, nowIso, onUndo }: { o: UpcomingRow; held: CommitmentStatus | undefined; nowIso: string; onUndo: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const loc = dateLocale(locale);
  const wide = useWidthClass() !== 'phone';
  const when = `${fmtDay(o.start_at, loc)}, ${fmtTime(o.start_at, loc)}`;
  const a11y = { title: o.title, when };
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
    onUndo();
    void undoAnswer(db, o.id);
  };
  if (held) {
    const Icon = held === 'going' ? Check : X;
    return (
      <View ref={box} tabIndex={-1} testID={`answer-${o.id}`} accessibilityLiveRegion="polite" style={[styles.row, styles.done]}>
        <Icon size={18} color={t.muted} strokeWidth={2.4} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text testID={`answer-${o.id}-said`} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
            {held !== 'going' ? tr('home.answers.saidDeclined') : isFull(o) ? tr('home.answers.saidWaitlist') : tr('home.answers.saidGoing')}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
            {`${o.title}, ${when}`}
          </Text>
        </View>
        <Button testID={`answer-${o.id}-undo`} kind="ghost" label={tr('home.answers.undo')} a11yLabel={tr('home.answers.undoA11y', a11y)} onPress={undo} />
      </View>
    );
  }
  const full = isFull(o);
  const deadline = answerDeadline(o);
  const soon = !!o.rsvp_deadline_min && Date.parse(deadline) - Date.parse(nowIso) < 3 * DAY;
  const note = full ? tr('home.answers.full') : soon ? tr('home.answers.until', { day: fmtDay(deadline, loc), time: fmtTime(deadline, loc) }) : '';
  const groups = eventGroups(o);
  const grow = wide ? undefined : { flex: 1 };
  return (
    <View ref={box} tabIndex={-1} testID={`answer-${o.id}`} style={[styles.row, wide ? styles.wide : styles.narrow]}>
      <Pressable testID={`answer-${o.id}-open`} accessibilityRole="button" onPress={() => router.push(`/termin/${o.id}`)} style={(s) => [styles.text, wide && { flex: 1 }, ...pressed(t)(s as never)]}>
        <Text style={{ fontSize: FS.lg, fontWeight: '700', lineHeight: 22, color: t.text }}>{o.title}</Text>
        <Text style={{ fontSize: FS.md - 1, color: t.text }}>{`${when}, ${attendanceLabel(tr, o)}`}</Text>
        <GroupChips testID={`answer-groups-${o.id}`} groups={groups} />
        {note ? <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.signal }}>{note}</Text> : null}
      </Pressable>
      <View style={styles.buttons}>
        {full ? (
          // Voll: Der Server setzt aus „Dabei“ die Warteliste, wie auf der Terminseite
          <Button testID={`answer-${o.id}-waitlist`} kind="secondary" label={tr('home.answers.waitlist')} a11yLabel={tr('home.answers.waitlistA11y', a11y)} onPress={() => answer('going')} style={grow} />
        ) : (
          <Button testID={`answer-${o.id}-going`} kind="secondary" icon={Check} label={tr('home.answers.going')} a11yLabel={tr('home.answers.goingA11y', a11y)} onPress={() => answer('going')} style={grow} />
        )}
        <Button testID={`answer-${o.id}-declined`} kind="secondary" label={tr('home.answers.declined')} a11yLabel={tr('home.answers.declinedA11y', a11y)} onPress={() => answer('declined')} style={grow} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 12, paddingHorizontal: 14, gap: 10, outlineStyle: 'none' as never },
  wide: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  narrow: { alignItems: 'stretch' },
  done: { flexDirection: 'row', alignItems: 'center', minHeight: 64 },
  text: { minHeight: 44, justifyContent: 'center', gap: 3, minWidth: 0 },
  buttons: { flexDirection: 'row', gap: 8 },
});
