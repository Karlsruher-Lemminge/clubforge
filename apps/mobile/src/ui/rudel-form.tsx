/** Formular zum Anlegen und Bearbeiten einer Gruppe (F-RUD-05). Gruppen-Admins ändern Beschreibung, Icon und Farbe,
 *  Vereins-Admins zusätzlich Name, Sichtbarkeit und Abteilung (`full`). */
import { cap, forAll, type RudelVisibility } from '@clubforge/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useDepartments } from '../data';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Check } from './icons';
import { Avatar, Button, Chip, readableOn, Text, TextField } from './kit';
import { ICONS, PALETTE, VISIBILITY } from './rudel-meta';
import { CARD_RADIUS, focusRing, RADIUS, useTheme } from './theme';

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


/** Leise Überschrift über einer Auswahl (Entwurf: „Icon“, „Farbe“, „Abteilung“). */
function Label({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '500', color: t.muted }}>
      {children}
    </Text>
  );
}

/**
 * Entwurf „Startblock“ (A-Rudel-neu): oben eine Vorschau, wie die Gruppe in der Liste erscheint, Farben als Quadrate,
 * Sichtbarkeit als Auswahlkarten mit Erklärung.
 */
export function RudelForm({
  initial,
  full,
  submitLabel,
  onSubmit,
  onCancel,
  memberCount = 1,
  hint,
}: {
  initial: RudelFormValues;
  full: boolean;
  submitLabel: string;
  onSubmit: (v: RudelFormValues) => void;
  onCancel?: () => void;
  /** Für die Vorschau; beim Anlegen ist man selbst das erste Mitglied. */
  memberCount?: number;
  /** Satz unter dem Formular (Anlegen: was der Server mit anlegt). */
  hint?: string;
}) {
  const [v, setV] = useState(initial);
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const { department: D, member: M } = useAllTerms();
  const { data: departments } = useDepartments();
  const set = <K extends keyof RudelFormValues>(k: K, x: RudelFormValues[K]) => setV((p) => ({ ...p, [k]: x }));
  const valid = v.name.trim().length >= 2;
  const ring = t.text;
  const department = v.department_id ? departments.find((d) => d.id === v.department_id)?.name : forAll(D);
  const previewMeta = [department, VISIBILITY[v.visibility].label, `${memberCount} ${memberCount === 1 ? M.one : M.other}`].filter(Boolean).join(', ');
  return (
    <View testID="rudel-form" style={{ gap: 18 }}>
      <View testID="rudel-form-preview" style={[styles.preview, { backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }]}>
        <Avatar name={v.name.trim() || g.new} color={v.color} size={48} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {v.name.trim() || g.new}
          </Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{previewMeta}</Text>
        </View>
      </View>

      {full ? <Field label={tr('rudel.name')} value={v.name} onChange={(x) => set('name', x)} testID="rudel-name" /> : null}
      <Field label={tr('rudel.description')} value={v.description} onChange={(x) => set('description', x)} testID="rudel-desc" multiline />

      <View style={styles.block}>
        <Label>{tr('rudel.icon')}</Label>
        <View style={styles.wrap}>
          {ICONS.map((i) => (
            <Chip key={i.key} testID={`icon-${i.key}`} label={`${i.emoji} ${i.label}`} selected={v.icon === i.key} onPress={() => set('icon', i.key)} />
          ))}
        </View>
      </View>

      <View style={styles.block}>
        <Label>{tr('rudel.color')}</Label>
        <View style={styles.wrap}>
          {PALETTE.map((c) => {
            const on = v.color === c;
            return (
              <Pressable
                key={c}
                testID={`color-${c.slice(1)}`}
                accessibilityRole="button"
                accessibilityLabel={tr('rudel.colorLabel', { hex: c })}
                accessibilityState={{ selected: on }}
                onPress={() => set('color', c)}
                style={(s) => [
                  styles.swatch,
                  { backgroundColor: c, borderColor: on ? t.text : t.border, borderWidth: on ? 2 : 1 },
                  (s as { focused?: boolean }).focused && focusRing(t),
                ]}
              >
                {on ? <Check size={18} color={readableOn(c, t)} strokeWidth={3} /> : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      {full ? (
        <>
          <View style={styles.block}>
            <Label>{cap(D.one)}</Label>
            <View style={styles.wrap}>
              <Chip testID="dept-none" label={forAll(D)} selected={v.department_id === null} onPress={() => set('department_id', null)} />
              {departments.map((d) => (
                <Chip key={d.id} testID={`dept-${d.id}`} label={d.name} selected={v.department_id === d.id} onPress={() => set('department_id', d.id)} />
              ))}
            </View>
          </View>

          <View accessibilityRole="radiogroup" accessibilityLabel={tr('rudel.visibilityTitle')} style={styles.block}>
            <Label>{tr('rudel.visibilityTitle')}</Label>
            {(Object.keys(VISIBILITY) as RudelVisibility[]).map((k) => {
              const on = v.visibility === k;
              return (
                <Pressable
                  key={k}
                  testID={`vis-${k}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => set('visibility', k)}
                  style={(s) => [
                    styles.choice,
                    { backgroundColor: on ? t.surface2 : t.surface, borderColor: on ? ring : t.dark ? 'transparent' : t.divider },
                    (s as { focused?: boolean }).focused && focusRing(t),
                  ]}
                >
                  <View style={[styles.radio, on ? { borderWidth: 6, borderColor: ring } : { borderWidth: 2, borderColor: t.faint }]} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 17, fontWeight: '700', color: t.text }}>{VISIBILITY[k].label}</Text>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{VISIBILITY[k].hint(g)}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}

      {hint ? <Text style={{ fontSize: 15, lineHeight: 21, color: t.muted }}>{hint}</Text> : null}

      <View style={[styles.wrap, { flexWrap: 'nowrap' }]}>
        {onCancel ? <Button testID="rudel-cancel" kind="secondary" label={tr('common.cancel')} onPress={onCancel} /> : null}
        <Button
          testID="rudel-save"
          label={submitLabel}
          disabled={!valid}
          style={{ flex: 1 }}
          onPress={() => onSubmit({ ...v, name: v.name.trim(), description: v.description.trim() })}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  block: { gap: 8 },
  preview: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS },
  swatch: { width: 44, height: 44, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS, borderWidth: 1 },
  radio: { width: 20, height: 20, borderRadius: 10 },
});
