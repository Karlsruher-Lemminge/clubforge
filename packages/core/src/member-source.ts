/**
 * Mitgliederquelle (SPEC.md § 8.2, F-ADM-03/04): Typen der Admin-API (`/api/v1/admin/member-source`, nur online) und
 * Texte für Bericht und Übersicht. Spiegel von server/clubforge/members_admin.py und member_sync.py.
 */
import { dateLocale, fmtDay, fmtTime } from './format';
import { type Locale, translate } from './i18n';

export type SourceKind = 'none' | 'csv' | 'easyverein' | 'service';
export const RUN_STATUSES = ['queued', 'running', 'ok', 'aborted', 'failed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const CHANGE_OPS = ['new', 'update', 'deactivate', 'reactivate'] as const;
export type ChangeOp = (typeof CHANGE_OPS)[number];
export const CONFLICT_KINDS = ['duplicate_email', 'no_email', 'ambiguous_match', 'admin_missing', 'login_rejected', 'provisioning', 'apply_error', 'account_block'] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];

export const EMAIL_FIELD_SOURCES = ['workspace', 'private', 'company', 'other'] as const;
export type EmailFieldSource = (typeof EMAIL_FIELD_SOURCES)[number];

/** Zeilen „Feldname = Wert“ (Wert optional) für die Zusatzfelder der Quelle. */
export function parseFieldLines(text: string): { field: string; value: string | null }[] {
  return text
    .split('\n')
    .map((line) => {
      const i = line.lastIndexOf('=');
      const field = (i > 0 ? line.slice(0, i) : line).trim();
      const value = i > 0 ? line.slice(i + 1).trim() || null : null;
      return { field, value };
    })
    .filter((x) => x.field);
}

export function emailFieldsFromText(text: string): { field: string; source: EmailFieldSource }[] {
  return parseFieldLines(text).map(({ field, value }) => ({
    field,
    source: (EMAIL_FIELD_SOURCES as readonly string[]).includes(value ?? '') ? (value as EmailFieldSource) : 'other',
  }));
}

export function identityFieldsFromText(text: string): { field: string; provider: string }[] {
  return parseFieldLines(text).flatMap(({ field, value }) => (value && /^[a-z][a-z0-9-]{1,30}$/.test(value) ? [{ field, provider: value }] : []));
}

export interface SourceConfig {
  /** Gruppe bzw. Abteilung der Quelle (Name oder Kürzel) → department.id */
  departments: Record<string, string>;
  easyverein_url?: string;
  workspace_field?: string | null;
  /** Kontaktfelder von easyVerein, die nicht für die Anmeldung zählen */
  skip_fields?: ContactField[];
  /** CSV: Angabe → Überschrift der Datei, leer = keine Spalte */
  csv_columns?: Record<string, string>;
  /** Dienstkonto, das die Liste liefert (Quelle `service`) */
  service_account?: string | null;
  /** Zusatzfelder mit weiteren Adressen (SPEC-anmeldung § 3) */
  email_fields?: { field: string; source: EmailFieldSource }[];
  /** Zusatzfelder mit der Kennung eines Anmeldewegs (Wert = `sub` beim Anbieter) */
  identity_fields?: { field: string; provider: string }[];
  provision_zitadel?: boolean;
  invite_new?: boolean;
  /** Takt des geplanten Abgleichs (Stunden), Standard 24 */
  interval_hours?: 1 | 6 | 24;
  /** Anschriften ins Profilfeld „Adresse“ übernehmen; wirkt nur, wenn der Verein das Feld anbietet */
  import_address?: boolean;
  /** Telefon ebenso, ins Feld „Telefon“ */
  import_phone?: boolean;
  import_birthday?: boolean;
  /** Jahrgang und Geschlecht, nur für Ja/Nein-Fragen von Plugins */
  import_traits?: boolean;
}

