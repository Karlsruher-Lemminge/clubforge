/**
 * Ansicht „Minimalistisch“ (SPEC-darstellung F-DAR-04): Tage sind die Hauptgliederung (große Ziffer, viel Luft), jeder Termin eine
 * Zeile in der kräftigen Farbe seiner Gruppe mit weißer Schrift: Uhrzeit, Titel, eine leise Zeile darunter und rechts die
 * eigene Antwort als Marke. Alles Weitere steht auf der Detailseite. Die Bausteine nutzen Kalender und Vorschau auf der
 * Seite „Darstellung“ gemeinsam.
 */
import { contrast, ON_STRONG, statusLabel, strongFill } from '@clubforge/core';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useDisplay } from '../display';
import { useI18n } from '../i18n';
import { FAMILY, FS } from './fonts';
import { Check } from './icons';
import type { useGroupTone } from '../group-tones';
import { CHROME_TEXT_MAX, Text } from './kit';
import { currentRow } from './split';
import { focusRing, type Theme, useTheme } from './theme';

const HEX = /^#[0-9a-f]{6}$/i;

/** Farbe eines Termins: seine eigene, sonst die der ersten Gruppe mit Farbe (JSON-Spalte `groups`), sonst keine. */
export function occurrenceColor(o: { color?: string | null; groups?: string | null }, tone: ReturnType<typeof useGroupTone>): string | null {
  if (HEX.test(o.color ?? '')) return o.color as string;
  try {
    const v: unknown = o.groups ? JSON.parse(o.groups) : [];
    const g = Array.isArray(v) ? (v as { id?: string; color?: string | null }[]).find((x) => HEX.test(x.color ?? '')) : undefined;
    return g ? tone(g.id, g.color) : null;
  } catch {
    return null;
  }
}

/**
 * Fläche einer Zeile; hebt sich eine dunkle Gruppenfarbe kaum vom Hintergrund ab, kommt ein Rahmen dazu. „Gut lesbar“:
 * weiße Schrift mit 7:1 statt 4,5:1.
 */
export function calmFill(t: Theme, color: string | null | undefined, readable = false): { fill: string; edge: string | null } {
  const fill = strongFill(color, t.primary, readable ? 7 : 4.5);
  return { fill, edge: contrast(fill, t.bg) < 1.4 ? t.border : null };
}

/**
 * Eine Zeile. `strong`: volle Gruppenfarbe, weiße Schrift. `quiet` (abgesagt, „Nicht dabei“): nur ein Rahmen in der
 * Gruppenfarbe, gedämpfte Schrift, damit Zusagen und offene Termine hervortreten. `preview` (Termin anderer Gruppen):
 * gestrichelt ohne Farbe. `mark` bekommt Schrift- und Flächenfarbe der Zeile.
 */
export function CalmLine({
  color,
  kind = 'strong',
  time,
  title,
  sub,
  mark,
  struck,
  onPress,
  testID,
  current,
}: {
  color: string | null | undefined;
  kind?: Kind;
  time: string;
  title: string;
  sub?: string;
  mark?: (ink: string, fill: string) => ReactNode;
  struck?: boolean;
  onPress?: () => void;
  testID?: string;
  /** steht rechts daneben offen: Ring um die Zeile, die Fläche trägt schon die Gruppenfarbe */
  current?: boolean;
}) {
  const t = useTheme();
  const { fill, ink, look, strong } = useLook(color, kind);
  const line = struck ? 'line-through' : 'none';
  const body = (
    <>
      <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[styles.time, { color: ink, textDecorationLine: line }]}>
        {time}
      </Text>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={{ fontSize: FS.md + 1, fontWeight: '700', lineHeight: 21, color: ink, textDecorationLine: line }}>
          {title}
        </Text>
        {sub ? (
          <Text numberOfLines={1} style={{ fontSize: FS.sm, color: ink }}>
            {sub}
          </Text>
        ) : null}
      </View>
      {mark ? mark(ink, strong ? fill : t.bg) : null}
    </>
  );
  // Ohne Ziel (Beispiel auf der Seite „Darstellung“) keine Schaltfläche
  if (!onPress)
    return (
      <View testID={testID} style={[styles.line, look]}>
        {body}
      </View>
    );
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      {...currentRow(current)}
      onPress={onPress}
      style={(s) => [styles.line, look, current && { boxShadow: `0 0 0 2px ${t.bg}, 0 0 0 4px ${t.text}` }, ...pressedLook(t, s)]}
    >
      {body}
    </Pressable>
  );
}

type Kind = 'strong' | 'quiet' | 'preview';

function useLook(color: string | null | undefined, kind: Kind) {
  const t = useTheme();
  const { fill, edge } = calmFill(t, color, useDisplay().prefs.readable);
  const strong = kind === 'strong';
  const look = strong
    ? { backgroundColor: fill, borderWidth: edge ? 1 : 0, borderColor: edge ?? undefined }
    : kind === 'quiet'
      ? { borderWidth: 1.5, borderColor: color ? fill : t.border }
      : { borderWidth: 1.5, borderStyle: 'dashed' as const, borderColor: t.border };
  return { fill, ink: strong ? ON_STRONG : t.muted, look, strong };
}

function pressedLook(t: Theme, s: unknown) {
  const st = s as { pressed: boolean; focused?: boolean };
  return [
    st.focused ? focusRing(t) : null,
    st.pressed ? { opacity: 0.85 } : null,
  ];
}

