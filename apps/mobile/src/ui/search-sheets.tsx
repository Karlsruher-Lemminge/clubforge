/**
 * Filterleiste der Suche (Entwurf „Suche verfeinern“, A1/A2): Knöpfe für Zeitraum, Gruppe und Person, ungesetzt mit
 * gestricheltem Rahmen, gesetzt gefüllt mit Wert und „entfernen“; dazu die Blätter, in denen man sie wählt.
 */
import { addMonths, cap, dateLocale, fmtMonth, monthGrid, presetRange, RANGE_PRESETS, rangeLabel, type SearchFilters, todayValue } from '@clubforge/core';
import { type ReactNode, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useAllTerms } from '../club-config';
import { useDirectory, useMyRudel } from '../data';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { ChevronLeft, ChevronRight, type IconType, Users, X } from './icons';
import { GroupAvatar } from './group-icon';
import { Avatar, Button, Chip, COMPACT_TARGET, CompactFace, Group, IconButton, ListRow, Text, TextInput } from './kit';
import { Sheet } from './sheet';
import { focusRing, FONT, INPUT_RADIUS, RADIUS, useTheme } from './theme';

/** Ein Filter in der Leiste; `value` gesetzt = gefüllt, mit eigenem Knopf zum Entfernen. */
export function FilterChip({ icon: Icon, label, value, onPress, onClear, testID }: { icon: IconType; label: string; value?: string | null; onPress: () => void; onClear: () => void; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const on = !!value;
  const fg = on ? t.onChip : t.text;
  return (
    <View style={styles.chip}>
      <CompactFace style={[{ borderRadius: 17 }, on ? { backgroundColor: t.chip, borderColor: t.text } : { borderColor: t.border, borderStyle: 'dashed' }]} />
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={on ? `${label}: ${value}` : label}
        onPress={onPress}
        style={(s) => [COMPACT_TARGET, styles.chipMain, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.75 }]}
      >
        <Icon size={15} color={on ? fg : t.muted} strokeWidth={2.2} />
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: FS.sm, fontWeight: on ? '700' : '600', color: fg }}>
          {value || label}
        </Text>
      </Pressable>
      {on ? (
        <Pressable
          testID={`${testID}-clear`}
          accessibilityRole="button"
          accessibilityLabel={tr('search.filter.clear', { label })}
          onPress={onClear}
          hitSlop={6}
          style={(s) => [styles.chipClear, s.pressed && { opacity: 0.6 }]}
        >
          <X size={14} color={fg} strokeWidth={2.6} />
        </Pressable>
      ) : null}
    </View>
  );
}

type Range = Pick<SearchFilters, 'from' | 'to'>;

