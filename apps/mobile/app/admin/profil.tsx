/**
 * Verwaltung › Profil und Sportarten (SPEC-plattform § 4.2): welche Profilfelder der Verein anbietet und welche
 * Sportarten bzw. Disziplinen zur Auswahl stehen. Gespeicherte Angaben bleiben, auch wenn ein Feld wegfällt.
 */
import { type Discipline, FIELD_LABEL, PROFILE_FIELDS, type ProfileField, slugify } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { Button, Card, Chip, Section, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function AdminProfile() {
  const t = useTheme();
  const M = useAllTerms().member;
  const cfg = useClubConfig();
  const a = useAdminAction();
  const [list, setList] = useState<Discipline[]>([]);
  const [fields, setFields] = useState<ProfileField[]>([...PROFILE_FIELDS]);
  const [label, setLabel] = useState('');
  useEffect(() => {
    setList(cfg.profile?.disciplines ?? []);
    setFields(cfg.profile?.fields ?? [...PROFILE_FIELDS]);
  }, [cfg.profile]);

  const add = () => {
    const l = label.trim();
    if (!l) return;
    let id = slugify(l);
    for (let n = 2; list.some((d) => d.id === id); n++) id = `${slugify(l)}-${n}`;
    setList([...list, { id, label: l }]);
    setLabel('');
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const copy = [...list];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    setList(copy);
  };
  const save = () => void a.save('profile', { disciplines: list, ...(fields.length === PROFILE_FIELDS.length ? {} : { fields }) }, 'Gespeichert.');

  return (
    <AdminPage testID="admin-profile" title="Profil und Sportarten" subtitle={`Was ${M.other} im Profil angeben können`} action={a}>
      <Section title="Angebotene Felder" testID="profile-fields">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {PROFILE_FIELDS.map((f) => (
            <Chip
              key={f}
              testID={`field-${f}`}
              label={FIELD_LABEL[f]}
              selected={fields.includes(f)}
              onPress={() => setFields(fields.includes(f) ? fields.filter((x) => x !== f) : PROFILE_FIELDS.filter((x) => x === f || fields.includes(x)))}
            />
          ))}
        </View>
        <Hint>„Disziplinen“ erscheint nur, wenn unten Sportarten eingetragen sind.</Hint>
        <Hint testID="fields-keep-data">Ein abgeschaltetes Feld löscht nichts: Gespeicherte Angaben bleiben und werden weiter synchronisiert; die App blendet sie nur aus.</Hint>
      </Section>

      <Section title="Sportarten" testID="disciplines">
        {list.map((d, i) => (
          <Card key={d.id} testID={`discipline-${d.id}`}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <View style={{ flex: 1, minWidth: 200 }}>
                <TextField label={`Sportart ${i + 1}`} value={d.label} onChangeText={(v) => setList(list.map((x, j) => (j === i ? { ...x, label: v } : x)))} maxLength={80} />
              </View>
              <Button kind="ghost" label="↑" a11yLabel={`${d.label} nach oben`} disabled={i === 0} onPress={() => move(i, -1)} />
              <Button kind="ghost" label="↓" a11yLabel={`${d.label} nach unten`} disabled={i === list.length - 1} onPress={() => move(i, 1)} />
              <Button kind="ghost" color={t.danger} label="Entfernen" onPress={() => setList(list.filter((_, j) => j !== i))} />
            </View>
          </Card>
        ))}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <View style={{ width: 260 }}>
            <TextField testID="discipline-new" label="Neue Sportart" value={label} onChangeText={setLabel} onSubmitEditing={add} maxLength={80} placeholder="z. B. Rudern" />
          </View>
          <Button testID="discipline-add" kind="secondary" label="Hinzufügen" disabled={!label.trim() || list.length >= 40} onPress={add} />
        </View>
        <Hint>{`Gespeicherte Angaben der ${M.other} bleiben erhalten, wenn du eine Sportart umbenennst.`}</Hint>
      </Section>

      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="profile-config-save" label="Speichern" disabled={a.busy || list.some((d) => !d.label.trim())} onPress={save} />
      </View>
    </AdminPage>
  );
}
