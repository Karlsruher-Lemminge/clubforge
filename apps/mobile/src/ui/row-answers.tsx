/**
 * Antworten direkt an der Terminzeile (iOS, Android): wischen (`swipe-row.tsx`), lange drücken und dieselben Aktionen für
 * VoiceOver und TalkBack. Die Antwort nimmt den Weg der Knöpfe auf „Heute“ (`holdAnswer`): Sie steht sofort da und wird nach
 * Ablauf von „Rückgängig“ oder beim Verlassen der Seite zu `commitment.set`. Gleich gesendet ließe sie sich nicht
 * zurücknehmen: Der Server kennt kein Zurück zu „keine Antwort“, und Gäste oder der Platz auf der Warteliste wären weg.
 *
 * Hinweis und Blatt hängen am Rahmen (`RowAnswersHost` in `shell.tsx`), damit sie Drehen und Neuladen der Liste überstehen.
 */
import { commitAnswers, type CommitmentStatus, dateLocale, eventChatId, fmtDay, fmtTerms, fmtTime, holdAnswer, LONG_PRESS_MS, type RowAnswer, rowAnswers, statusLabel, SWIPE_UNDO_MS, swipeAnswer, withHeld } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, usePathname } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, type AccessibilityActionEvent, Platform, Pressable, type PressableProps, StyleSheet, View } from 'react-native';

import { takeBack, useHeldAnswers, useTakenBack } from '../answers';
import { useAllTerms } from '../club-config';
import { type UpcomingRow, useNowIso, useOccurrence } from '../data';
import { useErrorText, useI18n } from '../i18n';
import { useMe, useSession } from '../session';
import { leaveFromSheet } from './back';
import { FS } from './fonts';
import { CalendarDays, Check, Clock, ExternalLink, MessageCircle, X } from './icons';
import { CONTROL_TEXT_MAX, Group, ListRow, Text } from './kit';
import { useShareActions } from './occurrence/share-actions';
import { Sheet } from './sheet';
import type { SwipeSides } from './swipe-row';
import { CARD_RADIUS, focusRing, useTheme } from './theme';
import { holdToastSpace, useToastSpace } from './toast-space';

const NATIVE = Platform.OS !== 'web';
/** Nach der Übernahme meldet sich die Abfrage der Termine später als die der gehaltenen: so lange gilt die Antwort weiter. */
const LINGER_MS = 1500;
const SPACE = 'row-answer';

export type RowPress = Pick<PressableProps, 'onLongPress' | 'delayLongPress' | 'accessibilityActions' | 'onAccessibilityAction'>;

interface RowAnswersValue {
  held: ReadonlyMap<string, CommitmentStatus>;
  /** `o` ohne die gehaltene Antwort */
  answer: (o: UpcomingRow, a: RowAnswer) => void;
  undo: (id: string) => void;
  open: (o: UpcomingRow) => void;
}

const nothing = () => undefined;
const RowAnswers = createContext<RowAnswersValue>({ held: new Map(), answer: nothing, undo: nothing, open: nothing });

/** Gehaltene Antwort eines Termins, solange sie noch nicht als Zusage in den Daten steht. */
export const useHeldAnswer = (id: string): CommitmentStatus | undefined => useContext(RowAnswers).held.get(id);

/** Alles für eine Terminzeile: der Termin mit gehaltener Antwort, Wischen und die Eigenschaften der Druckfläche. */
export function useRowGestures(o: UpcomingRow, now: string): { shown: UpcomingRow; swipe: SwipeSides; press: RowPress } {
  const { t: tr, locale } = useI18n();
  const { held: all, answer, undo, open } = useContext(RowAnswers);
  const held = all.get(o.id);
  const shown = useMemo(() => withHeld(o, held), [o, held]);
  if (!NATIVE) return { shown, swipe: {}, press: {} };
  const right = swipeAnswer(shown, now, 1);
  const left = swipeAnswer(shown, now, -1);
  const sides = [right, left].filter((a): a is RowAnswer => !!a);
  return {
    shown,
    swipe: { right, left, onAnswer: (a) => answer(o, a) },
    press: {
      onLongPress: () => open(o),
      delayLongPress: LONG_PRESS_MS,
      accessibilityActions: [
        ...sides.map((a) => ({ name: a.status, label: statusLabel(a.word, locale) })),
        ...(held ? [{ name: 'undo', label: tr('calendar.gesture.undoA11y', { title: o.title }) }] : []),
        { name: 'longpress', label: tr('calendar.gesture.more') },
      ],
      onAccessibilityAction: (e: AccessibilityActionEvent) => {
        const name = e.nativeEvent.actionName;
        const a = sides.find((s) => s.status === name);
        if (a) answer(o, a);
        else if (name === 'undo') undo(o.id);
        else if (name === 'longpress') open(o);
      },
    },
  };
}

