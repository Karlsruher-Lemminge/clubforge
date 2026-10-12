/** Formular zum Anlegen und Bearbeiten eines Rudels (F-RUD-05). Rudel-Admins ändern Beschreibung, Icon und Farbe,
 *  Vereins-Admins zusätzlich Name, Sichtbarkeit und Abteilung (`full`). */
import type { RudelVisibility } from '@clubforge/core';
import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { useDepartments } from '../data';
import { Body, Button, Muted, Row } from './kit';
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

export function Field({ label, value, onChange, testID, multiline }: { label: string; value: string; onChange: (v: string) => void; testID: string; multiline?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <Muted>{label}</Muted>
      <TextInput
        testID={testID}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        placeholderTextColor={t.muted}
        style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.surface }, multiline && { minHeight: 80, textAlignVertical: 'top' }]}
      />
    </View>
  );
}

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
  const { data: departments } = useDepartments();
  const set = <K extends keyof RudelFormValues>(k: K, x: RudelFormValues[K]) => setV((p) => ({ ...p, [k]: x }));
  const valid = v.name.trim().length >= 2;
  return (
    <View testID="rudel-form" style={{ gap: 12 }}>
      {full ? <Field label="Name" value={v.name} onChange={(x) => set('name', x)} testID="rudel-name" /> : null}
      <Field label="Beschreibung" value={v.description} onChange={(x) => set('description', x)} testID="rudel-desc" multiline />

      <Muted>Icon</Muted>
      <Row style={{ flexWrap: 'wrap' }}>
        {ICONS.map((i) => (
          <Button key={i.key} kind="toggle" testID={`icon-${i.key}`} label={`${i.emoji} ${i.label}`} active={v.icon === i.key} onPress={() => set('icon', i.key)} />
        ))}
      </Row>

      <Muted>Farbe</Muted>
      <Row style={{ flexWrap: 'wrap' }}>
        {PALETTE.map((c) => (
          <Button key={c} kind="toggle" testID={`color-${c.slice(1)}`} label={v.color === c ? '✓' : ' '} color={c} active={v.color === c} onPress={() => set('color', c)} />
        ))}
      </Row>

      {full ? (
        <>
          <Muted>Abteilung</Muted>
          <Row style={{ flexWrap: 'wrap' }}>
            <Button kind="toggle" testID="dept-none" label="abteilungsübergreifend" active={v.department_id === null} onPress={() => set('department_id', null)} />
            {departments.map((d) => (
              <Button key={d.id} kind="toggle" testID={`dept-${d.id}`} label={d.name} active={v.department_id === d.id} onPress={() => set('department_id', d.id)} />
            ))}
          </Row>

          <Muted>Sichtbarkeit</Muted>
          <Row style={{ flexWrap: 'wrap' }}>
            {(Object.keys(VISIBILITY) as RudelVisibility[]).map((k) => (
              <Button key={k} kind="toggle" testID={`vis-${k}`} label={VISIBILITY[k].label} active={v.visibility === k} onPress={() => set('visibility', k)} />
            ))}
          </Row>
          <Body style={{ fontSize: 14 }}>{VISIBILITY[v.visibility].hint}</Body>
        </>
      ) : null}

      <Row>
        <Button testID="rudel-save" label={submitLabel} disabled={!valid} onPress={() => onSubmit({ ...v, name: v.name.trim(), description: v.description.trim() })} />
        {onCancel ? <Button testID="rudel-cancel" kind="secondary" label="Abbrechen" onPress={onCancel} /> : null}
      </Row>
    </View>
  );
}

const styles = StyleSheet.create({
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
});
