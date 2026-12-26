/**
 * Auswahl als eine Zeile „Bezeichnung: Wert ▾“ (Ansicht „Minimalistisch“, F-DAR-04 AK14): statt einer Reihe gleich
 * großer Knöpfe oder Chips. Ein Tipp klappt die Werte darunter als Liste auf, die Wahl klappt sie wieder zu. Die Werte
 * behalten die Kennungen der Knöpfe, die sie ersetzen.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { FS } from './fonts';
import { Check, ChevronDown, ChevronUp } from './icons';
import { Text } from './kit';
import { focusRing, useTheme } from './theme';

export interface SelectOption<K extends string> {
  key: K;
  label: string;
  testID?: string;
}

export function SelectLine<K extends string>({
  label,
  value,
  options,
  onChange,
  testID,
}: {
  label: string;
  value: K;
  options: SelectOption<K>[];
  onChange: (k: K) => void;
  /** Kennung der Zeile; die Liste heißt `${testID}-options` */
  testID: string;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.key === value);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
        onPress={() => setOpen((o) => !o)}
        style={(s) => [styles.line, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
      >
        <Text numberOfLines={2} style={{ flexShrink: 1, fontSize: FS.md, color: t.muted }}>
          {`${label}: `}
          <Text style={{ fontWeight: '700', color: t.text }}>{current?.label ?? ''}</Text>
        </Text>
        <Chevron size={16} color={t.muted} strokeWidth={2.4} />
      </Pressable>
      {open ? (
        <View testID={`${testID}-options`} accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.list, { borderColor: t.divider }]}>
          {options.map((o) => {
            const on = o.key === value;
            return (
              <Pressable
                key={o.key}
                testID={o.testID}
                accessibilityRole="radio"
                accessibilityState={{ checked: on, selected: on }}
                onPress={() => {
                  onChange(o.key);
                  setOpen(false);
                }}
                style={(s) => [styles.option, { borderColor: t.divider }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
              >
                <Text style={{ flex: 1, fontSize: FS.md, fontWeight: on ? '700' : '400', color: t.text }}>{o.label}</Text>
                {on ? <Check size={16} color={t.text} strokeWidth={3} /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Wenige Werte nebeneinander als Wörter mit Unterstrich unter dem gewählten (Ansicht „Minimalistisch“): ersetzt Reihen
 * gerahmter Knöpfe (Freigaben, Hell/Dunkel, Zusammenfassung, Wiederholung). Für Screenreader eine Radiogruppe; bricht um,
 * wenn der Platz nicht reicht.
 */
export function ChoiceLine<K extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: K | null;
  options: SelectOption<K>[];
  onChange: (k: K) => void;
  label?: string;
}) {
  const t = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.choices}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            testID={o.testID}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, selected: on }}
            aria-checked={on}
            onPress={() => onChange(o.key)}
            style={(s) => [styles.choice, { borderBottomColor: on ? t.text : 'transparent' }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.7 }]}
          >
            <Text style={{ fontSize: FS.md, fontWeight: on ? '900' : '400', color: on ? t.text : t.muted }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%' },
  list: { borderTopWidth: 1, maxWidth: 480 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: 1 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18 },
  choice: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3 },
});
