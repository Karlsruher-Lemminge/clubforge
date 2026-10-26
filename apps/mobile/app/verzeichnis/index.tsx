/**
 * Verzeichnis (F-MEM-01): alle aktiven Mitglieder, Suche nach Namen, Filter nach Gruppe, Abteilung und Rolle.
 * Aufbau nach dem Entwurf „Startblock“ (A-Mitglieder): Suchfeld mit Lupe, Filterknöpfe mit aufklappender Auswahl.
 */
import { fmtTerms } from '@clubforge/core';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useDepartments, useDirectory, useDirectoryRudel, useProfileRoles } from '../../src/data';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { FS } from '../../src/ui/fonts';
import { Check, ChevronDown, Search } from '../../src/ui/icons';
import { Avatar, Button, EmptyState, Group, HScroll, ListRow, Screen, ScreenHeader, Tag, Text, TextInput } from '../../src/ui/kit';
import { SplitEmpty, useInListPane, useInSplit, useSelectedId } from '../../src/ui/split';
import { accentText, choiceLook, focusRing, RADIUS, useTheme } from '../../src/ui/theme';

interface Option {
  id: string;
  name: string;
}

/** Suchfeld mit Lupe; die Beschriftung liest nur der Screenreader (Entwurf: verstecktes Label). */
function SearchField({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder: string }) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={[
        { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 14, borderRadius: RADIUS, borderWidth: 1, backgroundColor: t.surface },
        { borderColor: focused ? (t.dark ? t.accent : t.primary) : t.border },
        focused && focusRing(t),
      ]}
    >
      <Search size={20} color={t.muted} strokeWidth={2} />
      <TextInput
        testID="dir-search"
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.faint}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[{ flex: 1, minWidth: 0, minHeight: 46, fontSize: 17, color: t.text }, { outlineStyle: 'none' } as object]}
      />
    </View>
  );
}

/** Filterknopf mit aktuellem Wert; gesetzt in der Primärfarbe, aufgeklappt mit Ring. */
function FilterPicker({ id, label, options, value, emptyLabel, open, onToggle }: { id: string; label: string; options: Option[]; value: string; emptyLabel: string; open: boolean; onToggle: () => void }) {
  const t = useTheme();
  const current = options.find((o) => o.id === value);
  const calm = useCalm();
  const on = !!value;
  const look = choiceLook(t, on, calm);
  const fg = calm && !on ? t.text : look.ink;
  return (
    <Pressable
      testID={`dir-filter-${id}`}
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityState={{ selected: on, expanded: open }}
      style={(s) => [
        { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 10, borderRadius: RADIUS, borderWidth: 1 },
        on ? look.box : open ? { backgroundColor: t.surface2, borderColor: calm ? t.text : t.dark ? t.accent : t.primary } : { borderColor: t.border },
        (s as { focused?: boolean }).focused && focusRing(t),
        s.pressed && { opacity: 0.8 },
      ]}
    >
      <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '700', color: fg }}>{`${label}: ${current?.name ?? emptyLabel}`}</Text>
      <ChevronDown size={14} color={fg} strokeWidth={2.5} />
    </Pressable>
  );
}

/** Übersicht `/verzeichnis`: am Handy die Liste; zweispaltig steht sie schon links (Layout), rechts dann nur ein Hinweis. */
export default function DirectoryIndex() {
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  if (useInSplit()) return <SplitEmpty>{fmtTerms(tr('nav.split.directory'), g, terms)}</SplitEmpty>;
  return <Directory />;
}

export function Directory() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const selected = useSelectedId('/verzeichnis');
  const pane = useInListPane();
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
  const accent = accentText(t);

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
      <View style={{ gap: 10 }}>
        <SearchField value={search} onChange={setSearch} label={tr('directory.searchName')} placeholder={tr('directory.searchPlaceholder')} />
        <HScroll>
          {pickers.map((p) => (
            <FilterPicker
              key={p.id}
              id={p.id}
              label={p.label}
              options={p.options}
              value={p.value}
              emptyLabel={allLabel}
              open={open === p.id}
              onToggle={() => setOpen(open === p.id ? null : p.id)}
            />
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
          <View
            testID={`dir-filter-${active.id}-options`}
            style={{ maxWidth: 720, borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, overflow: 'hidden' }}
          >
            <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ paddingVertical: 4 }}>
              {[{ id: '', name: allLabel }, ...active.options].map((o) => {
                const on = o.id === active.value;
                return (
                  <Pressable
                    key={o.id || 'alle'}
                    testID={`dir-filter-${active.id}-${o.id || 'alle'}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    onPress={() => {
                      active.set(o.id);
                      setOpen(null);
                    }}
                    style={(s) => [
                      { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14 },
                      (s as { focused?: boolean }).focused && focusRing(t),
                      s.pressed && { opacity: 0.8 },
                    ]}
                  >
                    <Text style={{ flex: 1, fontSize: FS.md, fontWeight: on ? '700' : '400', color: on ? accent : t.text }}>{o.name}</Text>
                    {on ? <Check size={16} color={accent} strokeWidth={3} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}
        <Text testID="dir-count" accessibilityLiveRegion="polite" style={{ fontSize: 15, color: t.muted }}>
          {list.data.length >= 200 ? tr('directory.tooMany') : memberCount}
        </Text>
      </View>
      {!list.isLoading && list.data.length === 0 ? <EmptyState>{tr('directory.none')}</EmptyState> : null}
      {list.data.length ? (
        <View style={{ maxWidth: 720 }}>
          <Group>
            {list.data.map((m) => (
              <ListRow
                key={m.id}
                testID={`dir-member-${m.id}`}
                onPress={() => router.push(`/verzeichnis/${m.id}`)}
                selected={selected === m.id}
                chevron={false}
                leading={<Avatar id={m.id} name={m.display_name} color={m.avatar_color} size={44} />}
                title={
                  <Text testID="dir-name" style={{ fontSize: 17, fontWeight: '700', color: t.text }}>
                    {m.display_name}
                  </Text>
                }
                subtitle={m.departments ? <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>{m.departments}</Text> : undefined}
                trailing={
                  m.roles ? (
                    <View style={{ maxWidth: pane ? 110 : 160 }}>
                      <Tag label={m.roles} />
                    </View>
                  ) : undefined
                }
              />
            ))}
          </Group>
        </View>
      ) : null}
    </Screen>
  );
}
