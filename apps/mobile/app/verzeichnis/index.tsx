/** Verzeichnis (F-MEM-01): alle aktiven Mitglieder, Suche nach Namen, Filter nach Rudel, Abteilung und Rolle. */
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useDepartments, useDirectory, useDirectoryRudel, useProfileRoles } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { FS } from '../../src/ui/fonts';
import { Avatar, Button, Chip, EmptyState, Group, HScroll, ListRow, Screen, ScreenHeader, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface Option {
  id: string;
  name: string;
}

/** Auswahlfilter: Chip mit aktuellem Wert, darunter die Optionen zum Antippen. */
function FilterPicker({ id, label, options, value, emptyLabel, onToggle }: { id: string; label: string; options: Option[]; value: string; emptyLabel: string; onToggle: () => void }) {
  const current = options.find((o) => o.id === value);
  return <Chip testID={`dir-filter-${id}`} selected={!!value} label={`${label}: ${current?.name ?? emptyLabel}`} onPress={onToggle} />;
}

export default function Directory() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const [search, setSearch] = useState('');
  const [rudel, setRudel] = useState('');
  const [department, setDepartment] = useState('');
  const [role, setRole] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const list = useDirectory(search.trim(), rudel, department, role);
  const rudelOptions = useDirectoryRudel();
  const departments = useDepartments();
  const roles = useProfileRoles();
  const filtered = !!(search.trim() || rudel || department || role);
  const allLabel = tr('directory.all');

  const pickers = [
    { id: 'rudel', label: g.one, options: rudelOptions.data, value: rudel, set: setRudel },
    { id: 'abteilung', label: terms.department.one, options: departments.data, value: department, set: setDepartment },
    { id: 'rolle', label: tr('directory.role'), options: roles.data, value: role, set: setRole },
  ];
  const active = pickers.find((p) => p.id === open);
  const memberCount = `${list.data.length} ${list.data.length === 1 ? terms.member.one : terms.member.other}`;

  return (
    <Screen testID="directory">
      <ScreenHeader title={terms.member.other} />
      <TextField testID="dir-search" label={tr('directory.searchName')} value={search} onChangeText={setSearch} placeholder={tr('directory.searchPlaceholder')} />
      <HScroll>
        {pickers.map((p) => (
          <FilterPicker key={p.id} id={p.id} label={p.label} options={p.options} value={p.value} emptyLabel={allLabel} onToggle={() => setOpen(open === p.id ? null : p.id)} />
        ))}
        {filtered ? (
          <Button
            kind="ghost"
            testID="dir-reset"
            label={tr('directory.resetFilters')}
            onPress={() => {
              setSearch('');
              setRudel('');
              setDepartment('');
              setRole('');
              setOpen(null);
            }}
          />
        ) : null}
      </HScroll>
      {active ? (
        <View testID={`dir-filter-${active.id}-options`} style={{ maxWidth: 720 }}>
          <ScrollView style={{ maxHeight: 320 }}>
          <Group>
            {[{ id: '', name: allLabel }, ...active.options].map((o) => (
              <ListRow
                key={o.id || 'alle'}
                testID={`dir-filter-${active.id}-${o.id || 'alle'}`}
                title={o.name}
                titleStyle={o.id === active.value ? { color: t.primary } : undefined}
                chevron={false}
                onPress={() => {
                  active.set(o.id);
                  setOpen(null);
                }}
              />
            ))}
          </Group>
          </ScrollView>
        </View>
      ) : null}
      <Text testID="dir-count" style={{ fontSize: FS.sm, color: t.muted }}>
        {list.data.length >= 200 ? tr('directory.tooMany') : memberCount}
      </Text>
      {!list.isLoading && list.data.length === 0 ? <EmptyState>{tr('directory.none')}</EmptyState> : null}
      {list.data.length ? (
        <View style={{ maxWidth: 720 }}>
          <Group>
            {list.data.map((m) => (
              <ListRow
                key={m.id}
                testID={`dir-member-${m.id}`}
                onPress={() => router.push(`/verzeichnis/${m.id}`)}
                leading={<Avatar id={m.id} name={m.display_name} color={m.avatar_color} size={40} />}
                title={
                  <Text testID="dir-name" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
                    {m.display_name}
                  </Text>
                }
                subtitle={[m.departments, m.roles].filter(Boolean).join(', ') || undefined}
              />
            ))}
          </Group>
        </View>
      ) : null}
    </Screen>
  );
}
