/**
 * Tabelle eines Plugins (`ui.table`), ohne Datenbank und Server (Anbindung: `../plugin-data.tsx`). Breit eine Tabelle mit
 * sortierbaren Köpfen, schmal je Eintrag eine Karte mit „Überschrift: Wert“ und die Sortierung als Auswahl darüber.
 * Eigene Einträge lassen sich nach einer Rückfrage löschen.
 */
import { type PluginCell, pluginCell, type PluginColumn, type PluginRow, type PluginSort, type PluginTableBlock, pluginText, sortPluginRows } from '@clubforge/core';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, useWindowDimensions, View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { ArrowDown, ArrowUp, Trash2 } from './icons';
import { Button, IconButton, Text } from './kit';
import { focusWithin, PluginFrame } from './plugin-fields';
import { SelectLine } from './select-line';
import { focusRing, useTheme } from './theme';

/** Auf einmal gezeichnet; mehr auf Wunsch */
const PAGE = 50;
const ACTION_WIDTH = 44;
/** Platz, den eine Spalte braucht, bevor aus Zeilen Karten werden */
const COLUMN_MIN = 130;

export interface PluginTableViewProps {
  block: PluginTableBlock;
  columns: PluginColumn[];
  rows: PluginRow[];
  names: ReadonlyMap<string, string>;
  /** Es gibt mehr Einträge, als geladen sind */
  partial?: boolean;
  /** Eigenen Eintrag löschen; wirft bei Misserfolg. `null`: geht gerade nicht (vertrauliche Sammlung ohne Verbindung). */
  onDelete: ((id: string) => Promise<void>) | null;
  errorText: (e: unknown) => string;
}

export function PluginTableView({ block, columns, rows, names, partial, onDelete, errorText }: PluginTableViewProps) {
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
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const status = useRef<View>(null);
  const anyMine = rows.some((r) => r.mine);
  const actions = anyMine && !!onDelete;
  const remove = async (row: PluginRow) => {
    if (busy || !onDelete) return;
    setBusy(true);
    setNote(null);
    try {
      await onDelete(row.id);
      setAsking(null);
      setNote({ text: tr('pluginBlocks.table.deleted') });
      // Die Zeile ist weg und mit ihr der Fokus
      focusWithin(status.current);
    } catch (e) {
      setNote({ text: tr('pluginBlocks.table.notDeleted', { reason: errorText(e) }), error: true });
    } finally {
      setBusy(false);
    }
  };
  const trash = (row: PluginRow, first: string) => (
    <IconButton testID={`${id}-delete-${row.id}`} icon={Trash2} size={18} label={tr('pluginBlocks.table.delete', { entry: first || tr('pluginBlocks.table.noValue') })} onPress={() => (setNote(null), setAsking(row.id))} />
  );
  const question = (row: PluginRow) => <Question id={id} busy={busy} onConfirm={() => void remove(row)} onCancel={() => setAsking(null)} />;
  const cells = (row: PluginRow) => columns.map((c) => ({ c, cell: pluginCell(c, row.data[c.field], { locale, names }) }));

  return (
    <PluginFrame testID={id} title={title}>
      <View onLayout={(e) => setMeasured(e.nativeEvent.layout.width)} style={{ gap: 8 }}>
        {partial ? (
          <Text testID={`${id}-partial`} style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('pluginBlocks.table.partial')}
          </Text>
        ) : null}
        <View ref={status} accessibilityLiveRegion="polite" {...((Platform.OS === 'web' ? { tabIndex: -1 } : {}) as object)} style={{ outlineWidth: 0 }}>
          {note ? (
            <Text testID={`${id}-note`} style={{ fontSize: FS.sm, color: note.error ? t.danger : t.text }}>
              {note.text}
            </Text>
          ) : null}
        </View>
        {anyMine && !onDelete ? (
          <Text testID={`${id}-delete-offline`} style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('pluginBlocks.table.deleteOffline')}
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
                    style={{ gap: 8, paddingVertical: 12, borderTopWidth: 1, borderColor: t.divider }}
                  >
                    <View style={{ flexDirection: 'row', gap: 4 }}>
                      <View
                        // App: die Angaben einer Karte sind ein Halt für den Screenreader; im Web gibt es dafür Listeneinträge
                        accessible={Platform.OS !== 'web'}
                        accessibilityLabel={Platform.OS === 'web' ? undefined : all.map(({ c, cell }) => `${pluginText(c.label, locale)}: ${cell.text || tr('pluginBlocks.table.noValue')}`).join(', ')}
                        style={{ flex: 1, gap: 4 }}
                      >
                        {all.map(({ c, cell }, i) => (
                          <View key={c.field} style={{ flexDirection: 'row', gap: 12 }}>
                            <Text style={{ width: '38%', fontSize: FS.sm, color: t.muted }}>{pluginText(c.label, locale)}</Text>
                            <Value cell={cell} bold={i === 0} />
                          </View>
                        ))}
                      </View>
                      {row.mine && onDelete && asking !== row.id ? trash(row, all[0]?.cell.text ?? '') : null}
                    </View>
                    {asking === row.id ? question(row) : null}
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
                {actions ? <View role="columnheader" accessibilityLabel={tr('pluginBlocks.table.actions')} style={{ width: ACTION_WIDTH }} /> : null}
              </View>
            </View>
            <View role="rowgroup">
              {shown.map((row) => {
                const all = cells(row);
                return (
                  <Fragment key={row.id}>
                    <View role="row" testID={`${id}-row-${row.id}`} style={{ flexDirection: 'row', alignItems: 'center', borderBottomWidth: asking === row.id ? 0 : 1, borderColor: t.divider, minHeight: 44, paddingVertical: row.mine && actions ? 0 : 10 }}>
                      {all.map(({ c, cell }, i) => (
                        <View key={c.field} role="cell" style={{ flex: 1, minWidth: 0, paddingRight: 12 }}>
                          <Value cell={cell} bold={i === 0} />
                        </View>
                      ))}
                      {actions ? (
                        <View role="cell" style={{ width: ACTION_WIDTH }}>
                          {row.mine && asking !== row.id ? trash(row, all[0]?.cell.text ?? '') : null}
                        </View>
                      ) : null}
                    </View>
                    {asking === row.id ? (
                      <View role="row" style={{ borderBottomWidth: 1, borderColor: t.divider, paddingBottom: 12 }}>
                        <View role="cell" {...({ 'aria-colspan': columns.length + 1 } as object)}>
                          {question(row)}
                        </View>
                      </View>
                    ) : null}
                  </Fragment>
                );
              })}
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

/** Rückfrage unter dem Eintrag; der Fokus geht auf „Abbrechen“, damit ein zweiter Druck nichts löscht. */
function Question({ id, busy, onConfirm, onCancel }: { id: string; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const box = useRef<View>(null);
  useEffect(() => focusWithin(box.current), []);
  return (
    <View testID={`${id}-question`} style={{ gap: 8 }}>
      <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.text }}>
        {tr('pluginBlocks.table.deleteConfirm')}
      </Text>
      <View ref={box} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button testID={`${id}-delete-cancel`} kind="secondary" label={tr('common.cancel')} disabled={busy} onPress={onCancel} />
        <Button testID={`${id}-delete-confirm`} kind="danger" label={busy ? tr('pluginBlocks.table.deleting') : tr('common.delete')} disabled={busy} onPress={onConfirm} />
      </View>
    </View>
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
