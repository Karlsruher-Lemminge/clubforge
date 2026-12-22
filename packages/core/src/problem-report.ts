/**
 * „Fehler melden“ (Entwurf Diagnose § 3.3): Der Bericht entsteht als ein Objekt, das die Person vor dem Senden Zeile für
 * Zeile sieht (`reportRows`) und das genau so an `POST /api/v1/problem-reports` geht. Leere Angaben fehlen im Objekt,
 * damit Anzeige und Nutzlast dieselben Felder haben. Außer dem Freitext enthält es nur Codes, Zahlen und Versionen.
 */
import { COMMAND_NAMES, ERROR_CODES } from './diag-events';
import type { CrashEntry } from './diag-log';

export const REPORT_NOTE_MAX = 2000;
export const REPORT_FAILED_MAX = 10;

export interface ProblemReport {
  /** UUIDv7, auf dem Gerät erzeugt; daraus folgt die Kennung. */
  id: string;
  note?: string;
  app: { version: string; build?: string; platform: string; os?: string; locale: string };
  server?: { version?: string; modules: string[] };
  sync?: {
    connected: boolean;
    first_sync_done: boolean;
    last_synced_at?: string;
    download_error?: string;
    upload_error?: string;
    /** `unknown`: Die lokale Datenbank hat nicht geantwortet, dann ist `db_error` gesetzt. */
    pending: number | 'unknown';
    oldest_pending?: string;
    oldest_pending_min?: number;
    db_error?: true;
    failed?: { command: string; code: string; at: string }[];
  };
  crash?: CrashEntry;
  log?: string[];
}

export interface ReportSource {
  id: string;
  app: { version: string; build?: string | null; platform: string; os?: string | null; locale: string };
  /** Aus dem Manifest des Vereins; fehlt vor dem Verbinden. */
  server?: { version?: string | null; modules: readonly string[] } | null;
  sync?: {
    connected: boolean;
    first_sync_done: boolean;
    last_synced_at?: Date | null;
    download_error?: string | null;
    upload_error?: string | null;
    /** `pending_command`, älteste zuerst; `null`, wenn die lokale Datenbank nicht antwortet */
    pending: { name: string; created_at: string }[] | null;
    /** abgelehnte `command_result`, neueste zuerst; `null` wie oben */
    failed: { name: string; code: string | null; created_at: string }[] | null;
  } | null;
  crash?: CrashEntry | null;
  log: string[];
  now: number;
}

const known = (set: ReadonlySet<string>, v: string | null | undefined) => (v && set.has(v) ? v : 'other');
/** Nur Zeichen, die in Versionen und Kennungen vorkommen; alles andere fällt weg (der Server prüft dasselbe). */
const plain = (v: string | null | undefined) => (v ?? '').replace(/[^A-Za-z0-9_.+() -]/g, '').slice(0, 60).trim();
const iso = (v: string) => (Number.isNaN(Date.parse(v)) ? undefined : new Date(v).toISOString());

export function buildReport(s: ReportSource): ProblemReport {
  const oldest = s.sync?.pending?.[0];
  const oldestAt = oldest ? Date.parse(oldest.created_at) : NaN;
  const report: ProblemReport = {
    id: s.id,
    app: {
      version: plain(s.app.version),
      build: plain(s.app.build) || undefined,
      platform: plain(s.app.platform),
      os: plain(s.app.os) || undefined,
      locale: s.app.locale,
    },
    server: s.server
      ? { version: plain(s.server.version) || undefined, modules: s.server.modules.filter((m) => /^[a-z_]{1,40}$/.test(m)).sort() }
      : undefined,
    sync: s.sync
      ? {
          connected: s.sync.connected,
          first_sync_done: s.sync.first_sync_done,
          last_synced_at: s.sync.last_synced_at?.toISOString(),
          download_error: s.sync.download_error ?? undefined,
          upload_error: s.sync.upload_error ?? undefined,
          pending: s.sync.pending?.length ?? 'unknown',
          oldest_pending: oldest ? known(COMMAND_NAMES, oldest.name) : undefined,
          oldest_pending_min: Number.isNaN(oldestAt) ? undefined : Math.max(0, Math.round((s.now - oldestAt) / 60_000)),
          db_error: s.sync.pending && s.sync.failed ? undefined : true,
          failed: s.sync.failed?.slice(0, REPORT_FAILED_MAX).map((f) => ({
            command: known(COMMAND_NAMES, f.name),
            code: /^\d{3}$/.test(f.code ?? '') ? f.code! : known(ERROR_CODES, f.code),
            at: iso(f.created_at) ?? new Date(0).toISOString(),
          })),
        }
      : undefined,
    crash: s.crash ?? undefined,
    log: s.log,
  };
  // `undefined` und leere Listen fallen weg: Was nicht zu sehen ist, wird auch nicht gesendet
  return prune(report) as ProblemReport;
}

