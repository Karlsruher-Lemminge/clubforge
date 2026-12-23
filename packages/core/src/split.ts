/**
 * Zweispaltige Bereiche (SPEC-darstellung § 1.1): welche Adresse ihre Liste links daneben hat und wie breit die Spalten sind.
 * Der Kalender gehört nur in der Ansicht „Liste“ dazu; Woche und Monat brauchen die ganze Breite, und ein Termin, den man
 * von dort öffnet, bleibt eine ganze Seite.
 */
import { listPaneWidth, mainWidth, TABLET_MIN } from './layout';

export const SPLIT_SECTIONS = ['/chats', '/rudel', '/verzeichnis', '/kalender'] as const;
export type SplitSection = (typeof SPLIT_SECTIONS)[number];

export type CalendarMode = 'list' | 'week' | 'month';

/** Ansicht, solange die Person in dieser Sitzung keine gewählt hat (F-EVT-01 AK2, F-DAR-04). */
export const defaultCalendarMode = (width: number, calm: boolean): CalendarMode => (width >= TABLET_MIN && !calm ? 'week' : 'list');

/** Geöffneter Termin bzw. geöffnete Vorschau (beide stehen in der Kalenderliste); Anlegen und Bearbeiten sind ganze Seiten. */
export function calendarDetailId(path: string): string | null {
  const id = /^\/(?:termin|vorschau)\/([^/]+)$/.exec(path)?.[1];
  return id && id !== 'neu' ? id : null;
}

export function splitSection(path: string, mode: CalendarMode): SplitSection | null {
  if (path === '/kalender' || calendarDetailId(path)) return mode === 'list' ? '/kalender' : null;
  return SPLIT_SECTIONS.find((s) => s !== '/kalender' && (path === s || path.startsWith(`${s}/`))) ?? null;
}

/** Im Kalender ist die Liste die Hauptsache und der Termin die schmale Spalte, bei den anderen Bereichen umgekehrt. */
export function splitWidths(width: number, section: SplitSection): { list: number; detail: number } {
  const main = mainWidth(width);
  if (section !== '/kalender') return { list: listPaneWidth(width), detail: main - listPaneWidth(width) };
  const detail = Math.min(520, Math.max(370, Math.round(main * 0.4)));
  return { list: main - detail, detail };
}
