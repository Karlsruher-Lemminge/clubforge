/** Neue Version der App: was angeboten wird und wann (Hinweis, „Später“, stiller Wechsel im Web). Reine Regeln. */
import type { ClubConfig } from './club-config';
import { compareVersions } from './clubs';

export const APP_PLATFORMS = ['ios', 'android', 'macos', 'windows'] as const;
export type AppPlatform = (typeof APP_PLATFORMS)[number];

export interface AppRelease {
  version: string;
  url: string;
}

/** Was für diese Plattform bereitliegt (Verwaltung › System); ohne brauchbaren Eintrag null. */
export function appRelease(cfg: ClubConfig, platform: string): AppRelease | null {
  const r = cfg.app_releases?.[platform as AppPlatform];
  return r && /^\d+\.\d+\.\d+$/.test(r.version ?? '') && /^https:\/\//.test(r.url ?? '') ? r : null;
}

/** Neuere Fassung einer installierten App, sonst null. */
export function newerRelease(cfg: ClubConfig, platform: string, installed: string): AppRelease | null {
  const r = appRelease(cfg, platform);
  return r && compareVersions(r.version, installed) > 0 ? r : null;
}

/** „Später“ gilt für den Rest des Tages (Ortszeit). */
export const localDay = (now: Date): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** So lange im Hintergrund, bis die App von selbst wechseln darf */
export const AWAY_MS = 10 * 60_000;
/** So lange nach dem Öffnen gilt die Seite als gerade erst geöffnet */
export const FRESH_MS = 60_000;

export interface SwitchState {
  now: number;
  /** Zuletzt geöffnet oder nach langer Pause zurückgekehrt */
  openedAt: number;
  /** Seitdem getippt, geklickt oder gescrollt */
  touched: boolean;
  /** Seit wann im Hintergrund, sonst null */
  hiddenAt: number | null;
  /** Letzter stiller Wechsel in diesem Fenster; schützt vor einer Schleife, wenn der Wechsel nicht gelingt */
  switchedAt: number | null;
}

/** Darf die Web-App ohne Tippen wechseln? Ungesendetes und Entwürfe prüft der Aufrufer zusätzlich. */
export function maySwitchSilently(s: SwitchState): boolean {
  if (s.switchedAt !== null && s.now - s.switchedAt < AWAY_MS) return false;
  if (s.hiddenAt !== null) return s.now - s.hiddenAt >= AWAY_MS;
  return !s.touched && s.now - s.openedAt <= FRESH_MS;
}

export interface ReleaseNote {
  version: string;
  de: string[];
  en: string[];
}

/** Antwort von `/api/v1/version/notes`; Unbrauchbares fällt weg. */
export function parseReleaseNotes(raw: unknown): ReleaseNote[] {
  const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => (x && typeof x === 'object' && typeof x.version === 'string' ? [{ version: x.version, de: texts(x.de), en: texts(x.en) }] : []));
}
