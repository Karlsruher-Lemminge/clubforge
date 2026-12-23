/**
 * Melden und Moderation (SPEC.md F-CHAT-08): Gründe, Ergebnisse und IDs wie auf dem Server (`clubforge/moderation.py`).
 * Warteschlange und Prüfansicht laufen online über REST; hier stehen nur die gemeinsamen Texte und Regeln.
 */
import { type Locale, translate } from './i18n';
import { stableId } from './ids';

export type ReportReason = 'insult' | 'hate' | 'threat' | 'sexual' | 'personal_data' | 'spam' | 'other';
export type ReportTargetType = 'message' | 'member_profile' | 'news_post' | 'attachment';
export type ReportOutcome = 'removed' | 'violation' | 'no_violation';

/** AK2: Reihenfolge wie im Dialog; Beschriftung `moderation.reason.*` im Katalog */
export const REPORT_REASONS: ReportReason[] = ['insult', 'hate', 'threat', 'sexual', 'personal_data', 'spam', 'other'];

export const REPORT_COMMENT_MAX = 500;

/** Ergebnis von `report.create` für den Melde-Dialog und den Hinweis nach dem Senden aus der Warteschlange. */
export type ReportResult = { kind: 'thanks' } | { kind: 'duplicate' } | { kind: 'noReviewer' } | { kind: 'rejected'; text: string };

const REPORT_REJECTION: Record<string, string> = { report_limit: 'limit', not_found: 'notFound', forbidden: 'forbidden' };

/** Aus einer Zeile von `command_result`: Ein Duplikat meldet der Server als Erfolg (`duplicate`), ebenso eine Meldung, über die gerade niemand außer der gemeldeten Person entscheiden könnte (`no_reviewer`). */
export function reportResult(row: { ok: number; code: string | null; detail: string | null; result: string | null }, locale: Locale = 'de'): ReportResult {
  if (row.ok) {
    const res = row.result ? (JSON.parse(row.result) as { duplicate?: boolean; no_reviewer?: boolean } | null) : null;
    if (res?.duplicate) return { kind: 'duplicate' };
    return { kind: res?.no_reviewer ? 'noReviewer' : 'thanks' };
  }
  const code = row.code ?? '';
  const known = REPORT_REJECTION[code];
  if (known) return { kind: 'rejected', text: translate(locale, `moderation.reject.${known}`) };
  // Unbekannte Codes: Text des Servers (schon in der Sprache der Anfrage), leer bleibt leer
  return { kind: 'rejected', text: (/^\d+$/.test(code) ? null : row.detail) ?? translate(locale, 'moderation.reject.failed') };
}
export const MUTE_DAYS = [1, 7, 30] as const;

/** Eine Meldung je Person und Inhalt (AK9), wie `moderation.report_id`. */
export const reportId = (targetType: string, targetId: string, reporterId: string): string => stableId('report', targetType, targetId, reporterId);

export const rulesAcceptanceId = (memberId: string, version: number): string => stableId('rules_acceptance', memberId, String(version));

/** Offen, aber niemand außer der gemeldeten Person könnte entscheiden (`report.decidable`, NULL = noch nicht beim Server). */
export const reportWithoutReviewer = (status: string, decidable?: number | null): boolean => decidable === 0 && (status === 'open' || status === 'escalated');

/** Status einer eigenen Meldung als Text (Profil → Meine Meldungen, Melde-Dialog). */
export function reportStatusText(status: string, outcome: string | null, locale: Locale = 'de', decidable?: number | null): string {
  if (reportWithoutReviewer(status, decidable)) return translate(locale, 'moderation.noReviewer.status');
  if (outcome === 'removed' || outcome === 'violation' || outcome === 'no_violation') return translate(locale, `moderation.outcome.${outcome}`);
  return translate(locale, status === 'dismissed' || status === 'actioned' ? 'moderation.decided' : 'moderation.reviewing');
}

/** Aktive Schreibsperre für eine Unterhaltung: vereinsweit oder im Rudel von Kanal/Thema (wie conduct.check_can_write). */
export function activeMute<T extends { kind: string; rudel_id: string | null; until: string | null }>(sanctions: T[], rudelId: string | null, now = new Date().toISOString()): T | null {
  return sanctions.find((s) => s.kind === 'mute' && !!s.until && s.until > now && (s.rudel_id === null || s.rudel_id === rudelId)) ?? null;
}

/**
 * Hinweis im Admin-Bereich (`admin.singleAdmin`): Verwaltet nur eine aktive, nicht gesperrte Person den Verein, prüft
 * Meldungen gegen sie niemand. `activeAdmins` aus `/api/v1/admin/members`; unbekannt oder mehr: kein Hinweis.
 */
export const hasSingleAdmin = (activeAdmins: number | null | undefined): boolean => activeAdmins === 1;
