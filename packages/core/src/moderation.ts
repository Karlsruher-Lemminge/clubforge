/**
 * Melden und Moderation (SPEC.md F-CHAT-08): Gründe, Ergebnisse und IDs wie auf dem Server (`clubforge/moderation.py`).
 * Warteschlange und Prüfansicht laufen online über REST; hier stehen nur die gemeinsamen Texte und Regeln.
 */
import { stableId } from './ids';

export type ReportReason = 'insult' | 'hate' | 'threat' | 'sexual' | 'personal_data' | 'spam' | 'other';
export type ReportTargetType = 'message' | 'member_profile' | 'news_post' | 'attachment';
export type ReportOutcome = 'removed' | 'violation' | 'no_violation';

/** AK2: Reihenfolge wie im Dialog */
export const REPORT_REASONS: { key: ReportReason; label: string }[] = [
  { key: 'insult', label: 'Beleidigung oder Belästigung' },
  { key: 'hate', label: 'Hass oder Diskriminierung' },
  { key: 'threat', label: 'Drohung oder Gewalt' },
  { key: 'sexual', label: 'Sexuelle Inhalte' },
  { key: 'personal_data', label: 'Persönliche Daten ohne Einwilligung' },
  { key: 'spam', label: 'Spam oder Werbung' },
  { key: 'other', label: 'Sonstiges' },
];

export const REPORT_REASON_LABEL: Record<string, string> = Object.fromEntries(REPORT_REASONS.map((r) => [r.key, r.label]));

/** AK7: was die meldende Person erfährt */
export const REPORT_OUTCOME_TEXT: Record<ReportOutcome, string> = {
  removed: 'Inhalt entfernt',
  violation: 'Verstoß festgestellt',
  no_violation: 'Kein Verstoß festgestellt',
};

export const REPORT_COMMENT_MAX = 500;

/** Ergebnis von `report.create` für den Melde-Dialog und den Hinweis nach dem Senden aus der Warteschlange. */
export type ReportResult = { kind: 'thanks' } | { kind: 'duplicate' } | { kind: 'rejected'; text: string };

const REPORT_REJECTION: Record<string, string> = {
  report_limit: 'Heute sind keine weiteren Meldungen möglich (Tageslimit). Morgen geht es wieder.',
  not_found: 'Den Inhalt gibt es nicht mehr.',
  forbidden: 'Diesen Inhalt kannst du nicht melden.',
};

/** Aus einer Zeile von `command_result`: Ein Duplikat meldet der Server als Erfolg (`duplicate`). */
export function reportResult(row: { ok: number; code: string | null; detail: string | null; result: string | null }): ReportResult {
  if (row.ok) {
    const res = row.result ? (JSON.parse(row.result) as { duplicate?: boolean } | null) : null;
    return res?.duplicate ? { kind: 'duplicate' } : { kind: 'thanks' };
  }
  const code = row.code ?? '';
  return { kind: 'rejected', text: REPORT_REJECTION[code] ?? (/^\d+$/.test(code) ? null : row.detail) ?? 'Die Meldung hat nicht geklappt.' };
}
export const MUTE_DAYS = [1, 7, 30] as const;

/** Eine Meldung je Person und Inhalt (AK9), wie `moderation.report_id`. */
export const reportId = (targetType: string, targetId: string, reporterId: string): string => stableId('report', targetType, targetId, reporterId);

export const rulesAcceptanceId = (memberId: string, version: number): string => stableId('rules_acceptance', memberId, String(version));

/** Status einer eigenen Meldung als Text (Profil → Meine Meldungen). */
export function reportStatusText(status: string, outcome: string | null): string {
  if (outcome && outcome in REPORT_OUTCOME_TEXT) return REPORT_OUTCOME_TEXT[outcome as ReportOutcome];
  return status === 'dismissed' || status === 'actioned' ? 'Entschieden' : 'Wird geprüft';
}

/** Aktive Schreibsperre für eine Unterhaltung: vereinsweit oder im Rudel von Kanal/Thema (wie conduct.check_can_write). */
export function activeMute<T extends { kind: string; rudel_id: string | null; until: string | null }>(sanctions: T[], rudelId: string | null, now = new Date().toISOString()): T | null {
  return sanctions.find((s) => s.kind === 'mute' && !!s.until && s.until > now && (s.rudel_id === null || s.rudel_id === rudelId)) ?? null;
}

/** Hinweis im Admin-Bereich: Verwaltet nur eine aktive, nicht gesperrte Person den Verein, prüft Meldungen gegen sie niemand. */
export const SINGLE_ADMIN_WARNING =
  'Nur eine Person verwaltet den Verein. Für Meldungen gegen sie gibt es dann niemanden, der prüft. Wir empfehlen mindestens zwei Vereins-Admins.';

/** Warnung bei genau einer Vereins-Admin-Person (`active_admins` aus `/api/v1/admin/members`); unbekannt oder mehr: keine. */
export const singleAdminWarning = (activeAdmins: number | null | undefined): string | null => (activeAdmins === 1 ? SINGLE_ADMIN_WARNING : null);
