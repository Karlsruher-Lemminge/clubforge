/** Formular zum Anlegen und Bearbeiten eines Rudels/einer Gruppe (F-RUD-05). Rudel-Admins ändern Beschreibung, Icon und Farbe,
 *  Vereins-Admins zusätzlich Name, Sichtbarkeit und Abteilung (`full`). */
import { forAll, type RudelVisibility } from '@clubforge/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useDepartments } from '../data';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Check } from './icons';
import { Button, Chip, readableOn, Section, Text, TextField } from './kit';
import { ICONS, PALETTE, VISIBILITY } from './rudel-meta';
import { useTheme } from './theme';

export interface RudelFormValues {
  name: string;
  description: string;
  department_id: string | null;
  icon: string;
  color: string;
  visibility: RudelVisibility;
}

export function Field({
  label,
  value,
  onChange,
  testID,
  multiline,
  help,
  numeric,
}: { label: string; value: string; onChange: (v: string) => void; testID: string; multiline?: boolean; help?: string; numeric?: boolean }) {
  return <TextField testID={testID} label={label} value={value} onChangeText={onChange} multiline={multiline} help={help} {...(numeric ? NUMERIC : {})} />;
}

/** Ganze Zahlen: Ziffernblock statt Buchstaben-Tastatur (auch im Browser auf dem Handy) */
export const NUMERIC = { keyboardType: 'number-pad', inputMode: 'numeric' } as const;

export function RudelForm({
  initial,
  full,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: RudelFormValues;
  full: boolean;
  submitLabel: string;
  onSubmit: (v: RudelFormValues) => void;
  onCancel?: () => void;
}) {
  const [v, setV] = useState(initial);
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const D = useAllTerms().department;
  const { data: departments } = useDepartments();
  const set = <K extends keyof RudelFormValues>(k: K, x: RudelFormValues[K]) => setV((p) => ({ ...p, [k]: x }));
  const valid = v.name.trim().length >= 2;
  return (
    <View testID="rudel-form" style={{ gap: 16 }}>
      {full ? <Field label={tr('rudel.name')} value={v.name} onChange={(x) => set('name', x)} testID="rudel-name" /> : null}
      <Field label={tr('rudel.description')} value={v.description} onChange={(x) => set('description', x)} testID="rudel-desc" multiline />

      <Section title={tr('rudel.icon')}>
        <View style={styles.wrap}>
          {ICONS.map((i) => (
            <Chip key={i.key} testID={`icon-${i.key}`} label={`${i.emoji} ${i.label}`} selected={v.icon === i.key} onPress={() => set('icon', i.key)} />
          ))}
        </View>
      </Section>

      <Section title={tr('rudel.color')}>
        <View style={styles.wrap}>
          {PALETTE.map((c) => (
            <Pressable
              key={c}
              testID={`color-${c.slice(1)}`}
              accessibilityRole="button"
              accessibilityLabel={tr('rudel.colorLabel', { hex: c })}
              accessibilityState={{ selected: v.color === c }}
              onPress={() => set('color', c)}
              style={[styles.swatch, { backgroundColor: c, borderColor: v.color === c ? t.text : 'transparent' }]}
            >
              {v.color === c ? <Check size={20} color={readableOn(c, t)} strokeWidth={2.4} /> : null}
            </Pressable>
          ))}
        </View>
      </Section>

      {full ? (
        <>
          <Section title={D.one}>
            <View style={styles.wrap}>
              <Chip testID="dept-none" label={forAll(D)} selected={v.department_id === null} onPress={() => set('department_id', null)} />
              {departments.map((d) => (
                <Chip key={d.id} testID={`dept-${d.id}`} label={d.name} selected={v.department_id === d.id} onPress={() => set('department_id', d.id)} />
              ))}
            </View>
          </Section>

          <Section title={tr('rudel.visibilityTitle')}>
            <View style={styles.wrap}>
              {(Object.keys(VISIBILITY) as RudelVisibility[]).map((k) => (
                <Chip key={k} testID={`vis-${k}`} label={VISIBILITY[k].label} selected={v.visibility === k} onPress={() => set('visibility', k)} />
              ))}
            </View>
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{VISIBILITY[v.visibility].hint(g)}</Text>
          </Section>
        </>
      ) : null}

      <View style={styles.wrap}>
        <Button testID="rudel-save" label={submitLabel} disabled={!valid} onPress={() => onSubmit({ ...v, name: v.name.trim(), description: v.description.trim() })} />
        {onCancel ? <Button testID="rudel-cancel" kind="secondary" label={tr('common.cancel')} onPress={onCancel} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  swatch: { width: 44, height: 44, borderRadius: 22, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
});