interface Said {
  /** zählt mit, damit dieselbe Zeile die Zeit neu beginnt */
  n: number;
  id: string;
  title: string;
  word: RowAnswer['word'];
}

export function RowAnswersHost({ children }: { children: ReactNode }) {
  const db = usePowerSync();
  const me = useMe();
  const { confirmed } = useSession();
  const { t: tr, locale } = useI18n();
  const path = usePathname();
  const live = useHeldAnswers();
  const [kept, setKept] = useState<ReadonlyMap<string, CommitmentStatus>>(live);
  const [said, setSaid] = useState<Said | null>(null);
  const [menu, setMenu] = useState<UpcomingRow | null>(null);
  const count = useRef(0);

  useEffect(() => {
    setKept((prev) => ([...live].every(([id, s]) => prev.get(id) === s) ? prev : new Map([...prev, ...live])));
    const timer = setTimeout(() => setKept((prev) => ([...prev.keys()].every((id) => live.has(id)) ? prev : new Map([...prev].filter(([id]) => live.has(id))))), LINGER_MS);
    return () => clearTimeout(timer);
  }, [live]);
  useTakenBack((id) => {
    setKept((prev) => (prev.has(id) ? new Map([...prev].filter(([x]) => x !== id)) : prev));
    setSaid((prev) => (prev?.id === id ? null : prev));
  });
  const held = useMemo(() => new Map([...kept, ...live]), [kept, live]);

  // Schon übernommen (App verborgen, Seite gewechselt): „Rückgängig“ wäre ein leeres Versprechen
  const seen = useRef(0);
  useEffect(() => {
    if (!said) return;
    if (live.has(said.id)) seen.current = said.n;
    else if (seen.current === said.n) setSaid(null);
  }, [live, said]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SWIPE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [said]);

  // Wie beim Verlassen von „Heute“: Die nächste Seite soll die Antwort schon kennen
  const dirty = useRef(false);
  useEffect(
    () => () => {
      if (!dirty.current || !confirmed) return;
      dirty.current = false;
      void commitAnswers(db, me).catch(() => undefined);
    },
    [path, db, me, confirmed],
  );

  const undo = useCallback((id: string) => void takeBack(db, id), [db]);
  const answer = useCallback(
    (o: UpcomingRow, a: RowAnswer) => {
      // Zurück auf den Stand davor braucht keinen Command
      if (a.status === o.my_status || (a.status === 'going' && o.my_status === 'waitlist')) return undo(o.id);
      dirty.current = true;
      const n = ++count.current;
      void holdAnswer(db, o.id, a.status).then(() => {
        if (n !== count.current) return;
        setSaid({ n, id: o.id, title: o.title, word: a.word });
        // Android liest die Live-Region selbst
        if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(tr('calendar.gesture.said', { title: o.title, answer: statusLabel(a.word, locale) }));
      });
    },
    [db, undo, tr, locale],
  );
  const value = useMemo<RowAnswersValue>(() => ({ held, answer, undo, open: setMenu }), [held, answer, undo]);
  return (
    <RowAnswers.Provider value={value}>
      {children}
      {/* Auf „Heute“ bietet die Zeile selbst „Rückgängig“ an */}
      {said && path !== '/' ? <UndoNotice key={said.n} said={said} onUndo={() => undo(said.id)} /> : null}
      {menu ? <RowSheet row={menu} onClose={() => setMenu(null)} /> : null}
    </RowAnswers.Provider>
  );
}

