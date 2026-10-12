/** Verzeichnis (F-MEM-01): alle aktiven Mitglieder, Suche nach Namen, Filter nach Rudel, Abteilung und Rolle. */
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';

import { useDepartments, useDirectory, useDirectoryRudel, useProfileRoles } from '../../src/data';
import { Avatar, Body, Button, Card, Empty, Muted, Row, Screen, Title } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface Option {
  id: string;
  name: string;
}

/** Einfacher Auswahlfilter: Knopf mit aktuellem Wert, darunter die Liste zum Antippen. */
function FilterPicker({ id, label, options, value, onChange }: { id: string; label: string; options: Option[]; value: string; onChange: (v: string) => void }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.id === value);
  return (
    <View style={{ gap: 6 }}>
      <Button
        kind="toggle"
        testID={`dir-filter-${id}`}
        active={!!value}
        label={`${label}: ${current?.name ?? 'alle'} ${open ? '▴' : '▾'}`}
        onPress={() => setOpen((o) => !o)}
      />
      {open ? (
        <ScrollView testID={`dir-filter-${id}-options`} style={{ maxHeight: 220, borderWidth: 1, borderColor: t.border, borderRadius: 10, backgroundColor: t.surface }}>
          {[{ id: '', name: 'alle' }, ...options].map((o) => (
            <Button
              key={o.id || 'alle'}
              kind={o.id === value ? 'toggle' : 'secondary'}
              active={o.id === value}
              testID={`dir-filter-${id}-${o.id || 'alle'}`}
              label={o.name}
              onPress={() => {
                onChange(o.id);
                setOpen(false);
              }}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

export default function Directory() {
  const t = useTheme();
  const [search, setSearch] = useState('');
  const [rudel, setRudel] = useState('');
  const [department, setDepartment] = useState('');
  const [role, setRole] = useState('');
  const list = useDirectory(search.trim(), rudel, department, role);
  const rudelOptions = useDirectoryRudel();
  const departments = useDepartments();
  const roles = useProfileRoles();
  const filtered = !!(search.trim() || rudel || department || role);

  return (
    <Screen testID="directory">
      <Title>Verzeichnis</Title>
      <TextInput
        testID="dir-search"
        value={search}
        onChangeText={setSearch}
        placeholder="Name suchen"
        placeholderTextColor={t.muted}
        style={{ borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: t.text, borderColor: t.border, backgroundColor: t.surface }}
      />
      <FilterPicker id="rudel" label="Rudel" options={rudelOptions.data} value={rudel} onChange={setRudel} />
      <FilterPicker id="abteilung" label="Abteilung" options={departments.data} value={department} onChange={setDepartment} />
      <FilterPicker id="rolle" label="Rolle" options={roles.data} value={role} onChange={setRole} />
      {filtered ? (
        <Button
          kind="secondary"
          testID="dir-reset"
          label="Filter zurücksetzen"
          onPress={() => {
            setSearch('');
            setRudel('');
            setDepartment('');
            setRole('');
          }}
        />
      ) : null}
      <Muted testID="dir-count">{list.data.length >= 200 ? 'Mehr als 200 Treffer, bitte weiter eingrenzen' : `${list.data.length} ${list.data.length === 1 ? 'Mitglied' : 'Mitglieder'}`}</Muted>
      {!list.isLoading && list.data.length === 0 ? <Empty>Niemand gefunden.</Empty> : null}
      {list.data.map((m) => (
        <Card key={m.id} testID={`dir-member-${m.id}`} onPress={() => router.push(`/verzeichnis/${m.id}`)}>
          <Row>
            <Avatar id={m.id} name={m.display_name} color={m.avatar_color} size={40} />
            <View style={{ flex: 1 }}>
              <Body testID="dir-name" style={{ fontWeight: '700' }}>
                {m.display_name}
              </Body>
              <Muted numberOfLines={1}>{[m.departments, m.roles].filter(Boolean).join(' · ') || ' '}</Muted>
            </View>
          </Row>
        </Card>
      ))}
    </Screen>
  );
}