export const CONTACT_FIELDS = ['company', 'company_invoice', 'private'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
export const CSV_FIELDS = ['externe_id', 'vorname', 'nachname', 'status', 'eintrittsjahr', 'email', 'email_2', 'abteilungen'] as const;
/** Spalten der Anschrift, zur Wahl nur mit eingeschalteter Übernahme */
export const CSV_ADDRESS_FIELDS = ['strasse', 'hausnummer', 'plz', 'ort', 'land'] as const;
export const CSV_PHONE_FIELDS = ['telefon'] as const;

/** Ein Feld der Quelle, in dem Mailadressen stehen. `only`: Mitglieder ohne Eintrag unter „E-Mail“. */
export interface SourceField {
  key: 'primary' | ContactField | 'custom';
  field: string | null;
  filled: number;
  only: number;
  suggested: boolean;
}

/** Was die Quelle enthält (Lauf mit `inspect`), ohne Personen. */
export interface SourceInspection {
  members: number;
  custom_fields?: number;
  fields: SourceField[];
  groups: { name: string; count: number }[];
  errors?: { line?: number; error: string }[];
}

export interface CsvColumns {
  header: string[];
  columns: Record<string, string>;
  required: string[];
}

export interface AddressCheck {
  state: 'ok' | 'shared' | 'inactive' | 'blocked' | 'unknown';
  email: string;
  members: { id: string; name: string; email: string }[];
}
export const ADDRESS_STATES = ['ok', 'shared', 'inactive', 'blocked', 'unknown'] as const;

export const sourceFieldId = (f: Pick<SourceField, 'key' | 'field'>): string => (f.key === 'custom' ? `custom:${f.field}` : f.key);

/** Felder zur Auswahl: was die Quelle enthält, dazu eingestellte Zusatzfelder, die gerade leer sind. */
export function sourceFields(config: Partial<SourceConfig>, seen: SourceInspection | null): SourceField[] {
  const out = [...(seen?.fields ?? [])];
  for (const name of customFields(config)) {
    if (!out.some((f) => f.key === 'custom' && f.field === name)) out.push({ key: 'custom', field: name, filled: 0, only: 0, suggested: false });
  }
  return out;
}

function customFields(config: Partial<SourceConfig>): string[] {
  return [...(config.workspace_field ? [config.workspace_field] : []), ...(config.email_fields ?? []).map((f) => f.field)];
}

/** Angehakte Felder: die gespeicherte Auswahl, vor der ersten Übernahme zusätzlich die Vorschläge des Servers. */
export function chosenFields(config: Partial<SourceConfig>, fields: SourceField[], first: boolean): Set<string> {
  const custom = customFields(config);
  const skip = config.skip_fields ?? [];
  return new Set(
    fields
      .filter((f) => (f.key === 'custom' ? custom.includes(f.field ?? '') || (first && f.suggested) : f.key === 'primary' || !skip.includes(f.key)))
      .map(sourceFieldId),
  );
}

/** Gespeichertes in seiner Reihenfolge, Neues dahinter */
function savedFirst<T>(list: T[], saved: string[], key: (x: T) => string): T[] {
  const at = (x: T) => (saved.includes(key(x)) ? saved.indexOf(key(x)) : saved.length);
  return [...list].sort((a, b) => at(a) - at(b));
}

/** Auswahl → Konfiguration. Die Art eines schon eingestellten Zusatzfelds bleibt, denn „Link per Mail“ lässt Arten zu,
 * und auch die Reihenfolge: Eine andere gälte als Änderung und schaltete den täglichen Abgleich ab. */
export function fieldConfig(config: Partial<SourceConfig>, fields: SourceField[], chosen: ReadonlySet<string>): Pick<SourceConfig, 'workspace_field' | 'email_fields' | 'skip_fields'> {
  const known = new Map((config.email_fields ?? []).map((f) => [f.field, f.source]));
  const custom = savedFirst(fields.filter((f) => f.key === 'custom' && chosen.has(sourceFieldId(f))), [...known.keys()], (f) => f.field ?? '');
  const workspace = config.workspace_field && custom.some((f) => f.field === config.workspace_field) ? config.workspace_field : null;
  return {
    workspace_field: workspace,
    email_fields: custom
      .filter((f) => f.field !== workspace)
      .map((f) => ({ field: f.field ?? '', source: known.get(f.field ?? '') ?? (/workspace/i.test(f.field ?? '') ? 'workspace' : 'other') })),
    // Ein Feld, das gerade niemand ausgefüllt hat, steht nicht zur Wahl: seine Einstellung bleibt
    skip_fields: savedFirst(CONTACT_FIELDS.filter((k) => (fields.some((f) => f.key === k) ? !chosen.has(k) : (config.skip_fields ?? []).includes(k))), config.skip_fields ?? [], (k) => k),
  };
}

/** Gruppen der Quelle mit ihrer Abteilung: gespeichert, sonst bei gleichem Namen vorgeschlagen. Zuordnungen zu Kürzeln
 * oder früheren Gruppen bleiben sichtbar (`count` null), sonst wirkten sie unbemerkt weiter. */
export function groupMapping(
  config: Partial<SourceConfig>,
  seen: SourceInspection | null,
  departments: { id: string; name: string }[],
): { name: string; count: number | null; department: string | null }[] {
  const saved = new Map(Object.entries(config.departments ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const byName = new Map(departments.map((d) => [d.name.trim().toLowerCase(), d.id]));
  const groups = seen?.groups ?? [];
  const names = new Set(groups.map((g) => g.name.toLowerCase()));
  return [
    ...groups.map((g) => ({ name: g.name, count: g.count, department: saved.get(g.name.toLowerCase()) ?? byName.get(g.name.toLowerCase()) ?? null })),
    ...Object.entries(config.departments ?? {})
      .filter(([k]) => !names.has(k.trim().toLowerCase()))
      .map(([k, v]) => ({ name: k, count: null, department: v })),
  ];
}

export interface SyncStats {
  /** Aktive Mitglieder nach dem Lauf, davon mit eigener Adresse */
  active_after?: number;
  can_login?: number;
  records?: number;
  new?: number;
  updated?: number;
  deactivated?: number;
  reactivated?: number;
  unchanged?: number;
  conflicts?: number;
  skipped_inactive?: number;
  /** Personen mit selbst gelöschtem App-Konto, die der Lauf nicht anlegt */
  suppressed?: number;
  /** Verfallene Sperreinträge: Person fehlt seit 30 Tagen in der Quelle */
  blocks_expired?: number;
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
  source: 'csv' | 'easyverein' | 'service';
  dry_run: boolean;
  trigger: 'schedule' | 'manual' | 'service' | 'inspect';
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
  /** Ergebnis der letzten Ermittlung zu Quelle und Zugang */
  inspected: SourceInspection | null;
  services: { id: string; name: string }[];
  delivered_at: string | null;
  applied_at: string | null;
  access: { active: number; seen: number; no_email: number };
  departments: { id: string; name: string }[];
}

export interface SyncConflict {
  id: string;
  kind: ConflictKind;
  email: string | null;
  zitadel_sub: string | null;
  detail: string | null;
  /** Bei geteilten Adressen: womit die Person trotzdem hineinkommt (Server ab 0.8.14) */
  members: { id: string; name: string; status: string; login_email?: string | null; linked?: boolean }[];
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
  resolution: string | null;
  resolvable: boolean;
}

/** Festgelegt, wer eine Adresse benutzt, die mehrere Mitglieder haben. */
export interface AddressOwner {
  email: string;
  member: { id: string; name: string };
  others: string[];
}

export function memberGetsIn(m: SyncConflict['members'][number]): boolean {
  return !!m.login_email || !!m.linked;
}

const TODO_ORDER: ConflictKind[] = ['login_rejected', 'duplicate_email', 'ambiguous_match', 'admin_missing', 'account_block', 'provisioning', 'apply_error'];

/** Offene Aufgaben nach Problem; geteilte Adressen, die niemanden aussperren, stehen hinten. Fehlende Adressen kommen als
 * Zahl vom Server (`access.no_email`) und stehen deshalb nicht dabei. */
export function conflictGroups(conflicts: SyncConflict[]): { kind: ConflictKind; items: SyncConflict[] }[] {
  const urgent = (c: SyncConflict) => c.kind !== 'duplicate_email' || !c.members.every(memberGetsIn);
  return TODO_ORDER.map((kind) => {
    const items = conflicts.filter((c) => c.kind === kind && !c.resolved_at);
    return { kind, items: [...items.filter(urgent), ...items.filter((c) => !urgent(c))] };
  }).filter((g) => g.items.length);
}

/** Wie viele Mitglieder gerade nicht hineinkommen: ohne Adresse oder nur mit einer geteilten. */
export function lockedOut(conflicts: SyncConflict[], noEmail: number): number {
  const ids = new Set(conflicts.filter((c) => c.kind === 'duplicate_email' && !c.resolved_at).flatMap((c) => c.members.filter((m) => m.status === 'active' && !memberGetsIn(m)).map((m) => m.id)));
  return ids.size + noEmail;
}

/** Felder im Bericht eines Abgleichs (`admin.ms.field.*`); unbekannte zeigt die App mit ihrem Namen. */
export const CHANGE_FIELDS = ['first_name', 'last_name', 'joined_year', 'emails', 'departments', 'external_id', 'status'] as const;

/** Ein Wert aus dem Bericht als Text: Listen mit Komma, leer als Gedankenstrich. */
export function fmtReportValue(v: unknown, locale: Locale = 'de'): string {
  if (v === null || v === undefined || v === '') return '–';
  if (Array.isArray(v)) return v.length ? v.map((x) => fmtReportValue(x, locale)).join(', ') : '–';
  if (v === 'active' || v === 'inactive') return translate(locale, `admin.ms.value.${v}`);
  return String(v);
}

/** Kurzfassung eines Laufs für Listen: „3 neu, 1 geändert, 2 Konflikte“. */
export function runSummary(s: SyncStats, locale: Locale = 'de'): string {
  const parts: string[] = [];
  for (const [n, key] of [[s.new, 'new'], [s.updated, 'updated'], [s.deactivated, 'deactivated'], [s.reactivated, 'reactivated'], [s.conflicts, 'conflicts']] as const) {
    if (n) parts.push(translate(locale, `admin.ms.stat.${key}`, { count: n }));
  }
  if (!parts.length) return s.records === undefined ? '' : translate(locale, 'admin.ms.stat.none');
  return parts.join(', ');
}

/** Kurzstand für die Admin-Übersicht: Quelle, letzter übernommener Abgleich (Probeläufe zählen nicht), offene Konflikte. */
export function sourceStatus(s: Pick<SourceState, 'kind' | 'enabled' | 'config' | 'runs' | 'open_conflicts'> & Partial<Pick<SourceState, 'services'>>, locale: Locale = 'de'): string {
  if (s.kind === 'none') return translate(locale, 'admin.home.sourceNone');
  // Ohne Angabe gilt der Standard des Servers (`SourceConfig.interval_hours`)
  const interval = translate(locale, `admin.ms.interval${s.config.interval_hours ?? 24}`);
  const parts = [s.kind === 'service'
    ? translate(locale, s.enabled ? 'admin.home.sourceServiceOn' : 'admin.home.sourceServiceOff', { name: s.services?.find((x) => x.id === s.config.service_account)?.name ?? translate(locale, 'admin.ms.service') })
    : translate(locale, s.kind === 'csv' ? 'admin.home.sourceCsv' : s.enabled ? 'admin.home.sourceEasyOn' : 'admin.home.sourceEasyOff', { interval })];
  const last = s.runs.find((r) => !r.dry_run && r.status !== 'queued' && r.status !== 'running');
  const at = last && (last.finished_at ?? last.created_at);
  if (!last || !at) parts.push(translate(locale, 'admin.home.sourceNoRun'));
  else {
    const dl = dateLocale(locale);
    const when = { day: fmtDay(at, dl), time: fmtTime(at, dl) };
    parts.push(last.status === 'ok' ? translate(locale, 'admin.home.sourceWhen', when) : translate(locale, 'admin.home.sourceWhenStatus', { ...when, status: translate(locale, `admin.ms.runStatus.${last.status}`) }));
  }
  if (s.open_conflicts) parts.push(translate(locale, 'admin.home.sourceConflicts', { count: s.open_conflicts }));
  return parts.join(' · ');
}
