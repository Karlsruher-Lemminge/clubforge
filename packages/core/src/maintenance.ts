/**
 * Wartungsfenster und Systemhinweise (F-ADM-10, NF-AVAIL-01): Was gerade gilt, entscheidet das Gerät ohne Server,
 * aus den synchronisierten Fenstern und der Gerätezeit. Vorher ein Hinweis (ab 48 h, wegklickbar bis zum Beginn),
 * während des Fensters „Wartungsarbeiten im Gange“, danach weg, sobald der Server wieder antwortet, sonst „dauert länger
 * als geplant“.
 */
import { dateLocale, fmtDay, fmtTime, localDate } from './format';
import { type Locale, translate } from './i18n';

export interface MaintenanceWindow {
  id: string;
  starts_at: string;
  ends_at: string;
  message: string | null;
  cancelled_at: string | null;
}

export interface SystemNotice {
  id: string;
  message: string;
  level: 'info' | 'warning' | string;
  expires_at: string | null;
  cancelled_at: string | null;
}

export type MaintenanceKind = 'none' | 'upcoming' | 'active' | 'overdue';

export interface MaintenanceState {
  kind: MaintenanceKind;
  window: MaintenanceWindow | null;
}

/** Ab wann vorher angekündigt wird */
export const ANNOUNCE_BEFORE_MS = 48 * 3_600_000;
/** Wie lange nach dem geplanten Ende ohne Verbindung noch „dauert länger als geplant“ gilt */
export const OVERDUE_GRACE_MS = 12 * 3_600_000;

const t = (iso: string) => new Date(iso).getTime();

/**
 * Wartungszustand zum Zeitpunkt `now` (ms). `connected`: Verbindung zum Server steht (Sync). Laufende Wartung geht vor
 * überzogener, die vor angekündigter; abgesagte Fenster zählen nicht.
 */
export function maintenanceState(windows: MaintenanceWindow[], now: number, connected: boolean): MaintenanceState {
  const live = windows.filter((w) => !w.cancelled_at).sort((a, b) => t(a.starts_at) - t(b.starts_at));
  const active = live.find((w) => t(w.starts_at) <= now && now < t(w.ends_at));
  if (active) return { kind: 'active', window: active };
  if (!connected) {
    const overdue = [...live].reverse().find((w) => t(w.ends_at) <= now && now < t(w.ends_at) + OVERDUE_GRACE_MS);
    if (overdue) return { kind: 'overdue', window: overdue };
  }
  const upcoming = live.find((w) => now < t(w.starts_at) && t(w.starts_at) - now <= ANNOUNCE_BEFORE_MS);
  if (upcoming) return { kind: 'upcoming', window: upcoming };
  return { kind: 'none', window: null };
}

/** Ende als Uhrzeit, an einem anderen Tag mit Datum: „23:00“ bzw. „Fr., 17.10., 01:00“ */
function endText(w: MaintenanceWindow, from: string, locale: Locale): string {
  const dl = dateLocale(locale);
  return localDate(w.ends_at) === localDate(from) ? fmtTime(w.ends_at, dl) : `${fmtDay(w.ends_at, dl)}, ${fmtTime(w.ends_at, dl)}`;
}

/** Text des Banners: Überschrift und Zusatz (Nachricht der Admins bzw. Hinweis zur Warteschlange). */
export function maintenanceText(s: MaintenanceState, now: number, locale: Locale = 'de'): { title: string; detail: string | null } | null {
  const w = s.window;
  if (!w || s.kind === 'none') return null;
  if (s.kind === 'upcoming') {
    const dl = dateLocale(locale);
    return { title: translate(locale, 'maintenance.upcoming', { day: fmtDay(w.starts_at, dl), start: fmtTime(w.starts_at, dl), end: endText(w, w.starts_at, locale) }), detail: w.message };
  }
  if (s.kind === 'active')
    return { title: translate(locale, 'maintenance.active', { end: endText(w, new Date(now).toISOString(), locale) }), detail: w.message ?? translate(locale, 'maintenance.queued') };
  return { title: translate(locale, 'maintenance.overdue'), detail: translate(locale, 'maintenance.queued') };
}

/** Gültige Systemhinweise, neueste zuerst (UUIDv7): nicht entfernt, nicht abgelaufen. */
export function activeNotices(notices: SystemNotice[], now: number): SystemNotice[] {
  return notices.filter((n) => !n.cancelled_at && (!n.expires_at || t(n.expires_at) > now)).sort((a, b) => (a.id < b.id ? 1 : -1));
}