/**
 * Termin in einer schmalen Spalte (Woche am Desktop): dieselbe Fläche wie `CalmLine`, aber gestapelt. Oben Uhrzeit und
 * Marke, darunter der Titel und leise der Ort.
 */
export function CalmTile({
  color,
  kind = 'strong',
  time,
  title,
  sub,
  mark,
  struck,
  onPress,
  testID,
  accessibilityLabel,
}: {
  color: string | null | undefined;
  kind?: Kind;
  time: string;
  title: string;
  sub?: string | null;
  mark?: (ink: string, fill: string) => ReactNode;
  struck?: boolean;
  onPress: () => void;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const { fill, ink, look, strong } = useLook(color, kind);
  const line = struck ? 'line-through' : 'none';
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={(s) => [styles.tile, look, ...pressedLook(t, s)]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 }}>
        <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ flex: 1, fontSize: FS.sm, fontWeight: '900', color: ink, fontVariant: ['tabular-nums'], textDecorationLine: line }}>
          {time}
        </Text>
        {mark ? <View style={styles.tileMark}>{mark(ink, strong ? fill : t.bg)}</View> : null}
      </View>
      <Text numberOfLines={3} style={{ fontSize: FS.xs, fontWeight: '700', lineHeight: 16, color: ink, textDecorationLine: line }}>
        {title}
      </Text>
      {sub ? (
        <Text numberOfLines={1} style={{ fontSize: FS.xs, color: ink }}>
          {sub}
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * Eigene Antwort auf der kräftigen Fläche: „Dabei“ als gefüllter Kreis mit Haken, „Vielleicht“ als Ring, Warteliste
 * gestrichelt mit Platz, sonst kurzer Text. Die Kennungen (`pill-*`) sind dieselben wie in der Standard-Ansicht.
 */
export function CalmMark({
  status,
  waitlistPos,
  pending,
  cancelled,
  ink,
  fill,
}: {
  status: string | null;
  waitlistPos?: number | null;
  pending?: boolean;
  cancelled?: boolean;
  /** Schrift der Zeile (weiß auf der kräftigen Fläche) */
  ink: string;
  /** Fläche der Zeile: Farbe des Hakens im Kreis */
  fill: string;
}) {
  const { t: tr, locale } = useI18n();
  const word = (testID: string, label: string) => (
    <Text testID={testID} numberOfLines={1} style={{ color: ink, fontSize: FS.sm, fontWeight: '700', flexShrink: 0 }}>
      {label}
    </Text>
  );
  if (pending) return word('pill-pending', tr('calendar.sending'));
  if (cancelled) return word('pill-cancelled', tr('calendar.cancelled'));
  if (status === 'declined') return word('pill-declined', statusLabel('declined', locale));
  if (status === 'going')
    return (
      <View testID="pill-going" accessible accessibilityRole="image" accessibilityLabel={statusLabel('going', locale)} style={[styles.mark, { backgroundColor: ink }]}>
        <Check size={16} color={fill} strokeWidth={3} />
      </View>
    );
  if (status === 'maybe')
    return (
      <View testID="pill-maybe" accessible accessibilityRole="image" accessibilityLabel={statusLabel('maybe', locale)} style={[styles.mark, { borderWidth: 2, borderColor: ink }]}>
        <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[styles.markText, { color: ink }]}>
          ?
        </Text>
      </View>
    );
  if (status === 'waitlist')
    return (
      <View
        testID="pill-waitlist"
        accessible
        accessibilityRole="image"
        accessibilityLabel={tr('calendar.waitlistPos', { pos: waitlistPos ?? '' })}
        style={[styles.mark, { borderWidth: 2, borderStyle: 'dashed', borderColor: ink }]}
      >
        <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[styles.markText, { color: ink }]}>
          {waitlistPos ?? ''}
        </Text>
      </View>
    );
  return null;
}

/** Kopf eines Tages: Ziffer groß in der Titel-Schrift, daneben „Heute“/„Morgen“/Wochentag und darunter leise der Rest. */
export function CalmDayHead({ day, line1, line2, today, side }: { day: string; line1: string; line2?: string; today?: boolean; side?: boolean }) {
  const t = useTheme();
  const color = today ? t.primary : t.text;
  return (
    <View accessibilityRole="header" style={[styles.head, side && { flexDirection: 'column', alignItems: 'flex-start', gap: 4 }]}>
      <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: side ? 48 : 40, lineHeight: side ? 48 : 40, color, minWidth: 44, fontVariant: ['tabular-nums'] }}>
        {day}
      </Text>
      <View style={{ flexShrink: 1 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color, lineHeight: 20 }}>{line1}</Text>
        {line2 ? <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 18 }}>{line2}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 10, paddingLeft: 14, paddingRight: 12, borderRadius: 10 },
  // Mindestbreite statt fester Breite: die Uhrzeit bricht sonst je nach Schriftpaar und „Gut lesbar“ um
  time: { minWidth: 48, fontSize: FS.md, fontWeight: '900', fontVariant: ['tabular-nums'] },
  mark: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  markText: { fontSize: FS.sm - 1, fontWeight: '900' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tile: { minHeight: 44, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, gap: 2 },
  // Marke kleiner als in der Zeile: die Spalte ist schmal
  tileMark: { transform: [{ scale: 0.8 }], marginVertical: -3 },
});
