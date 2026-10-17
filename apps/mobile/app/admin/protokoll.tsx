/**
 * Verwaltung › Protokoll (F-ADM-09): wer hat wann was geändert, mit Stand vorher und nachher. Kommt nur online vom
 * Server (nicht im Sync); Filter nach Bereich und Zeitraum, neueste zuerst. Einträge bleiben 2 Jahre. Beschriftungen stehen
 * im Katalog (`admin.audit.action|area|field|value`); was dort fehlt, erscheint mit seinem Schlüssel.
 */
import { dateLocale, fmtDay, fmtTime, type Locale } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Chip, Segmented, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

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
function changes(before: unknown, after: unknown, tr: Tr, locale: Locale): { key: string; label: string; from: string; to: string }[] {
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : v === null || v === undefined ? {} : { Wert: v });
  const b = obj(before);
  const a = obj(after);
  return [...new Set([...Object.keys(b), ...Object.keys(a)])]
    .filter((k) => !HIDDEN.has(k) && JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map((k) => ({ key: k, label: tr(`admin.audit.field.${k}`, undefined, k), from: show(b[k], k, tr, locale), to: show(a[k], k, tr, locale) }));
}

function actionLabel(action: string, tr: Tr): string {
  return tr(`admin.audit.action.${action.replaceAll('.', '_')}`, undefined, action);
}

export default function AdminAudit() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const a = useAdminAction();
  const [area, setArea] = useState('');
  const [span, setSpan] = useState<Span>('d30');
  const [page, setPage] = useState<Page | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const dl = dateLocale(locale);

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
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Chip testID="audit-area-all" label={tr('admin.audit.allAreas')} selected={!area} onPress={() => setArea('')} />
        {areas.map((x) => (
          <Chip key={x} testID={`audit-area-${x}`} label={tr(`admin.audit.area.${x}`, undefined, x)} selected={area === x} onPress={() => setArea(area === x ? '' : x)} />
        ))}
      </View>
      {page ? <Hint>{tr('common.items', { count: page.total })}</Hint> : null}
      {page?.entries.map((e) => (
        <Card key={e.id} testID={`audit-${e.id}`} onPress={() => setOpen(open === e.id ? null : e.id)}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{actionLabel(e.action, tr)}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>
            {[tr('admin.when', { day: fmtDay(e.at, dl), time: fmtTime(e.at, dl) }), e.actor_name ?? (e.actor_id ? tr('admin.unknown') : tr('admin.system')), e.note].filter(Boolean).join(' · ')}
          </Text>
          {open === e.id ? (
            <View style={{ gap: 4, marginTop: 6 }}>
              {changes(e.before, e.after, tr, locale).map((c) => (
                <Text key={c.key} testID={`audit-change-${c.key}`} style={{ fontSize: FS.sm, color: t.text }}>
                  {`${c.label}: ${c.from} → ${c.to}`}
                </Text>
              ))}
            </View>
          ) : null}
        </Card>
      ))}
      {page && page.entries.length < page.total ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="audit-more" kind="secondary" label={tr('admin.audit.more')} disabled={a.busy} onPress={() => load(page.entries.length)} />
        </View>
      ) : null}
      <Hint>{tr('admin.audit.keep')}</Hint>
    </AdminPage>
  );
}
