/**
 * Verwaltung › Protokoll (F-ADM-09): wer hat wann was geändert, mit Stand vorher und nachher. Kommt nur online vom
 * Server (nicht im Sync); Filter nach Bereich und Zeitraum, neueste zuerst. Einträge bleiben 2 Jahre. Beschriftungen stehen
 * im Katalog (`admin.audit.action|area|field|value`); was dort fehlt, erscheint mit seinem Schlüssel.
 */
import { dateLocale, fmtDayLong, fmtTime, foldAudit, type Locale, localDate } from '@clubforge/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { ChevronDown } from '../../src/ui/icons';
import { Button, Text } from '../../src/ui/kit';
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
  /** Wer im Protokoll vorkommt, für den Filter */
  actors: { id: string; name: string | null }[];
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

function areaLabel(area: string, groups: string, tr: Tr): string {
  return tr(`admin.audit.area.${area}`, { groups }, area);
}

export default function AdminAudit() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const { auth } = useSession();
  const a = useAdminAction();
  const [area, setArea] = useState('');
  const [actor, setActor] = useState('');
  const [span, setSpan] = useState<Span>('d30');
  const [page, setPage] = useState<Page | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(
    (offset: number) => {
      const days = SPANS[span];
      const since = days ? `&since=${encodeURIComponent(new Date(Date.now() - days * 86_400_000).toISOString())}` : '';
      const action = area ? `&action=${encodeURIComponent(`${area}.`)}` : '';
      const by = actor ? `&actor_id=${actor}` : '';
      void a.wrap(() => auth.apiGet<Page>(`/api/v1/admin/audit?limit=${PAGE}&offset=${offset}${action}${by}${since}`)).then((r) => {
        if (r) setPage((prev) => (offset && prev ? { ...r, entries: [...prev.entries, ...r.entries] } : r));
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auth, area, actor, span],
  );
  useEffect(() => load(0), [load]);

  const areas = [...new Set((page?.actions ?? []).map((x) => x.split('.')[0]))];
  const groups = useTerms().other;
  const days = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of page?.entries ?? []) {
      const k = localDate(e.at);
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m];
  }, [page]);
  return (
    <AdminPage testID="admin-audit" title={tr('admin.home.audit')} subtitle={tr('admin.audit.subtitle')} action={a}>
      <View style={styles.filters}>
        <SelectLine
          testID="audit-span"
          label={tr('admin.audit.spanLabel')}
          value={span}
          onChange={setSpan}
          options={(Object.keys(SPANS) as Span[]).map((k) => ({ key: k, label: tr(`admin.audit.span.${k}`), testID: `audit-span-${k}` }))}
        />
        <SelectLine
          testID="audit-area"
          label={tr('admin.audit.areaLabel')}
          value={area}
          onChange={setArea}
          options={[{ key: '', label: tr('admin.audit.areaAll'), testID: 'audit-area-all' }, ...areas.map((x) => ({ key: x, label: areaLabel(x, groups, tr), testID: `audit-area-${x}` }))]}
        />
        <SelectLine
          testID="audit-actor"
          label={tr('admin.audit.actorLabel')}
          value={actor}
          onChange={setActor}
          options={[{ key: '', label: tr('admin.audit.areaAll'), testID: 'audit-actor-all' }, ...(page?.actors ?? []).map((x) => ({ key: x.id, label: x.name ?? tr('admin.unknown'), testID: `audit-actor-${x.id}` }))]}
        />
      </View>
      {page ? <Hint testID="audit-count">{tr('admin.audit.count', { count: page.total })}</Hint> : null}
      {page && page.entries.length === 0 ? (
        <View testID="audit-empty" style={[styles.empty, { borderColor: t.border }]}>
          <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.audit.empty')}</Text>
        </View>
      ) : null}
      {days.map(([day, list]) => (
        <View key={day} testID={`audit-day-${day}`}>
          <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text, paddingBottom: 6, borderBottomWidth: 1, borderColor: t.divider }}>
            {fmtDayLong(list[0]!.at, dl)}
          </Text>
          {foldAudit(list, localDate).map((same) => (
            <AuditGroup key={same[0].id} entries={same} open={open} onOpen={setOpen} />
          ))}
        </View>
      ))}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        {page && page.entries.length < page.total ? (
          <Button testID="audit-more" kind="secondary" label={tr('admin.audit.more')} disabled={a.busy} onPress={() => load(page.entries.length)} />
        ) : null}
        <Hint>{tr('admin.audit.keep')}</Hint>
      </View>
    </AdminPage>
  );
}