/** Antwort der lokalen Datenbank oder `null`: Hängt oder wirft sie, ist sie womöglich gerade der Grund für den Bericht. */
export async function orNull<T>(ask: () => Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([ask(), new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)))]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(prune);
  if (typeof v !== 'object' || v === null) return v;
  return Object.fromEntries(
    Object.entries(v)
      .map(([k, x]) => [k, prune(x)] as const)
      .filter(([, x]) => x !== undefined && x !== null && !(Array.isArray(x) && !x.length)),
  );
}

/** Was gesendet wird: Bericht mit Freitext, auf Wunsch ohne Protokoll (dazu gehört auch der Absturz-Eintrag). */
export function finishReport(r: ProblemReport, note: string, withLog: boolean): ProblemReport {
  const { log, crash, note: _old, ...rest } = r;
  const text = note.trim().slice(0, REPORT_NOTE_MAX);
  return { ...rest, ...(text ? { note: text } : {}), ...(withLog && crash ? { crash } : {}), ...(withLog && log ? { log } : {}) };
}

/**
 * Kennung für den nächsten Versuch: Ein Bericht, dessen Antwort verloren ging, behält sie und legt nichts doppelt an. Hat
 * die Person ihn seitdem geändert, ist es ein neuer; mit der alten Kennung bliebe beim Verein die alte Fassung stehen.
 */
export function identify(draft: ProblemReport, tried: readonly ProblemReport[], fresh: string): ProblemReport {
  const content = (r: ProblemReport) => JSON.stringify({ ...r, id: '' });
  return { ...draft, id: tried.find((r) => content(r) === content(draft))?.id ?? fresh };
}

export interface ReportRow {
  /** Pfad im Bericht, z. B. `sync.failed.0.code` */
  path: string;
  value: string | number | boolean;
}

/** Jeder Wert des Berichts als Zeile, ohne Auswahl: Kommt ein Feld dazu, steht es auch in der Anzeige. */
export function reportRows(r: ProblemReport): ReportRow[] {
  const out: ReportRow[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
    else out.push({ path, value: v as ReportRow['value'] });
  };
  walk(r, '');
  return out;
}

/** Katalog-Schlüssel der Beschriftung: Pfad ohne Listenplätze (`diag.field.sync.failed.code`). */
export const reportLabelKey = (path: string): string => `diag.field.${path.replace(/\.\d+(?=\.|$)/g, '')}`;

/** Kennung zum Weitersagen, gleiche Formel wie `report_ref` in server/clubforge/diagnose.py. */
export function reportRef(id: string): string {
  const tail = id.replace(/-/g, '').slice(-8).toUpperCase();
  return `${tail.slice(0, 4)}-${tail.slice(4)}`;
}

const rowLines = (rows: ReportRow[]) => rows.map((r) => `${r.path}: ${r.value}`);

/** Zum Teilen oder Kopieren ohne Netz: derselbe Inhalt als Text. */
export function reportText(r: ProblemReport): string {
  return [`clubforge ${reportRef(r.id)}`, ...rowLines(reportRows(r))].join('\n');
}

/**
 * „Für GitHub kopieren“ (Verwaltung › Fehlerberichte): ohne Person, Freitext und Vereinsadresse. Freitext kann alles
 * enthalten und fällt deshalb ganz weg; die Kennung führt im Verein zum Original.
 */
export function githubText(id: string, data: Omit<ProblemReport, 'id' | 'note'>): string {
  const { app, server, sync, crash, log } = data;
  const rows = rowLines(reportRows({ app, server, sync } as ProblemReport).filter((r) => r.value !== undefined && r.value !== null));
  const block = (title: string, lines: string[]) => (lines.length ? [`### ${title}`, '```', ...lines, '```', ''] : []);
  return [
    `**clubforge problem report ${reportRef(id)}**`,
    '',
    ...block('State', rows),
    ...block('Crash', crash ? [`${crash.at} ${crash.kind} ${crash.type}${crash.code ? ` ${crash.code}` : ''}`, ...(crash.stack ?? [])] : []),
    ...block('Log', log ?? []),
  ].join('\n').trimEnd();
}

/** Hauptversion des Betriebssystems aus `Platform.Version` bzw. `Release` („27.2“ → 27). */
export function osMajor(version: string | number | null | undefined): number | null {
  const n = parseInt(String(version ?? ''), 10);
  return n > 0 && n < 1000 ? n : null;
}

/** Browser mit Hauptversion aus dem User-Agent, sonst `null`; die ganze Kennung kommt nie in den Bericht. */
export function browserName(ua: string): string | null {
  for (const [name, re] of [
    ['Edge', /\bEdgA?\/(\d{1,3})/],
    ['Firefox', /\b(?:Firefox|FxiOS)\/(\d{1,3})/],
    ['Chrome', /\b(?:Chrome|CriOS)\/(\d{1,3})/],
    ['Safari', /\bVersion\/(\d{1,3})[\d.]* (?:Mobile\/\w+ )?Safari\//],
  ] as const) {
    const m = re.exec(ua);
    if (m) return `${name} ${m[1]}`;
  }
  return null;
}
