/**
 * Mitgliederquelle (SPEC.md § 8.2, F-ADM-03/04): Typen der Admin-API (`/api/v1/admin/member-source`, nur online) und
 * Texte für Bericht und Konflikte. Spiegel von server/clubforge/members_admin.py und member_sync.py.
 */
import { fmtDay, fmtTime } from './format';

export type SourceKind = 'none' | 'csv' | 'easyverein';
export type RunStatus = 'queued' | 'running' | 'ok' | 'aborted' | 'failed';
export type ChangeOp = 'new' | 'update' | 'deactivate' | 'reactivate';
export type ConflictKind = 'duplicate_email' | 'no_email' | 'ambiguous_match' | 'admin_missing' | 'login_rejected' | 'provisioning' | 'apply_error';

export interface SourceConfig {
  /** Gruppe bzw. Abteilung der Quelle (Name oder Kürzel) → department.id */
  departments: Record<string, string>;
  easyverein_url?: string;
  workspace_field?: string | null;
  provision_zitadel?: boolean;
  invite_new?: boolean;
}

export interface SyncStats {
  records?: number;
  new?: number;
  updated?: number;
  deactivated?: number;
  reactivated?: number;
  unchanged?: number;
  conflicts?: number;
  skipped_inactive?: number;
  active_before?: number;
  deactivate_limit?: number;
  would_abort?: boolean;
  new_conflicts?: number;
  provisioning_errors?: number;
}

export interface SyncChange {
  op: ChangeOp;
  member_id: string;
  name: string;
  external_id: string | null;
  fields: Record<string, [unknown, unknown]>;
}

export interface SyncReport {
  changes?: SyncChange[];
  changes_truncated?: number;
  conflicts?: { kind: ConflictKind; key: string; email: string | null; detail: string }[];
  unmapped_groups?: string[];
  errors?: { line?: number; error: string }[];
  warnings?: { line?: number; external_id?: string; warning: string }[];
  provisioning?: { created: number; linked: number; email_updated: number; locked: number; unlocked: number; invited: number; errors: { name: string; error: string }[]; warnings: string[] };
}

export interface SyncRun {
  id: string;
  source: 'csv' | 'easyverein';
  dry_run: boolean;
  trigger: 'schedule' | 'manual';
  status: RunStatus;
  stats: SyncStats;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  can_apply: boolean;
  report?: SyncReport;
}

export interface SourceState {
  kind: SourceKind;
  enabled: boolean;
  config: Partial<SourceConfig>;
  has_token: boolean;
  token_set_at: string | null;
  token_refreshed_at: string | null;
  config_changed_at: string | null;
  can_enable: boolean;
  runs: SyncRun[];
  open_conflicts: number;
  departments: { id: string; name: string }[];
}

export interface SyncConflict {
  id: string;
  kind: ConflictKind;
  email: string | null;
  zitadel_sub: string | null;
  detail: string | null;
  members: { id: string; name: string; status: string }[];
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
  resolution: string | null;
  resolvable: boolean;
}

export const RUN_STATUS: Record<RunStatus, string> = {
  queued: 'wartet',
  running: 'läuft',
  ok: 'fertig',
  aborted: 'abgebrochen',
  failed: 'fehlgeschlagen',
};

export const CHANGE_OP: Record<ChangeOp, string> = { new: 'neu', update: 'geändert', deactivate: 'deaktiviert', reactivate: 'reaktiviert' };

export const CONFLICT_KIND: Record<ConflictKind, string> = {
  duplicate_email: 'Adresse mehrfach vergeben',
  no_email: 'Ohne E-Mail-Adresse',
  ambiguous_match: 'Zuordnung nicht eindeutig',
  admin_missing: 'Vereins-Admin nicht in der Quelle',
  login_rejected: 'Anmeldung abgelehnt',
  provisioning: 'Fehler bei der Anmeldung (Zitadel)',
  apply_error: 'Nicht übernommen (Fehler)',
};

export const LOGIN_REJECTION: Record<string, string> = {
  not_member: 'kein aktives Mitglied mit dieser Adresse',
  member_conflict: 'Adresse passt auf mehrere Mitglieder',
};

export const CHANGE_FIELD: Record<string, string> = {
  first_name: 'Vorname',
  last_name: 'Nachname',
  joined_year: 'Eintrittsjahr',
  emails: 'E-Mail',
  departments: 'Abteilungen',
  external_id: 'Externe ID',
  status: 'Status',
};

/** Ein Wert aus dem Bericht als Text: Listen mit Komma, leer als Gedankenstrich. */
export function fmtReportValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '–';
  if (Array.isArray(v)) return v.length ? v.map(fmtReportValue).join(', ') : '–';
  if (v === 'active') return 'aktiv';
  if (v === 'inactive') return 'ausgetreten';
  return String(v);
}

/** Kurzfassung eines Laufs für Listen: „3 neu, 1 geändert, 2 Konflikte“. */
export function runSummary(s: SyncStats): string {
  const parts: string[] = [];
  const add = (n: number | undefined, one: string, many = one) => {
    if (n) parts.push(`${n} ${n === 1 ? one : many}`);
  };
  add(s.new, 'neu');
  add(s.updated, 'geändert');
  add(s.deactivated, 'deaktiviert');
  add(s.reactivated, 'reaktiviert');
  add(s.conflicts, 'Konflikt', 'Konflikte');
  if (!parts.length) return s.records === undefined ? '' : 'keine Änderungen';
  return parts.join(', ');
}

/** Kurzstand für die Admin-Übersicht: Quelle, letzter übernommener Abgleich (Probeläufe zählen nicht), offene Konflikte. */
export function sourceStatus(s: Pick<SourceState, 'kind' | 'enabled' | 'runs' | 'open_conflicts'>): string {
  if (s.kind === 'none') return 'Nicht eingerichtet: Mitglieder werden von Hand angelegt';
  const parts = [s.kind === 'csv' ? 'CSV-Datei' : `easyVerein, ${s.enabled ? 'stündlich' : 'nicht eingeschaltet'}`];
  const last = s.runs.find((r) => !r.dry_run && r.status !== 'queued' && r.status !== 'running');
  const at = last && (last.finished_at ?? last.created_at);
  if (!last || !at) parts.push('noch kein Abgleich');
  else parts.push(`letzter Abgleich ${fmtDay(at)}, ${fmtTime(at)} Uhr${last.status === 'ok' ? '' : ` (${RUN_STATUS[last.status]})`}`);
  if (s.open_conflicts) parts.push(`${s.open_conflicts} ${s.open_conflicts === 1 ? 'offener Konflikt' : 'offene Konflikte'}`);
  return parts.join(' · ');
}
