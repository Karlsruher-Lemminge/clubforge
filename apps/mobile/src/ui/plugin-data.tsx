/**
 * Verwaltung › Plugins › Daten: Sammlungen als Datei sichern und einlesen (plugins/transfer.py). Der Server gibt nur
 * heraus, was die Person auch in der App liest, und schreibt mit ihren Rechten. Dateien gibt es nur im Web; die Apps sagen es.
 */
import { type AdminPlugin } from '@clubforge/core';
import { useState } from 'react';
import { Platform, View } from 'react-native';

import { useI18n } from '../i18n';
import { useSession } from '../session';
import { type AdminAction, Hint } from './admin';
import { FS } from './fonts';
import { Button, Text } from './kit';
import { useTheme } from './theme';

type Format = 'csv' | 'json';
interface Exported { records: number; hidden: number; next: string | null; content: string }
interface Imported {
  done: boolean;
  created: number;
  updated: number;
  unchanged: number;
  errors: { row: number; detail: string; issues: { path: string; message: string }[] }[];
}
interface Preview { collection: string; format: Format; content: string; result: Imported }

const TYPES = { csv: 'text/csv;charset=utf-8', json: 'application/json' } as const;

function download(name: string, content: string, format: Format) {
  const url = URL.createObjectURL(new Blob([content], { type: TYPES[format] }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.json,text/csv,application/json';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export function PluginData({ p, a }: { p: AdminPlugin; a: AdminAction }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const [note, setNote] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const names = Object.keys(p.manifest?.collections ?? {});
  if (!names.length || p.status !== 'enabled' || p.manifest?.identity === 'none') return null;
  const web = Platform.OS === 'web';
  const base = (c: string) => `/api/v1/admin/plugins/${p.slug}/records/${encodeURIComponent(c)}`;

  const save = (collection: string, format: Format) => {
    setNote(null);
    void a.wrap(async () => {
      let next: string | null = null;
      let count = 0;
      let hidden = 0;
      for (let part = 1; part === 1 || next; part += 1) {
        const r: Exported = await auth.apiGet<Exported>(`${base(collection)}/export?format=${format}${next ? `&cursor=${encodeURIComponent(next)}` : ''}`);
        next = r.next;
        count += r.records;
        hidden = r.hidden;
        download(`${p.slug}-${collection}${part > 1 || next ? `-${part}` : ''}.${format}`, r.content, format);
      }
      setNote([tr('admin.plugins.dataSaved', { count }), hidden ? tr('admin.plugins.dataHidden', { count: hidden }) : ''].filter(Boolean).join('. ').replace(/\.?$/, '.'));
    });
  };

  const check = async (collection: string) => {
    const f = await pickFile();
    if (!f) return;
    setNote(null);
    setPreview(null);
    const format: Format = f.name.toLowerCase().endsWith('.json') ? 'json' : 'csv';
    const content = await f.text();
    const result = await a.wrap(() => auth.apiSend<Imported>('POST', `${base(collection)}/import`, { format, content, dry_run: true }));
    if (result) setPreview({ collection, format, content, result });
  };

  const read = async ({ collection, format, content }: Preview) => {
    const result = await a.wrap(() => auth.apiSend<Imported>('POST', `${base(collection)}/import`, { format, content }));
    if (!result) return;
    setPreview(result.done ? null : { collection, format, content, result });
    if (result.done) setNote(tr('admin.plugins.dataImported', { created: result.created, updated: result.updated }));
  };

  return (
    <View testID={`plugin-data-${p.slug}`} style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.plugins.data')}</Text>
      <Hint>{tr(web ? 'admin.plugins.dataHelp' : 'admin.plugins.dataWeb')}</Hint>
      {(web ? names : []).map((c) => (
        <View key={c} style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <Text style={{ flexGrow: 1, fontSize: FS.md, color: t.text }}>{c}</Text>
            <Button testID={`plugin-data-csv-${p.slug}-${c}`} kind="secondary" label="CSV" a11yLabel={`${c} CSV`} disabled={a.busy} onPress={() => save(c, 'csv')} />
            <Button testID={`plugin-data-json-${p.slug}-${c}`} kind="secondary" label="JSON" a11yLabel={`${c} JSON`} disabled={a.busy} onPress={() => save(c, 'json')} />
            <Button testID={`plugin-data-import-${p.slug}-${c}`} kind="ghost" label={tr('admin.plugins.dataImport')} a11yLabel={`${c}: ${tr('admin.plugins.dataImport')}`} disabled={a.busy} onPress={() => void check(c)} />
          </View>
          {preview?.collection === c ? (
            <View testID={`plugin-data-preview-${p.slug}`} accessibilityLiveRegion="polite" style={{ gap: 8 }}>
              {preview.result.errors.length ? (
                <>
                  <Text style={{ fontSize: FS.sm + 1, color: t.signal }}>{tr('admin.plugins.dataErrors')}</Text>
                  {preview.result.errors.map((e) => (
                    <Text key={e.row} style={{ fontSize: FS.sm + 1, color: t.text }}>
                      {tr('admin.plugins.dataRow', { row: e.row, text: [e.detail, ...e.issues.map((i) => `${i.path || '/'}: ${i.message}`)].join(' · ') })}
                    </Text>
                  ))}
                </>
              ) : (
                <Text style={{ fontSize: FS.sm + 1, color: t.text }}>{tr('admin.plugins.dataPreview', { created: preview.result.created, updated: preview.result.updated, unchanged: preview.result.unchanged })}</Text>
              )}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {preview.result.errors.length || !(preview.result.created + preview.result.updated) ? null : (
                  <Button testID={`plugin-data-confirm-${p.slug}`} label={tr('admin.plugins.dataConfirm')} disabled={a.busy} onPress={() => void read(preview)} />
                )}
                <Button kind="ghost" label={tr('common.cancel')} onPress={() => setPreview(null)} />
              </View>
            </View>
          ) : null}
        </View>
      ))}
      {note ? <Text testID={`plugin-data-note-${p.slug}`} accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: t.text }}>{note}</Text> : null}
    </View>
  );
}