/** Zeitraum (A2): Schnellwahl und Monat; Anfang und Ende antippen, ein Tag allein sucht nur an diesem Tag. */
export function RangeSheet({ value, onApply, onClose }: { value: Range; onApply: (r: Range) => void; onClose: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const today = todayValue();
  const [draft, setDraft] = useState<Range>(value);
  const [ym, setYm] = useState((value.from ?? value.to ?? today).slice(0, 7));
  const pick = (day: string) =>
    setDraft((d) => {
      if (!d.from || !d.to || d.from !== d.to) return { from: day, to: day };
      return day < d.from ? { from: day, to: d.to } : { from: d.from, to: day };
    });
  const inRange = (day: string) => !!draft.from && !!draft.to && day >= draft.from && day <= draft.to;
  const edge = (day: string) => day === draft.from || day === draft.to;
  const dl = dateLocale(locale);
  const grid = monthGrid(ym);
  const weeks = Array.from({ length: grid.length / 7 }, (_, w) => grid.slice(w * 7, w * 7 + 7));
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(dl, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 5 + i))).replace(/\.$/, ''),
  );
  return (
    <Sheet
      title={tr('search.rangeSheet.title')}
      testID="range-sheet"
      onClose={onClose}
      footer={<Button testID="range-apply" label={tr('search.rangeSheet.apply')} onPress={() => onApply(draft)} style={{ alignSelf: 'stretch' }} />}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {RANGE_PRESETS.map((p) => {
          const r = presetRange(p, today);
          const on = draft.from === r.from && draft.to === r.to;
          return <Chip key={p} testID={`range-preset-${p}`} selected={on} label={tr(`search.preset.${p}`)} onPress={() => setDraft(r)} />;
        })}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <IconButton testID="range-prev" icon={ChevronLeft} label={tr('search.rangeSheet.prevMonth')} onPress={() => setYm((m) => addMonths(m, -1))} />
        <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.lg, color: t.text }]}>
          {fmtMonth(ym, dl)}
        </Text>
        <IconButton testID="range-next" icon={ChevronRight} label={tr('search.rangeSheet.nextMonth')} onPress={() => setYm((m) => addMonths(m, 1))} />
      </View>
      <View>
        <View style={styles.week}>
          {weekdays.map((w) => (
            <Text key={w} style={[styles.cell, { fontSize: FS.sm, color: t.muted, minHeight: 0 }]}>
              {w}
            </Text>
          ))}
        </View>
        {weeks.map((week) => (
          <View key={week[0]} style={styles.week}>
            {week.map((day) => {
              const other = day.slice(0, 7) !== ym;
              const on = edge(day);
              return (
                <Pressable
                  key={day}
                  testID={`range-day-${day}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on || inRange(day) }}
                  accessibilityLabel={new Intl.DateTimeFormat(dl, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`))}
                  onPress={() => pick(day)}
                  style={(s) => [
                    styles.cell,
                    inRange(day) && { backgroundColor: t.chip },
                    on && { backgroundColor: t.text, borderRadius: RADIUS },
                    (s as { focused?: boolean }).focused && focusRing(t),
                  ]}
                >
                  <Text style={{ fontSize: FS.md, fontWeight: on ? '700' : '500', color: on ? t.bg : other ? t.faint : inRange(day) ? t.onChip : t.text }}>
                    {Number(day.slice(8))}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('search.rangeSheet.hint')}</Text>
      <View style={{ flexDirection: 'row' }}>
        <Button testID="range-reset" kind="ghost" label={tr('search.rangeSheet.reset')} onPress={() => setDraft({})} />
      </View>
    </Sheet>
  );
}

/** Alle Filter in einem Blatt: gilt sofort, „Treffer zeigen“ schließt. Tage, weitere Gruppen und Personen öffnen ihr eigenes. */
export function FilterSheet({
  filters,
  onChange,
  groupName,
  authorName,
  onOpen,
  onClose,
}: {
  filters: SearchFilters;
  onChange: (f: SearchFilters) => void;
  groupName: string | null;
  authorName: string | null;
  onOpen: (sheet: 'range' | 'group' | 'person') => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const today = todayValue();
  const groups = useMyRudel().data.filter((r) => r.kind !== 'all_members' && !r.archived_at && r.id !== filters.rudel);
  const quick = (['today', 'week', 'last30'] as const).map((k) => ({ k, r: presetRange(k, today) }));
  const preset = quick.find(({ r }) => r.from === filters.from && r.to === filters.to);
  const ranged = !!(filters.from || filters.to);
  const section = (title: string, children: ReactNode) => (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
        {title}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>
    </View>
  );
  return (
    <Sheet
      title={tr('search.filter.title')}
      testID="filter-sheet"
      onClose={onClose}
      footer={<Button testID="filter-show" label={tr('search.filter.show')} onPress={onClose} style={{ alignSelf: 'stretch' }} />}
    >
      {section(
        tr('search.filter.range'),
        <>
          <Chip testID="filter-range-any" selected={!ranged} label={tr('search.filter.anytime')} onPress={() => onChange({ ...filters, from: undefined, to: undefined })} />
          {quick.map(({ k, r }) => (
            <Chip key={k} testID={`filter-range-${k}`} selected={preset?.k === k} label={tr(`search.preset.${k}`)} onPress={() => onChange({ ...filters, from: r.from, to: r.to })} />
          ))}
          <Chip testID="filter-range-pick" selected={ranged && !preset} label={ranged && !preset ? rangeLabel(filters, locale) : tr('search.filter.pickDays')} onPress={() => onOpen('range')} />
        </>,
      )}
      {section(
        cap(terms.group.one),
        <>
          <Chip testID="filter-group-any" selected={!filters.rudel} label={tr('search.groupSheet.any', { groups: terms.group.other })} onPress={() => onChange({ ...filters, rudel: undefined })} />
          {filters.rudel ? <Chip testID="filter-group-chosen" selected label={groupName ?? cap(terms.group.one)} onPress={() => onOpen('group')} /> : null}
          {groups.slice(0, filters.rudel ? 2 : 3).map((r) => (
            <Chip key={r.id} testID={`filter-group-${r.id}`} label={r.name} onPress={() => onChange({ ...filters, rudel: r.id })} />
          ))}
          {groups.length > 3 ? <Chip testID="filter-group-pick" label={tr('search.filter.other')} onPress={() => onOpen('group')} /> : null}
        </>,
      )}
      {section(
        tr('search.filter.person'),
        <>
          <Chip testID="filter-person-any" selected={!filters.author} label={tr('search.filter.everyone')} onPress={() => onChange({ ...filters, author: undefined })} />
          {filters.author ? <Chip testID="filter-person-chosen" selected label={authorName ?? terms.member.one} onPress={() => onOpen('person')} /> : null}
          <Chip testID="filter-person-pick" label={filters.author ? tr('search.filter.other') : tr('search.filter.pickPerson')} onPress={() => onOpen('person')} />
        </>,
      )}
      {section(
        tr('search.sort.label'),
        <>
          <Chip testID="search-sort-best" selected={filters.sort !== 'date'} label={tr('search.sort.best')} onPress={() => onChange({ ...filters, sort: undefined })} />
          <Chip testID="search-sort-date" selected={filters.sort === 'date'} label={tr('search.sort.date')} onPress={() => onChange({ ...filters, sort: 'date' })} />
        </>,
      )}
      <Text testID="filter-typed" style={{ fontSize: FS.sm, lineHeight: 20, color: t.muted }}>
        {tr('search.filter.typed', { group: terms.group.one, events: terms.event.other })}
      </Text>
    </Sheet>
  );
}

/** Von wem (A1 „Von“): Name eintippen, aus dem Verzeichnis wählen. */
export function PersonSheet({ onPick, onClose }: { onPick: (id: string | null) => void; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [q, setQ] = useState('');
  const people = useDirectory(q.trim().length >= 1 ? q.trim() : '\u0000', '', '', '').data;
  return (
    <Sheet title={tr('search.personSheet.title')} testID="person-sheet" onClose={onClose}>
      <TextInput
        testID="person-input"
        value={q}
        onChangeText={setQ}
        autoFocus
        accessibilityLabel={tr('search.personSheet.placeholder')}
        placeholder={tr('search.personSheet.placeholder')}
        placeholderTextColor={t.faint}
        style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }]}
      />
      {people.length ? (
        <Group>
          {people.slice(0, 20).map((p) => (
            <ListRow
              key={p.id}
              testID={`person-${p.id}`}
              chevron={false}
              leading={<Avatar id={p.id} name={p.display_name} color={p.avatar_color} size={36} />}
              title={p.display_name}
              onPress={() => onPick(p.id)}
            />
          ))}
        </Group>
      ) : null}
      <View style={{ flexDirection: 'row' }}>
        <Button testID="person-anyone" kind="ghost" label={tr('search.personSheet.anyone')} onPress={() => onPick(null)} />
      </View>
    </Sheet>
  );
}

/** In welcher Gruppe: die eigenen (die Suche findet ohnehin nur, was man sehen darf). */
export function GroupSheet({ onPick, onClose }: { onPick: (id: string | null) => void; onClose: () => void }) {
  const tone = useGroupTone();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const groups = useMyRudel().data.filter((r) => r.kind !== 'all_members' && !r.archived_at);
  return (
    <Sheet title={cap(terms.group.one)} testID="group-sheet" onClose={onClose}>
      <Group>
        <ListRow testID="group-any" chevron={false} icon={Users} title={tr('search.groupSheet.any', { groups: terms.group.other })} onPress={() => onPick(null)} />
        {groups.map((r) => (
          <ListRow key={r.id} testID={`group-${r.id}`} chevron={false} leading={<GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={36} />} title={r.name} onPress={() => onPick(r.id)} />
        ))}
      </Group>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', minHeight: 44, maxWidth: '100%', flexShrink: 1 },
  chipMain: { gap: 5, paddingLeft: 10, paddingRight: 10, borderRadius: 17, flexShrink: 1 },
  chipClear: { width: 30, height: 44, alignItems: 'center', justifyContent: 'center', marginLeft: -6 },
  // Feste Zeilen statt Umbruch mit 100/7 %: nativ gerundet passte der Sonntag nicht mehr hinein, alle Tage verrutschten
  week: { flexDirection: 'row' },
  cell: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', textAlign: 'center' },
  input: { minHeight: 48, borderWidth: 1, borderRadius: INPUT_RADIUS, paddingHorizontal: 14, fontSize: FS.lg },
});
