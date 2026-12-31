/** Eigene und fremde Gruppen in der gewählten Reihenfolge: gemeinsam für die Gruppenseite und „Verein“. */
import { dateLocale, forAll, type GroupSort, groupSortFor, groupSorts, sortGroups } from '@clubforge/core';
import { type ReactNode, useMemo, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import type { NextStart, RudelRow } from '../data';
import { useDisplay } from '../display';
import { useI18n } from '../i18n';
import { ArrowUpDown } from './icons';
import { Button, Group, IconButton, Text } from './kit';
import { SortSheet } from './sort-sheet';
import { useTheme } from './theme';

/** Gruppe mit ihrem nächsten Termin, soweit bekannt; `next_at` für die Reihenfolge */
export type ListedGroup = RudelRow & { next?: NextStart; next_at?: string };

export const listGroups = (rows: RudelRow[], next: ReadonlyMap<string, NextStart>): ListedGroup[] => rows.map((r) => ({ ...r, next: next.get(r.id), next_at: next.get(r.id)?.start_at }));

/** Schlüssel für Gruppen ohne Abteilung; angezeigt als „Für alle Abteilungen“ */
const NONE = '';

function group(rows: ListedGroup[]): [string, ListedGroup[]][] {
  const map = new Map<string, ListedGroup[]>();
  for (const r of rows) map.set(r.department_name ?? NONE, [...(map.get(r.department_name ?? NONE) ?? []), r]);
  // Abteilungen in Reihenfolge ihrer Sortierung, die ohne Abteilung zuletzt
  return [...map.entries()].sort(([a, x], [b, y]) =>
    a === NONE ? 1 : b === NONE ? -1 : (x[0].department_sort ?? 0) - (y[0].department_sort ?? 0),
  );
}

/** Abteilung über ihren Gruppen: leise und halbfett wie im Entwurf. */
export function SubHeading({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '700', color: t.muted, marginTop: 4 }}>
      {children}
    </Text>
  );
}

/** Reihenfolge wählen (gilt für dieses Gerät); bei wenigen Gruppen lohnt sich der Knopf nicht. */
export function SortButton({ rows, testID = 'rudel-sort', compact }: { rows: ListedGroup[]; testID?: string; /** nur das Symbol, neben einer Überschrift */ compact?: boolean }) {
  const { t: tr } = useI18n();
  const { department: D, event: E } = useAllTerms();
  const { prefs, set } = useDisplay();
  const [open, setOpen] = useState(false);
  if (rows.length < 4) return null;
  const sort = groupSortFor(rows, prefs.groupSort);
  const label = (s: GroupSort) => tr(`rudel.sort.${s}`, { department: D.one, events: E.other });
  return (
    <View style={{ alignSelf: 'flex-start' }}>
      {compact ? (
        <IconButton testID={testID} icon={ArrowUpDown} size={20} label={tr('rudel.sort.by', { sort: label(sort) })} onPress={() => setOpen(true)} />
      ) : (
        <Button testID={testID} kind="ghost" icon={ArrowUpDown} label={tr('rudel.sort.by', { sort: label(sort) })} onPress={() => setOpen(true)} />
      )}
      {open ? (
        <SortSheet testID={testID} title={tr('rudel.sort.title')} options={groupSorts(rows)} value={sort} label={label} onPick={(s) => set({ groupSort: s })} onClose={() => setOpen(false)} />
      ) : null}
    </View>
  );
}

/** Gruppen in der gewählten Reihenfolge; nur nach Abteilung stehen Überschriften darüber. */
export function Groups({ rows, render, limit = Infinity, footer }: { rows: ListedGroup[]; render: (r: ListedGroup) => ReactNode; /** nur die ersten in der gewählten Reihenfolge */ limit?: number; /** letzte Zeile der letzten Fläche */ footer?: ReactNode }) {
  const { locale } = useI18n();
  const sort = groupSortFor(rows, useDisplay().prefs.groupSort);
  const groups = useMemo(() => {
    let left = limit;
    return group(sort === 'department' ? rows : [])
      .map(([name, items]): [string, ListedGroup[]] => {
        const some = sortGroups(items, 'name', dateLocale(locale)).slice(0, Math.max(0, left));
        left -= some.length;
        return [name, some];
      })
      .filter(([, items]) => items.length);
  }, [rows, sort, limit, locale]);
  const none = forAll(useAllTerms().department);
  if (sort !== 'department') return rows.length ? <Group>{sortGroups(rows, sort, dateLocale(locale)).slice(0, limit).map(render)}{footer}</Group> : null;
  return (
    <>
      {groups.map(([name, items], i) => (
        <View key={name || 'none'} style={{ gap: 6 }}>
          <SubHeading>{name || none}</SubHeading>
          <Group>{items.map(render)}{i === groups.length - 1 ? footer : null}</Group>
        </View>
      ))}
    </>
  );
}
