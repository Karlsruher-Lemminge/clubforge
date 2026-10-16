/**
 * Verwaltung › Struktur (F-ADM-01, F-ADM-02): Abteilungen benennen und sortieren, Abteilungs-Rudel festlegen,
 * Vereinsrollen anlegen, umbenennen und löschen. Rudel selbst legt man unter „Rudel“ an und archiviert sie dort.
 */
import { cap, uuid7 } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Chip, ConfirmButton, Group, ListRow, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface Dept {
  id: string;
  name: string;
  sort: number;
}
interface Role {
  id: string;
  name: string;
  description: string | null;
  show_in_profile: number;
  may_send_important: number;
}
interface RudelRow {
  id: string;
  name: string;
  department_id: string | null;
  kind: string;
}

export default function AdminStructure() {
  const t = useTheme();
  const terms = useAllTerms();
  const a = useAdminAction();
  const { data: depts } = useQuery<Dept>('SELECT id, name, sort FROM department ORDER BY sort, name');
  const { data: roles } = useQuery<Role>('SELECT id, name, description, show_in_profile, may_send_important FROM club_role ORDER BY name');
  const { data: rudel } = useQuery<RudelRow>("SELECT id, name, department_id, kind FROM rudel WHERE archived_at IS NULL AND kind <> 'all_members' ORDER BY name");
  const [deptName, setDeptName] = useState('');
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [roleName, setRoleName] = useState('');
  const [roleEdit, setRoleEdit] = useState<Role | null>(null);

  const move = (i: number, d: -1 | 1) => {
    const ids = depts.map((x) => x.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void a.run('department.sort', { ids }, 'Reihenfolge gespeichert.');
  };
  const D = terms.department;

  return (
    <AdminPage testID="admin-structure" title={`${D.other}, Rollen und ${terms.group.other}`} action={a}>
      <Section title={D.other} testID="departments">
        <Group>
          {depts.map((d, i) => (
            <View key={d.id} testID={`dept-${d.id}`} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12, flexWrap: 'wrap' }}>
              <View style={{ flex: 1, minWidth: 200 }}>
                <TextField label={`Name ${D.the.gen}`} value={edit[d.id] ?? d.name} onChangeText={(v) => setEdit({ ...edit, [d.id]: v })} maxLength={80} />
              </View>
              {edit[d.id] !== undefined && edit[d.id].trim() && edit[d.id] !== d.name ? (
                <Button label="Speichern" disabled={a.busy} onPress={() => void a.run('department.update', { id: d.id, name: edit[d.id].trim() }, 'Gespeichert.')} />
              ) : null}
              <Button kind="ghost" label="↑" a11yLabel={`${d.name} nach oben`} disabled={i === 0 || a.busy} onPress={() => move(i, -1)} />
              <Button kind="ghost" label="↓" a11yLabel={`${d.name} nach unten`} disabled={i === depts.length - 1 || a.busy} onPress={() => move(i, 1)} />
            </View>
          ))}
        </Group>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <View style={{ width: 260 }}>
            <TextField testID="dept-new" label={`Neue ${D.one}`} value={deptName} onChangeText={setDeptName} maxLength={80} />
          </View>
          <Button
            testID="dept-add"
            kind="secondary"
            label="Anlegen"
            disabled={!deptName.trim() || a.busy}
            onPress={() => void a.run('department.create', { id: uuid7(), name: deptName.trim() }, `${cap(D.one)} angelegt.`).then((r) => r && setDeptName(''))}
          />
        </View>
      </Section>

      <Section title={`${cap(terms.group.other)} den ${D.other} zuordnen`} testID="department-rudel">
        <Hint>{`Welche ${terms.group.one} zu welcher ${D.one} gehört; mit einer Mitgliederquelle kommen die Mitglieder ${D.the.gen} automatisch aus ihr hinein.`}</Hint>
        <Group>
          {rudel.map((r) => (
            <View key={r.id} style={{ padding: 12, gap: 6 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{r.name}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {depts.map((d) => (
                  <Chip
                    key={d.id}
                    label={d.name}
                    selected={r.department_id === d.id}
                    onPress={() => void a.run('rudel.update', { rudel_id: r.id, department_id: d.id }, 'Zugeordnet.')}
                  />
                ))}
              </View>
            </View>
          ))}
        </Group>
        <Button kind="ghost" label={`${terms.group.other} anlegen und archivieren`} onPress={() => router.push('/rudel' as never)} />
      </Section>

      <Section title="Vereinsrollen" testID="roles">
        <Group>
          {roles.map((r) => (
            <ListRow
              key={r.id}
              testID={`role-${r.id}`}
              title={r.name}
              subtitle={[r.show_in_profile ? 'im Profil sichtbar' : 'nicht im Profil', r.may_send_important ? 'darf „Wichtig“ senden' : null].filter(Boolean).join(', ')}
              onPress={() => setRoleEdit(r)}
            />
          ))}
        </Group>
        {roleEdit ? (
          <Card testID="role-edit">
            <TextField testID="role-edit-name" label="Name" value={roleEdit.name} onChangeText={(v) => setRoleEdit({ ...roleEdit, name: v })} maxLength={80} />
            <TextField label="Beschreibung" value={roleEdit.description ?? ''} onChangeText={(v) => setRoleEdit({ ...roleEdit, description: v })} maxLength={500} />
            <SwitchRow label="Im Profil sichtbar" value={!!roleEdit.show_in_profile} onChange={(v) => setRoleEdit({ ...roleEdit, show_in_profile: v ? 1 : 0 })} />
            <SwitchRow label="Darf Neuigkeiten als „Wichtig“ senden" help="Mail an alle in der Zielgruppe, auch wenn sie Mails abgeschaltet haben" value={!!roleEdit.may_send_important} onChange={(v) => setRoleEdit({ ...roleEdit, may_send_important: v ? 1 : 0 })} />
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <Button
                testID="role-edit-save"
                label="Speichern"
                disabled={!roleEdit.name.trim() || a.busy}
                onPress={() =>
                  void a
                    .run('club_role.update', { id: roleEdit.id, name: roleEdit.name.trim(), description: roleEdit.description || null, show_in_profile: !!roleEdit.show_in_profile, may_send_important: !!roleEdit.may_send_important }, 'Rolle gespeichert.')
                    .then((r) => r && setRoleEdit(null))
                }
              />
              <Button kind="ghost" label="Abbrechen" onPress={() => setRoleEdit(null)} />
              <ConfirmButton testID="role-delete" label="Rolle löschen" confirm="Rolle endgültig löschen" disabled={a.busy} onPress={() => void a.run('club_role.delete', { id: roleEdit.id }, 'Rolle gelöscht.').then((r) => r && setRoleEdit(null))} />
            </View>
          </Card>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <View style={{ width: 260 }}>
            <TextField testID="role-new" label="Neue Rolle" value={roleName} onChangeText={setRoleName} maxLength={80} placeholder="z. B. Jugendwart" />
          </View>
          <Button
            testID="role-add"
            kind="secondary"
            label="Anlegen"
            disabled={!roleName.trim() || a.busy}
            onPress={() => void a.run('club_role.create', { id: uuid7(), name: roleName.trim() }, 'Rolle angelegt.').then((r) => r && setRoleName(''))}
          />
        </View>
        <Hint>{`Rollen weist du unter „${terms.member.other}“ zu.`}</Hint>
      </Section>
    </AdminPage>
  );
}
