/**
 * Verwaltung › Protokoll (F-ADM-09): wer hat wann was geändert, mit Stand vorher und nachher. Kommt nur online vom
 * Server (nicht im Sync); Filter nach Bereich und Zeitraum, neueste zuerst. Einträge bleiben 2 Jahre.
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

const AREA: Record<string, string> = {
  config: 'Einstellungen',
  member: 'Mitglieder',
  department: 'Abteilungen',
  club_role: 'Rollen',
  place: 'Orte',
  search: 'Suche',
  asset: 'Logos',
  maintenance: 'Wartung',
  notice: 'Hinweise',
  report: 'Meldungen',
  sanction: 'Maßnahmen',
  rules: 'Verhaltensregeln',
  deletion_request: 'Löschanfragen',
  gcal: 'Google-Kalender',
  identity_override: 'Anmeldungen zuordnen',
  integration: 'Integrationen',
  member_source: 'Mitgliederquelle',
  participants: 'Teilnehmerlisten',
};
const ACTION: Record<string, string> = {
  'config.set': 'Einstellung gespeichert',
  'config.unset': 'Einstellung zurückgesetzt',
  'member.set_roles': 'Rollen geändert',
  'member.set_club_admin': 'Vereins-Admin geändert',
  'member.end_sessions': 'Sitzungen beendet',
  'member.set_app_access': 'App-Zugang geändert',
  'department.create': 'Abteilung angelegt',
  'department.update': 'Abteilung umbenannt',
  'department.sort': 'Abteilungen sortiert',
  'club_role.create': 'Rolle angelegt',
  'club_role.update': 'Rolle geändert',
  'club_role.delete': 'Rolle gelöscht',
  'place.create': 'Ort angelegt',
  'place.update': 'Ort geändert',
  'place.delete': 'Ort gelöscht',
  'place.archive': 'Ort archiviert',
  'search.reindex': 'Neuindizierung beauftragt',
  'search.reindexed': 'Suche neu indiziert',
  'asset.upload': 'Bild hochgeladen',
  'maintenance.create': 'Wartung angekündigt',
  'maintenance.update': 'Wartung geändert',
  'maintenance.cancel': 'Wartung abgesagt',
  'maintenance.close': 'Wartung beendet',
  'notice.set': 'Hinweis gesetzt',
  'notice.remove': 'Hinweis entfernt',
  'report.decide': 'Meldung entschieden',
  'sanction.lift': 'Maßnahme aufgehoben',
  'rules.update': 'Verhaltensregeln geändert',
  'rules.accept': 'Verhaltensregeln bestätigt',
  'report.create': 'Inhalt gemeldet',
  'deletion_request.create': 'Löschanfrage gestellt',
  'deletion_request.update': 'Löschanfrage bearbeitet',
  'deletion_request.done': 'Löschanfrage erledigt',
  'deletion_request.withdraw': 'Löschanfrage zurückgezogen',
  'gcal.config': 'Google-Kalender eingestellt',
  'gcal.purge': 'Aus Google-Kalender entfernt',
  'gcal.resync': 'Google-Kalender neu abgeglichen',
  'gcal.target.set': 'Kalender zugeordnet',
  'gcal.target.delete': 'Kalender-Zuordnung entfernt',
  'identity_override.set': 'Anmeldung zugeordnet',
  'integration.account.create': 'Dienstkonto angelegt',
  'integration.account.update': 'Dienstkonto geändert',
  'integration.account.delete': 'Dienstkonto gelöscht',
  'integration.token.create': 'Token erzeugt',
  'integration.token.revoke': 'Token widerrufen',
  'integration.webhook.create': 'Webhook angelegt',
  'integration.webhook.update': 'Webhook geändert',
  'integration.webhook.delete': 'Webhook gelöscht',
  'integration.ext.put': 'Erweiterungsdaten geschrieben',
  'integration.ext.delete': 'Erweiterungsdaten gelöscht',
  'integration.namespace.delete': 'Erweiterungsdaten einer Integration gelöscht',
  'integration.notify': 'Hinweis einer Integration verschickt',
  'member_source.enable': 'Mitgliederquelle eingerichtet',
  'member_source.update': 'Mitgliederquelle geändert',
  'member_source.run': 'Abgleich mit der Mitgliederquelle',
  'participants.export': 'Teilnehmerliste exportiert',
};
const SPANS = { d7: 7, d30: 30, y1: 365, all: 0 } as const;
type Span = keyof typeof SPANS;
const PAGE = 50;

/** Feldnamen aus `before`/`after` (Server: club_admin.py, moderation.py) */
const FIELD: Record<string, string> = {
  name: 'Name',
  description: 'Beschreibung',
  show_in_profile: 'im Profil zeigen',
  may_send_important: 'darf „Wichtig“ senden',
  address: 'Adresse',
  lat: 'Breitengrad',
  lon: 'Längengrad',
  archived_at: 'archiviert',
  admin: 'Vereins-Admin',
  blocked: 'gesperrt',
  reason: 'Grund',
  sessions: 'beendete Sitzungen',
  members: 'Personen mit der Rolle',
  status: 'Status',
  outcome: 'Ergebnis',
  removed: 'Inhalt entfernt',
  measures: 'Maßnahmen',
  reports: 'Meldungen',
  sanctions: 'Sanktionen',
  type: 'Dateityp',
  size: 'Größe',
  scopes: 'Rechte',
  url: 'Adresse',
  events: 'Ereignisse',
  active: 'aktiv',
  kind: 'Art',
  calendar_id: 'Kalender',
};
/** Zustände von Meldungen */
const VALUE: Record<string, string> = {
  open: 'offen',
  escalated: 'eskaliert',
  actioned: 'bestätigt',
  dismissed: 'verworfen',
  no_violation: 'kein Verstoß',
  violation: 'Verstoß',
  removed: 'entfernt',
};
const HIDDEN = new Set(['sha256']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function auditValue(v: string, tr: Tr): string {
  return tr(`admin.audit.value.${v}`, undefined, VALUE[v] ?? v);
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
    .map((k) => ({ key: k, label: tr(`admin.audit.field.${k}`, undefined, FIELD[k] ?? k), from: show(b[k], k, tr, locale), to: show(a[k], k, tr, locale) }));
}

function actionLabel(action: string, tr: Tr): string {
  return tr(`admin.audit.action.${action.replaceAll('.', '_')}`, undefined, ACTION[action] ?? action);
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
          <Chip key={x} testID={`audit-area-${x}`} label={tr(`admin.audit.area.${x}`, undefined, AREA[x] ?? x)} selected={area === x} onPress={() => setArea(area === x ? '' : x)} />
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
