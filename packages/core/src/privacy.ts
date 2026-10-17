/**
 * Datenschutz (SPEC.md § 10.5, SPEC-v2 § 3.7): Typen der REST-Antworten für Löschanfrage und Datenexport, Texte für die
 * Anzeige. Spiegel von server/clubforge/privacy.py.
 */
import { dateLocale, fmtDay } from './format';
import { type Locale, translate } from './i18n';

export const DELETION_STATUSES = ['open', 'done', 'withdrawn'] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];
export const EXPORT_STATUSES = ['queued', 'running', 'ready', 'failed', 'expired'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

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

/** Stand der Mitgliedschaft in der Admin-Liste. */
export function memberState(r: Pick<AdminDeletionRequest, 'member_status' | 'anonymized_at' | 'anonymize_at'>, locale: Locale = 'de'): string {
  if (r.anonymized_at) return translate(locale, 'admin.deletion.state.anonymized');
  if (r.member_status === 'active') return translate(locale, 'admin.deletion.state.active');
  if (r.anonymize_at) return translate(locale, 'admin.deletion.state.leftFrom', { day: fmtDay(r.anonymize_at, dateLocale(locale)) });
  return translate(locale, 'admin.deletion.state.left');
}
