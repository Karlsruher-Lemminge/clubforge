/**
 * Tabelle eines Plugins (`ui.table`), ohne Datenbank und Server (Anbindung: `../plugin-data.tsx`). Breit eine Tabelle mit
 * sortierbaren Köpfen, schmal je Eintrag eine Karte mit „Überschrift: Wert“ und die Sortierung als Auswahl darüber.
 */
import { type PluginCell, pluginCell, type PluginColumn, type PluginRow, type PluginSort, type PluginTableBlock, pluginText, sortPluginRows } from '@clubforge/core';
import { useMemo, useState } from 'react';
import { Platform, Pressable, useWindowDimensions, View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { ArrowDown, ArrowUp } from './icons';
import { Button, IconButton, Text } from './kit';
import { PluginFrame } from './plugin-fields';
import { SelectLine } from './select-line';
import { focusRing, useTheme } from './theme';

/** Auf einmal gezeichnet; mehr auf Wunsch */
const PAGE = 50;
/** Platz, den eine Spalte braucht, bevor aus Zeilen Karten werden */
const COLUMN_MIN = 130;

export interface PluginTableViewProps {
  block: PluginTableBlock;
  columns: PluginColumn[];
  rows: PluginRow[];
  names: ReadonlyMap<string, string>;
  /** Es gibt mehr Einträge, als geladen sind */
  partial?: boolean;
}

export function PluginTableView({ block, columns, rows, names, partial }: PluginTableViewProps) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [sort, setSort] = useState<PluginSort | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const window = useWindowDimensions().width;
  const [measured, setMeasured] = useState<number | null>(null);
  const width = measured ?? window - 64;
  const narrow = width < Math.max(480, columns.length * COLUMN_MIN);
  const sorted = useMemo(() => sortPluginRows(rows, columns, sort, { locale, names }), [rows, columns, sort, locale, names]);
  const shown = sorted.slice(0, limit);
  const id = `plugin-table-${block.id}`;
  const title = pluginText(block.title, locale);
  const cells = (row: PluginRow) => columns.map((c) => ({ c, cell: pluginCell(c, row.data[c.field], { locale, names }) }));

  return (
    <PluginFrame testID={id} title={title}>
      <View onLayout={(e) => setMeasured(e.nativeEvent.layout.width)} style={{ gap: 8 }}>
        {partial ? (
          <Text testID={`${id}-partial`} style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('pluginBlocks.table.partial')}
          </Text>
        ) : null}
        {!rows.length ? (
          <Text testID={`${id}-empty`} style={{ fontSize: FS.md, color: t.muted }}>
            {tr('pluginBlocks.table.empty')}
          </Text>
        ) : narrow ? (
          <>
            {rows.length > 1 ? <NarrowSort id={id} columns={columns} sort={sort} onSort={setSort} /> : null}
            <View role="list" accessibilityLabel={title}>
              {shown.map((row) => {
                const all = cells(row);
                return (
                  <View
                    key={row.id}
                    role="listitem"
                    testID={`${id}-row-${row.id}`}
                    // App: eine Karte ist ein Halt für den Screenreader; im Web gibt es dafür Listeneinträge
                    accessible={Platform.OS !== 'web'}
                    accessibilityLabel={Platform.OS === 'web' ? undefined : all.map(({ c, cell }) => `${pluginText(c.label, locale)}: ${cell.text || tr('pluginBlocks.table.noValue')}`).join(', ')}
                    style={{ gap: 4, paddingVertical: 12, borderTopWidth: 1, borderColor: t.divider }}
                  >
                    {all.map(({ c, cell }, i) => (
                      <View key={c.field} style={{ flexDirection: 'row', gap: 12 }}>
                        <Text style={{ width: '38%', fontSize: FS.sm, color: t.muted }}>{pluginText(c.label, locale)}</Text>
                        <Value cell={cell} bold={i === 0} />
                      </View>
                    ))}
                  </View>
                );
              })}
            </View>
          </>
        ) : (
          <View role="table" accessibilityLabel={title}>
            <View role="rowgroup">
              <View role="row" style={{ flexDirection: 'row', borderBottomWidth: 1, borderColor: t.border }}>
                {columns.map((c) => {
                  const dir = sort?.field === c.field ? sort.dir : null;
                  const Arrow = dir === 'desc' ? ArrowDown : ArrowUp;
                  return (
                    <View key={c.field} role="columnheader" {...({ 'aria-sort': dir ? `${dir}ending` : 'none' } as object)} style={{ flex: 1, minWidth: 0 }}>
                      <Pressable
                        testID={`${id}-sort-${c.field}`}
                        accessibilityRole="button"
                        // aufsteigend → absteigend → wieder wie geliefert
                        onPress={() => setSort(dir === null ? { field: c.field, dir: 'asc' } : dir === 'asc' ? { field: c.field, dir: 'desc' } : null)}
                        style={(s) => [{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 12 }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
                      >
                        <Text style={{ flexShrink: 1, fontSize: FS.sm, fontWeight: '700', color: dir ? t.text : t.muted }}>{pluginText(c.label, locale)}</Text>
                        {dir ? <Arrow size={14} color={t.text} strokeWidth={2.6} /> : null}
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            </View>
            <View role="rowgroup">
              {shown.map((row) => (
                <View key={row.id} role="row" testID={`${id}-row-${row.id}`} style={{ flexDirection: 'row', borderBottomWidth: 1, borderColor: t.divider, paddingVertical: 10 }}>
                  {cells(row).map(({ c, cell }, i) => (
                    <View key={c.field} role="cell" style={{ flex: 1, minWidth: 0, paddingRight: 12 }}>
                      <Value cell={cell} bold={i === 0} />
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </View>
        )}
        {sorted.length > limit ? (
          <View style={{ alignItems: 'flex-start' }}>
            <Button testID={`${id}-more`} kind="ghost" label={tr('pluginBlocks.table.more', { count: Math.min(PAGE, sorted.length - limit) })} onPress={() => setLimit(limit + PAGE)} />
          </View>
        ) : null}
      </View>
    </PluginFrame>
  );
}

function Value({ cell, bold }: { cell: PluginCell; bold: boolean }) {
  const t = useTheme();
  return <Text style={{ flex: 1, fontSize: FS.md, fontWeight: bold ? '700' : '400', color: cell.text ? t.text : t.muted, fontVariant: ['tabular-nums'] }}>{cell.text || '–'}</Text>;
}

function NarrowSort({ id, columns, sort, onSort }: { id: string; columns: PluginColumn[]; sort: PluginSort | null; onSort: (s: PluginSort | null) => void }) {
  const { t: tr, locale } = useI18n();
  const dir = sort?.dir ?? 'asc';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
      <View style={{ flex: 1 }}>
        <SelectLine
          testID={`${id}-sort`}
          label={tr('pluginBlocks.table.sortBy')}
          value={sort?.field ?? ''}
          options={[{ key: '', label: tr('pluginBlocks.table.sortNone') }, ...columns.map((c) => ({ key: c.field, label: pluginText(c.label, locale), testID: `${id}-sort-${c.field}` }))]}
          onChange={(field) => onSort(field ? { field, dir } : null)}
        />
      </View>
      {sort ? (
        <IconButton
          testID={`${id}-reverse`}
          icon={dir === 'asc' ? ArrowUp : ArrowDown}
          size={18}
          label={tr('pluginBlocks.table.reverse', { dir: tr(dir === 'asc' ? 'pluginBlocks.table.ascending' : 'pluginBlocks.table.descending') })}
          onPress={() => onSort({ ...sort, dir: dir === 'asc' ? 'desc' : 'asc' })}
        />
      ) : null}
    </View>
  );
}
