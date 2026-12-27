/**
 * Rahmen der Datums- und Zeitfelder (`date-field.web.tsx`, `date-field.native.tsx`): Beschriftung, das Feld, darunter
 * der Wert lesbar mit Wochentag bzw. „Uhr“ (`<testID>-label`), Hilfe- oder Fehlertext und auf Wunsch „Leeren“.
 * Der Wert selbst bleibt `YYYY-MM-DD` bzw. `HH:MM` (Wandzeit Europe/Berlin).
 */
import { type ReactNode, useId } from 'react';
import { Pressable, View } from 'react-native';

import { FS } from './fonts';
import { Text } from './kit';
import { accentText, focusRing, useTheme } from './theme';

interface Common {
  label: string;
  value: string;
  onChange: (v: string) => void;
  testID: string;
  help?: string;
  error?: string | null;
  /** Leer erlaubt: Knopf mit dieser Aufschrift setzt den Wert auf „“ (z. B. „Nicht anheften“). */
  clearLabel?: string;
  /** Text ohne Wert (Standard „Kein Datum“ bzw. „Keine Uhrzeit“) */
  emptyText?: string;
  /** Nur Beschriftung und Feld: Der Wert wird auch im Web nicht darunter wiederholt. */
  bare?: boolean;
}
export interface DateFieldProps extends Common {
  /** frühester bzw. spätester Tag, `YYYY-MM-DD` */
  min?: string;
  max?: string;
}
export type TimeFieldProps = Common;

export function FieldFrame({
  p,
  shown,
  empty,
  echo = true,
  children,
}: {
  p: Common;
  /** lesbarer Wert, z. B. „Sa., 17. Okt. 2026“ */
  shown: string;
  /** Text ohne Wert */
  empty: string;
  /** Wert unter dem Feld wiederholen (Web: das Browserfeld zeigt keinen Wochentag); auf dem Handy zeigt ihn das Feld */
  echo?: boolean;
  children: (describedBy: string) => ReactNode;
}) {
  const t = useTheme();
  const id = useId();
  return (
    <View style={{ gap: 4 }}>
      {/* Beschriftung wie TextField im Entwurf „Startblock“: gedämpft, ohne Fettschrift */}
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{p.label}</Text>
      {children(id)}
      <View nativeID={id}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
          {(echo || !p.value) && !p.bare ? (
            <Text testID={`${p.testID}-label`} style={{ fontSize: FS.sm, color: p.value ? t.text : t.muted }}>
              {shown || p.emptyText || empty}
            </Text>
          ) : null}
          {p.clearLabel && p.value ? (
            <Pressable
              testID={`${p.testID}-clear`}
              accessibilityRole="button"
              onPress={() => p.onChange('')}
              style={(s) => [{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 }, (s as { focused?: boolean }).focused ? focusRing(t) : null]}
            >
              <Text style={{ fontSize: FS.sm, fontWeight: '700', color: accentText(t), textDecorationLine: 'underline' }}>{p.clearLabel}</Text>
            </Pressable>
          ) : null}
        </View>
        {p.error ? (
          <Text testID={`${p.testID}-error`} style={{ fontSize: FS.sm, color: t.danger }}>
            {p.error}
          </Text>
        ) : p.help ? (
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{p.help}</Text>
        ) : null}
      </View>
    </View>
  );
}
