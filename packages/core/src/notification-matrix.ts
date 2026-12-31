/**
 * Regel-Matrix der Benachrichtigungen (SPEC.md § 5) für die Einstellungsseite: Schlüssel, Abschnitt und Standardwerte.
 * Spiegel von server/clubforge/notify_rules.py (RULES); beide Seiten gemeinsam ändern. Zeilen für Funktionen, die es
 * noch nicht gibt (Meldungen), erscheinen erst mit ihnen. Die Texte stehen im Katalog (`notify.*`), Begriffe des Vereins
 * darin als Platzhalter (`{the.dat}`, siehe `fmtTerms`).
 */

export type NotificationChannel = 'push' | 'mail' | 'bell';

/** Abschnitt der Einstellungsseite; Überschrift `notify.group.<Schlüssel>` im Katalog. */
export type MatrixGroup = 'events' | 'commitments' | 'responsible' | 'chats' | 'rides' | 'group' | 'club' | 'polls' | 'moderation' | 'news';

/** Beschriftung `notify.<key>`, Hinweis `notify.hint.<key>` (nur mit `hint`) im Katalog. */
export interface MatrixRow {
  key: string;
  group: MatrixGroup;
  push: boolean;
  mail: boolean;
  bell: boolean;
  hint?: boolean;
  /** Kanal, den die Person nicht abschalten kann (Mail bei Neuigkeit „Wichtig“, Regel `mail_forced`) */
  forced?: NotificationChannel;
}

const row = (key: string, group: MatrixGroup, ch: string, hint?: boolean): MatrixRow => ({
  key,
  group,
  push: ch.includes('P'),
  mail: ch.includes('M'),
  bell: ch.includes('G'),
  ...(hint ? { hint } : {}),
});

/** P = Push, M = Mail sofort, G = Glocke */
export const NOTIFICATION_MATRIX: MatrixRow[] = [
  row('event_created', 'events', 'G'),
  row('series_new_occurrence', 'events', 'PG'),
  row('occurrence_changed', 'events', 'PMG', true),
  row('occurrence_cancelled', 'events', 'PMG', true),
  row('occurrence_uncancelled', 'events', 'PG'),
  row('responsible_assigned', 'events', 'PMG'),
  row('helpers_missing', 'events', 'PMG'),
  row('waitlist_promoted', 'commitments', 'PMG', true),
  row('commitment_set_for_me', 'commitments', 'PG'),
  row('commitment_rejected', 'commitments', 'PMG', true),
  row('reminder', 'commitments', 'P'),
  row('min_participants', 'responsible', 'PG'),
  row('late_decline', 'responsible', 'PG', true),
  row('commitment_removed', 'responsible', 'PG'),
  row('track_changed', 'events', 'PG', true),
  row('chat_message', 'chats', 'P', true),
  row('direct_message', 'chats', 'P'),
  row('mention', 'chats', 'PMG', true),
  row('reaction', 'chats', 'G', true),
  row('carpool_new', 'rides', 'G'),
  row('carpool_joined', 'rides', 'PG'),
  row('carpool_changed', 'rides', 'PG'),
  row('carpool_cancelled', 'rides', 'PMG', true),
  row('rudel_join_request', 'group', 'PG'),
  row('rudel_join_decided', 'group', 'PG'),
  row('maintenance_announced', 'club', 'G', true),
  row('integration_notice', 'club', 'PG', true),
  row('plugin_message', 'club', 'PG', true),
  row('plugin_token_expiring', 'club', 'G'),
  row('plugin_review', 'club', 'PG'),
  row('config_backup_failing', 'club', 'MG'),
  row('plugin_submission', 'club', 'PG'),
  row('service_events_blocked', 'club', 'PMG'),
  row('poll_new', 'polls', 'PG'),
  row('poll_reminder', 'polls', 'PG'),
  row('report_new', 'moderation', 'PMG', true),
  row('report_escalated', 'moderation', 'PMG', true),
  row('image_pending', 'moderation', 'PG', true),
  row('report_result', 'moderation', 'G'),
  row('moderation_action', 'moderation', 'PMG'),
  row('news_new', 'news', 'PG'),
  { ...row('news_important', 'news', 'PMG', true), forced: 'mail' },
  row('news_not_published', 'news', 'G'),
  row('sync_conflict', 'club', 'MG'),
  row('deletion_request', 'club', 'MG'),
  row('problem_report', 'club', 'G'),
  row('data_export_ready', 'club', 'G'),
  { ...row('personal_key_created', 'club', 'MG', true), forced: 'mail' },
  { ...row('identity_changed', 'club', 'MG', true), forced: 'mail' },
  { ...row('assistant_connected', 'club', 'MG', true), forced: 'mail' },
];

/** Abweichung einer Person je Kanal; undefined/null = Standard. */
export interface PrefRow {
  event_type: string;
  push: number | null;
  mail: number | null;
  bell: number | null;
}

/** Wirksamer Wert eines Kanals: eigene Wahl, sonst Standard der Matrix. */
export function effectiveChannel(r: MatrixRow, pref: PrefRow | undefined, channel: NotificationChannel): boolean {
  if (r.forced === channel) return true;
  const own = pref?.[channel];
  return own === null || own === undefined ? r[channel] : own === 1;
}

/** Hat die Person diesen Kanal vom Standard abweichend gewählt? */
export const isCustom = (pref: PrefRow | undefined, channel: NotificationChannel): boolean => pref?.[channel] !== null && pref?.[channel] !== undefined;

export const QUIET_DEFAULT = { enabled: true, start: '22:00', end: '07:00' } as const;
export const HM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** Erinnerungsvorlauf in Minuten (F-NOT-02 AK4): Standard 2 Stunden, 0 = aus. */
export const DEFAULT_REMINDER_MIN = 120;
/** Beschriftung `notify.reminders.<min>` bzw. `calendar.reminder.<min>` im Katalog. */
export const REMINDER_OPTIONS: { min: number }[] = [0, 30, 60, 120, 240, 1440].map((min) => ({ min }));

export type NotifyLevelChoice = 'default' | 'all' | 'mentions' | 'muted';
