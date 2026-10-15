/**
 * Datenschutz (SPEC.md § 10.5, SPEC-v2 § 3.7): Typen der REST-Antworten für Löschanfrage und Datenexport, Texte für die
 * Anzeige. Spiegel von server/clubforge/privacy.py.
 */

export type DeletionStatus = 'open' | 'done' | 'withdrawn';
export type ExportStatus = 'queued' | 'running' | 'ready' | 'failed' | 'expired';

export interface DeletionRequest {
  id: string;
  erase_messages: boolean;
  note: string | null;
  status: DeletionStatus;
  created_at: string;
  done_at: string | null;
  admin_note: string | null;
}

/** Sicht der Vereins-Admins: dazu Person, Status der Mitgliedschaft und wann anonymisiert wird. */
export interface AdminDeletionRequest extends DeletionRequest {
  member_id: string;
  name: string;
  display_name: string;
  member_status: 'active' | 'inactive' | 'blocked';
  external_id: string | null;
  deactivated_at: string | null;
  anonymized_at: string | null;
  anonymize_at: string | null;
}

export interface ExportJob {
  id: string;
  status: ExportStatus;
  size: number | null;
  created_at: string;
  finished_at: string | null;
  expires_at: string | null;
  /** Signierter Link ohne Anmeldung, nur solange bereit (48 Stunden). */
  download_url: string | null;
}

export const DELETION_STATUS: Record<DeletionStatus, string> = { open: 'offen', done: 'erledigt', withdrawn: 'zurückgezogen' };

export const EXPORT_STATUS: Record<ExportStatus, string> = {
  queued: 'wird erstellt',
  running: 'wird erstellt',
  ready: 'bereit',
  failed: 'fehlgeschlagen',
  expired: 'abgelaufen',
};

/** Größe für Menschen: „850 B“, „12 KB“, „3,4 MB“. */
export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '–';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

/** Stand der Mitgliedschaft in der Admin-Liste. */
export function memberState(r: Pick<AdminDeletionRequest, 'member_status' | 'anonymized_at' | 'anonymize_at'>, fmtDate: (iso: string) => string): string {
  if (r.anonymized_at) return 'anonymisiert';
  if (r.member_status === 'active') return 'noch Mitglied';
  return r.anonymize_at ? `ausgetreten, anonymisiert ab ${fmtDate(r.anonymize_at)}` : 'ausgetreten';
}
