/**
 * Regel-Matrix der Benachrichtigungen (SPEC.md § 5) für die Einstellungsseite: Schlüssel, Beschriftung und Standardwerte.
 * Spiegel von server/clubforge/notify_rules.py (RULES); beide Seiten gemeinsam ändern. Zeilen für Funktionen, die es
 * noch nicht gibt (Meldungen), erscheinen erst mit ihnen. Begriffe des Vereins stehen
 * als Platzhalter (`{the.dat}`, siehe `fmtTerms`).
 */

export type NotificationChannel = 'push' | 'mail' | 'bell';

export interface MatrixRow {
  key: string;
  label: string;
  group: string;
  push: boolean;
  mail: boolean;
  bell: boolean;
  hint?: string;
  /** Kanal, den die Person nicht abschalten kann (Mail bei Neuigkeit „Wichtig“, Regel `mail_forced`) */
  forced?: NotificationChannel;
}

const row = (key: string, group: string, label: string, ch: string, hint?: string): MatrixRow => ({
  key,
  group,
  label,
  push: ch.includes('P'),
  mail: ch.includes('M'),
  bell: ch.includes('G'),
  ...(hint ? { hint } : {}),
});

/** P = Push, M = Mail sofort, G = Glocke */
export const NOTIFICATION_MATRIX: MatrixRow[] = [
  row('event_created', '{event.other}', '{event.new} {in}', 'G'),
  row('series_new_occurrence', '{event.other}', '{event.new} in einer Serie, die ich verfolge', 'PG'),
  row('occurrence_changed', '{event.other}', '{event.one} geändert (Zeit oder Ort)', 'PMG', 'Mail nur, wenn {event.the.nom} in weniger als 48 Stunden beginnt'),
  row('occurrence_cancelled', '{event.other}', '{event.one} abgesagt', 'PMG', 'Priorität hoch, wenn {event.the.nom} in weniger als 12 Stunden beginnt'),
  row('occurrence_uncancelled', '{event.other}', 'Absage zurückgenommen', 'PG'),
  row('responsible_assigned', '{event.other}', 'Als Verantwortliche:r eingetragen', 'PMG'),
  row('waitlist_promoted', 'Zusagen', 'Nachgerückt von der Warteliste', 'PMG', 'Kommt auch in der Ruhezeit'),
  row('commitment_set_for_me', 'Zusagen', 'Zusage für mich gesetzt (durch andere)', 'PG'),
  row('reminder', 'Zusagen', 'Erinnerung vor {event.the.dat}', 'P'),
  row('min_participants', 'Verantwortliche', 'Mindestteilnehmer nicht erreicht (24 h vorher)', 'PG'),
  row('commitment_removed', 'Verantwortliche', 'Zusage entfernt ({member.one} ausgetreten)', 'PG'),
  row('track_changed', '{event.other}', 'Strecke an {event.a.dat} hinzugefügt oder geändert', 'PG', 'Push nur, wenn {event.the.nom} in weniger als 24 Stunden beginnt'),
  row('chat_message', 'Unterhaltungen', 'Neue Nachricht in abonnierter Unterhaltung', 'P', 'Mehrere Nachrichten derselben Unterhaltung werden gebündelt'),
  row('direct_message', 'Unterhaltungen', 'Neue Direktnachricht', 'P'),
  row('mention', 'Unterhaltungen', '@Erwähnung / Antwort auf meine Nachricht', 'PMG', 'Mail nur, wenn die Unterhaltung nach 24 Stunden noch ungelesen ist; kommt auch bei „Stumm“'),
  row('reaction', 'Unterhaltungen', 'Reaktion auf meine Nachricht', 'G', 'Gebündelt: ein Eintrag je Nachricht'),
  row('carpool_new', 'Mitfahrt', 'Neue Mitfahrt, wenn ich dabei bin', 'G'),
  row('carpool_joined', 'Mitfahrt', 'Jemand fährt bei mir mit / steigt aus', 'PG'),
  row('carpool_changed', 'Mitfahrt', 'Fahrt geändert', 'PG'),
  row('carpool_cancelled', 'Mitfahrt', 'Fahrt abgesagt / ich wurde entfernt', 'PMG', 'Priorität hoch, wenn die Abfahrt in weniger als 12 Stunden ist'),
  row('rudel_join_request', '{one}', 'Beitrittsanfrage (an {compound}-Admins)', 'PG'),
  row('rudel_join_decided', '{one}', 'Beitritt bestätigt, abgelehnt oder {into} geholt', 'PG'),
  row('maintenance_announced', 'Verein', 'Wartung angekündigt', 'G', 'Nur wenn die Admins beim Anlegen „alle benachrichtigen“ wählen'),
  row('integration_notice', 'Verein', 'Hinweis einer Integration', 'PG', 'Absender „Integration …“; nur wenn der Verein eine Integration eingerichtet hat'),
  row('poll_new', 'Umfragen', 'Neue Umfrage in abonnierter Unterhaltung', 'PG'),
  row('poll_reminder', 'Umfragen', 'Umfrage-Erinnerung (24 h vor Frist)', 'PG'),
  row('report_new', 'Moderation', 'Neue Meldung', 'PMG', 'Nur für Admins, die Meldungen prüfen'),
  row('report_escalated', 'Moderation', 'Meldung seit 48 h offen (Eskalation)', 'PMG', 'Nur für Vereins-Admins'),
  row('report_result', 'Moderation', 'Ergebnis meiner Meldung', 'G'),
  row('moderation_action', 'Moderation', 'Inhalt entfernt, Verwarnung oder Sperre', 'PMG'),
  row('news_new', 'Neuigkeiten', 'Neue Neuigkeit', 'PG'),
  { ...row('news_important', 'Neuigkeiten', 'Neuigkeit „Wichtig“', 'PMG', 'Die Mail kommt immer, auch wenn Mails abgeschaltet sind'), forced: 'mail' },
  row('news_not_published', 'Neuigkeiten', 'Geplante Neuigkeit nicht veröffentlicht (Berechtigung fehlt)', 'G'),
  row('sync_conflict', 'Verein', 'Abgleich-Konflikt oder -Fehler (Vereins-Admins)', 'MG'),
  row('deletion_request', 'Verein', 'Löschanfrage {member.a.gen} (Vereins-Admins)', 'MG'),
  row('data_export_ready', 'Verein', 'Datenexport bereit', 'G'),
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
export const REMINDER_OPTIONS: { min: number; label: string }[] = [
  { min: 0, label: 'Aus' },
  { min: 30, label: '30 Min.' },
  { min: 60, label: '1 Std.' },
  { min: 120, label: '2 Std.' },
  { min: 240, label: '4 Std.' },
  { min: 1440, label: '1 Tag' },
];

export type NotifyLevelChoice = 'default' | 'all' | 'mentions' | 'muted';
export const NOTIFY_LEVEL_LABEL: Record<NotifyLevelChoice, string> = {
  default: 'Standard',
  all: 'Alles',
  mentions: 'Nur Erwähnungen',
  muted: 'Stumm',
};