/** Gleiches hintereinander steht als eine Zeile mit Anzahl; aufgeklappt kommen die einzelnen Einträge. */
function AuditGroup({ entries, open, onOpen }: { entries: Entry[]; open: string | null; onOpen: (id: string | null) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const [shown, setShown] = useState(false);
  const row = (e: Entry) => <AuditRow key={e.id} e={e} open={open === e.id} onToggle={() => onOpen(open === e.id ? null : e.id)} />;
  if (entries.length === 1) return row(entries[0]);
  const first = entries[0];
  const last = entries[entries.length - 1];
  const actor = first.actor_name ?? (first.actor_id ? tr('admin.unknown') : tr('admin.system'));
  return (
    <View testID={`audit-group-${first.id}`} style={{ borderBottomWidth: 1, borderColor: t.divider }}>
      <Pressable
        onPress={() => setShown(!shown)}
        accessibilityRole="button"
        accessibilityState={{ expanded: shown }} aria-expanded={shown}
        style={({ pressed }) => [styles.head, pressed && { backgroundColor: t.surface2 }]}
      >
        <Text style={{ width: 48, flexShrink: 0, fontSize: FS.sm + 1, lineHeight: 22, color: t.muted, fontVariant: ['tabular-nums'] }}>{fmtTime(first.at, dl)}</Text>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.md, lineHeight: 22, fontWeight: '700', color: t.text }}>{tr('admin.audit.times', { action: actionLabel(first.action, tr), count: entries.length })}</Text>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.audit.bySince', { name: actor, time: fmtTime(last.at, dl) })}</Text>
        </View>
        <View style={shown ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <ChevronDown size={18} color={t.muted} strokeWidth={2.2} />
        </View>
      </Pressable>
      {shown ? <View style={{ paddingLeft: 16 }}>{entries.map(row)}</View> : null}
    </View>
  );
}

/** Ein Eintrag als Zeile: Uhrzeit, Aktion, Bereich und Person; aufgeklappt die Felder vorher und nachher. */
function AuditRow({ e, open, onToggle }: { e: Entry; open: boolean; onToggle: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const groups = useTerms().other;
  const dl = dateLocale(locale);
  const area = e.action.split('.')[0];
  const actor = e.actor_name ?? (e.actor_id ? tr('admin.unknown') : tr('admin.system'));
  const list = open ? changes(e.before, e.after, tr, locale, groups) : [];
  return (
    <View testID={`audit-${e.id}`} style={{ borderBottomWidth: 1, borderColor: t.divider }}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
        style={({ pressed }) => [styles.head, pressed && { backgroundColor: t.surface2 }]}
      >
        <Text style={{ width: 48, flexShrink: 0, fontSize: FS.sm + 1, lineHeight: 22, color: t.muted, fontVariant: ['tabular-nums'] }}>{fmtTime(e.at, dl)}</Text>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.md, lineHeight: 22, fontWeight: '700', color: t.text }}>{actionLabel(e.action, tr)}</Text>
          {e.note ? <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{e.note}</Text> : null}
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.audit.byIn', { name: actor, area: areaLabel(area, groups, tr) })}</Text>
        </View>
        <View style={open ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <ChevronDown size={18} color={t.muted} strokeWidth={2.2} />
        </View>
      </Pressable>
      {open ? (
        <View style={{ paddingLeft: 60, paddingBottom: 14 }}>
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
                  <Text style={[styles.value, { color: t.text, fontSize: FS.sm + 1, fontWeight: '700' }]}>{c.to}</Text>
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
  filters: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: 24 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 10, minHeight: 48 },
  diffRow: { flexDirection: 'row', gap: 10, paddingVertical: 8 },
  field: { width: '30%', flexShrink: 0 },
  value: { flex: 1, minWidth: 0 },
  empty: { padding: 20, borderWidth: 1, borderStyle: 'dashed', borderRadius: CARD_RADIUS },
});
