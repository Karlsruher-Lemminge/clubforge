/**
 * Verwaltung › Protokoll (F-ADM-09): wer hat wann was geändert, mit Stand vorher und nachher. Kommt nur online vom
 * Server (nicht im Sync); Filter nach Bereich und Zeitraum, neueste zuerst. Einträge bleiben 2 Jahre. Beschriftungen stehen
 * im Katalog (`admin.audit.action|area|field|value`); was dort fehlt, erscheint mit seinem Schlüssel.
 */
import { dateLocale, fmtDay, fmtTime, type Locale } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { ChevronDown } from '../../src/ui/icons';
import { Button, Chip, Segmented, Tag, Text } from '../../src/ui/kit';
import { SelectLine } from '../../src/ui/select-line';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

interface Entry {
  id: string;
  at: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  before: unknown;
  after: unknown;
  note: string | null;
}
interface Page {
  total: number;
  actions: string[];
  entries: Entry[];
}

type Tr = ReturnType<typeof useI18n>['t'];

const SPANS = { d7: 7, d30: 30, y1: 365, all: 0 } as const;
type Span = keyof typeof SPANS;
const PAGE = 50;

const HIDDEN = new Set(['sha256']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function auditValue(v: string, tr: Tr): string {
  return tr(`admin.audit.value.${v}`, undefined, v);
}

/** Ein Wert für Menschen: ja/nein statt true/false, „–“ statt null, Listen mit Komma, IDs nur gezählt; nur
 *  Verschachteltes bleibt JSON */
function show(v: unknown, key: string, tr: Tr, locale: Locale): string {
  if (v === null || v === undefined || v === '') return '–';
  if (typeof v === 'boolean') return v ? tr('admin.yes') : tr('admin.no');
  if (key === 'size' && typeof v === 'number') {
    if (v < 1024 * 1024) return `${Math.max(1, Math.round(v / 1024))} kB`;
    const mb = (v / 1024 / 1024).toFixed(1);
    return `${locale === 'en' ? mb : mb.replace('.', ',')} MB`;
  }
  if (key === 'archived_at' && typeof v === 'string') return tr('admin.yes');
  if (typeof v === 'string') return UUID.test(v) ? tr('common.items', { count: 1 }) : auditValue(v, tr);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string' && UUID.test(x))) return tr('common.items', { count: v.length });
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object')) return v.length ? v.map((x) => auditValue(String(x), tr)).join(', ') : '–';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Was sich geändert hat, Feld für Feld (vorher → nachher); bei Anlegen oder Löschen nur die eine Seite */
function changes(before: unknown, after: unknown, tr: Tr, locale: Locale, groups: string): { key: string; label: string; from: string; to: string }[] {
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : v === null || v === undefined ? {} : { Wert: v });
  const b = obj(before);
  const a = obj(after);
  return [...new Set([...Object.keys(b), ...Object.keys(a)])]
    .filter((k) => !HIDDEN.has(k) && JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map((k) => ({ key: k, label: tr(`admin.audit.field.${k}`, { groups }, k), from: show(b[k], k, tr, locale), to: show(a[k], k, tr, locale) }));
}

function actionLabel(action: string, tr: Tr): string {
  return tr(`admin.audit.action.${action.replaceAll('.', '_')}`, undefined, action);
}

export default function AdminAudit() {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const a = useAdminAction();
  const [area, setArea] = useState('');
  const [span, setSpan] = useState<Span>('d30');
  const [page, setPage] = useState<Page | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(
    (offset: number) => {
      const days = SPANS[span];
      const since = days ? `&since=${encodeURIComponent(new Date(Date.now() - days * 86_400_000).toISOString())}` : '';
      const action = area ? `&action=${encodeURIComponent(`${area}.`)}` : '';
      void a.wrap(() => auth.apiGet<Page>(`/api/v1/admin/audit?limit=${PAGE}&offset=${offset}${action}${since}`)).then((r) => {
        if (r) setPage((prev) => (offset && prev ? { ...r, entries: [...prev.entries, ...r.entries] } : r));
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auth, area, span],
  );
  useEffect(() => load(0), [load]);

  const areas = [...new Set((page?.actions ?? []).map((x) => x.split('.')[0]))];
  return (
    <AdminPage testID="admin-audit" title={tr('admin.home.audit')} subtitle={tr('admin.audit.subtitle')} action={a}>
      <View style={{ gap: 12 }}>
        <Segmented
          options={[
            { key: 'd7', label: tr('admin.audit.span.d7') },
            { key: 'd30', label: tr('admin.audit.span.d30') },
            { key: 'y1', label: tr('admin.audit.span.y1') },
            { key: 'all', label: tr('admin.audit.span.all') },
          ]}
          value={span}
          onChange={setSpan}
        />
        {calm ? (
          // „Minimalistisch“: eine Zeile „Bereich: alle ▾“ statt einer Wand aus Chips
          <SelectLine
            testID="audit-area"
            label={tr('admin.audit.areaLabel')}
            value={area}
            onChange={setArea}
            options={[{ key: '', label: tr('admin.audit.areaAll'), testID: 'audit-area-all' }, ...areas.map((x) => ({ key: x, label: tr(`admin.audit.area.${x}`, undefined, x), testID: `audit-area-${x}` }))]}
          />
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Chip testID="audit-area-all" label={tr('admin.audit.allAreas')} selected={!area} onPress={() => setArea('')} />
            {areas.map((x) => (
              <Chip key={x} testID={`audit-area-${x}`} label={tr(`admin.audit.area.${x}`, undefined, x)} selected={area === x} onPress={() => setArea(area === x ? '' : x)} />
            ))}
          </View>
        )}
      </View>
      {page ? <Hint testID="audit-count">{tr('admin.audit.count', { count: page.total })}</Hint> : null}
      {page && page.entries.length === 0 ? (
        <View testID="audit-empty" style={[styles.empty, { borderColor: t.border }]}>
          <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.audit.empty')}</Text>
        </View>
      ) : null}
      <View style={calm ? { borderTopWidth: 1, borderColor: t.divider } : { gap: 6 }}>
        {page?.entries.map((e) => (
          <AuditRow key={e.id} e={e} open={open === e.id} onToggle={() => setOpen(open === e.id ? null : e.id)} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        {page && page.entries.length < page.total ? (
          <Button testID="audit-more" kind="secondary" label={tr('admin.audit.more')} disabled={a.busy} onPress={() => load(page.entries.length)} />
        ) : null}
        <Hint>{tr('admin.audit.keep')}</Hint>
      </View>
    </AdminPage>
  );
}

/** Ein Eintrag: Zeitpunkt, Aktion, Bereich und Person; aufgeklappt die Felder vorher und nachher (Entwurf „Startblock“). */
function AuditRow({ e, open, onToggle }: { e: Entry; open: boolean; onToggle: () => void }) {
  const t = useTheme();
  // „Minimalistisch“: flache Zeilen mit Trenner statt Karten, die neuen Werte in Textfarbe
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const groups = useTerms().other;
  const dl = dateLocale(locale);
  const area = e.action.split('.')[0];
  const actor = e.actor_name ?? (e.actor_id ? tr('admin.unknown') : tr('admin.system'));
  const list = open ? changes(e.before, e.after, tr, locale, groups) : [];
  return (
    <View testID={`audit-${e.id}`} style={calm ? { borderBottomWidth: 1, borderColor: t.divider } : [styles.entry, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
        style={({ pressed }) => [styles.head, calm && { paddingHorizontal: 0 }, pressed && { backgroundColor: t.surface2 }]}
      >
        <View style={{ width: 96, flexShrink: 0 }}>
          <Text style={{ fontSize: FS.sm + 1, fontWeight: '700', color: t.text, fontVariant: ['tabular-nums'] }}>{fmtDay(e.at, dl)}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted, fontVariant: ['tabular-nums'] }}>{tr('admin.audit.time', { time: fmtTime(e.at, dl) })}</Text>
        </View>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{actionLabel(e.action, tr)}</Text>
          {e.note ? <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{e.note}</Text> : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 }}>
          <Tag label={tr(`admin.audit.area.${area}`, undefined, area)} tone="muted" />
          <Text numberOfLines={1} style={{ fontSize: FS.sm + 1, color: t.text, maxWidth: 160 }}>{actor}</Text>
          <View style={open ? { transform: [{ rotate: '180deg' }] } : undefined}>
            <ChevronDown size={18} color={t.muted} strokeWidth={2.2} />
          </View>
        </View>
      </Pressable>
      {open ? (
        <View style={{ paddingHorizontal: calm ? 0 : 14, paddingBottom: 14 }}>
          {list.length ? (
            <View>
              <View style={styles.diffRow}>
                <Text style={[styles.field, { color: t.muted, fontSize: FS.sm }]}>{tr('admin.audit.colField')}</Text>
                <Text style={[styles.value, { color: t.muted, fontSize: FS.sm }]}>{tr('admin.audit.colBefore')}</Text>
                <Text style={[styles.value, { color: t.muted, fontSize: FS.sm }]}>{tr('admin.audit.colAfter')}</Text>
              </View>
              {list.map((c) => (
                <View key={c.key} testID={`audit-change-${c.key}`} style={[styles.diffRow, { borderTopWidth: 1, borderTopColor: t.divider }]}>
                  <Text style={[styles.field, { color: t.muted, fontSize: FS.sm + 1 }]}>{c.label}</Text>
                  <Text style={[styles.value, { color: t.muted, fontSize: FS.sm + 1, textDecorationLine: c.from === '–' ? 'none' : 'line-through' }]}>{c.from}</Text>
                  <Text style={[styles.value, { color: calm ? t.text : t.text, fontSize: FS.sm + 1, fontWeight: '700' }]}>{c.to}</Text>
                </View>
              ))}
            </View>
          ) : (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.audit.noChanges')}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  entry: { borderRadius: CARD_RADIUS, overflow: 'hidden' },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 6, paddingVertical: 12, paddingHorizontal: 14, minHeight: 56 },
  diffRow: { flexDirection: 'row', gap: 10, paddingVertical: 8 },
  field: { width: '30%', flexShrink: 0 },
  value: { flex: 1, minWidth: 0 },
  empty: { padding: 20, borderWidth: 1, borderStyle: 'dashed', borderRadius: CARD_RADIUS },
});