function UndoNotice({ said, onUndo }: { said: Said; onUndo: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const space = useToastSpace(SPACE);
  const [height, setHeight] = useState(0);
  // Hinweise des Servers (`ResultToasts`) rücken darüber
  useEffect(() => (height ? holdToastSpace(SPACE, space + height + 8) : undefined), [space, height]);
  return (
    <View pointerEvents="box-none" style={[styles.notice, { bottom: 16 + space }]}>
      <View
        testID="answer-undo-notice"
        accessibilityLiveRegion="polite"
        onLayout={(e) => setHeight(Math.round(e.nativeEvent.layout.height))}
        style={[styles.box, { backgroundColor: t.text }]}
      >
        <Text testID="answer-undo-text" numberOfLines={3} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ flex: 1, paddingVertical: 12, fontSize: FS.md, color: t.bg }}>
          {tr('calendar.gesture.said', { title: said.title, answer: statusLabel(said.word, locale) })}
        </Text>
        <Pressable
          testID="answer-undo"
          accessibilityRole="button"
          accessibilityLabel={tr('calendar.gesture.undoA11y', { title: said.title })}
          onPress={onUndo}
          style={({ pressed, ...s }) => [styles.undo, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
        >
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md, fontWeight: '700', color: t.bg, textDecorationLine: 'underline' }}>
            {tr('home.answers.undo')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const ANSWER_ICONS = { going: Check, maybe: Clock, declined: X, waitlist: Clock } as const;

/** Blatt zum langen Drücken: Antworten, Chat, Teilen und eigener Kalender, jeweils nur wenn möglich. */
function RowSheet({ row, onClose }: { row: UpcomingRow; onClose: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const E = useAllTerms().event;
  const { answer } = useContext(RowAnswers);
  const held = useHeldAnswer(row.id);
  const now = useNowIso();
  // Aus dem Archiv nachgeladene Termine liegen nicht auf dem Gerät: nur der Link
  const { occurrence: full } = useOccurrence(row.id);
  const { shareLink, toCalendar } = useShareActions();
  const showError = useErrorText();
  const [failed, setFailed] = useState<string | null>(null);
  const o = full ?? row;
  const dl = dateLocale(locale);
  const answers = full ? rowAnswers(withHeld(full, held), now) : [];
  return (
    <Sheet testID="row-sheet" title={row.title} onClose={onClose} background={t.bg}>
      <Text style={{ marginTop: -8, fontSize: FS.sm, color: t.muted }}>{`${fmtDay(o.start_at, dl)}, ${fmtTime(o.start_at, dl)}`}</Text>
      {answers.length ? (
        <Group>
          {answers.map((a) => (
            <ListRow
              key={a.status}
              testID={`row-answer-${a.status}`}
              icon={ANSWER_ICONS[a.word]}
              title={statusLabel(a.word, locale)}
              chevron={false}
              onPress={() => {
                onClose();
                answer(o, a);
              }}
            />
          ))}
        </Group>
      ) : null}
      <Group>
        {full ? (
          <ListRow
            testID="row-chat"
            icon={MessageCircle}
            title={fmtTerms(tr('calendar.eventChat'), E)}
            onPress={() => {
              onClose();
              leaveFromSheet(() => router.push(`/chats/${eventChatId(row.id)}?occ=${row.id}` as never));
            }}
          />
        ) : null}
        <ListRow testID="row-share" icon={ExternalLink} title={tr('calendar.gesture.share')} chevron={false} onPress={() => void shareLink(o).then(onClose)} />
        {full ? (
          <ListRow
            testID="row-calendar"
            icon={CalendarDays}
            title={tr('calendar.gesture.toCalendar')}
            chevron={false}
            onPress={() => {
              setFailed(null);
              toCalendar(full).then((added) => added && onClose(), (e: unknown) => setFailed(showError(e)));
            }}
          />
        ) : null}
      </Group>
      {failed ? (
        <Text testID="row-sheet-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
          {failed}
        </Text>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  notice: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  box: { flexDirection: 'row', alignItems: 'center', width: '100%', maxWidth: 520, minHeight: 52, borderRadius: CARD_RADIUS, paddingLeft: 16, paddingRight: 4 },
  undo: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: CARD_RADIUS },
});
