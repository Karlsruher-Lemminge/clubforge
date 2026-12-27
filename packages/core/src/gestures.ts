/**
 * Entscheidungen der Wischgesten in der App, getrennt von `PanResponder`: Zurück vom linken Rand (`ui/edge-back.tsx`),
 * Blatt herunterziehen (`ui/sheet.tsx`) und der gemerkte Scrollstand (`Screen remember`). Wege in pt, Tempo in pt/ms.
 */

/** So breit ist der Streifen am linken Rand, in dem die Zurück-Geste beginnt. */
export const EDGE_ZONE = 24;

/** `left`: linke Kante der Seite im Fenster; `inset`: Aussparung davor (iPhone quer), die mitzählt. */
export const startsAtEdge = (x: number, left: number, inset = 0): boolean => x >= left && x <= left + inset + EDGE_ZONE;

/** Unter 10 pt, damit die Geste vor den Scrollflächen von iOS entscheidet; deutlich waagrecht, damit Scrollen Scrollen bleibt. */
export const isEdgeSwipe = (dx: number, dy: number): boolean => dx > 8 && dx > 1.5 * Math.abs(dy);

/** Die Seite folgt nur ein Stück: Darunter liegt keine vorige Seite, die man sehen könnte. */
export const edgeShift = (dx: number): number => Math.min(96, Math.max(0, dx) * 0.4);

/** Weit genug oder mit Schwung; wer vor dem Loslassen zurückzieht, bleibt. */
export const edgeCommits = (dx: number, vx: number): boolean => vx > -0.2 && (dx > 72 || (dx > 24 && vx > 0.4));

export const isSheetPull = (dx: number, dy: number): boolean => dy > 6 && dy > 1.5 * Math.abs(dx);

export const sheetCloses = (dy: number, vy: number, height: number): boolean => vy > -0.2 && (dy > Math.min(120, height * 0.35) || (dy > 24 && vy > 0.6));

/** Zieht iOS den Inhalt selbst über seinen Anfang hinaus, schließt das Blatt ab hier. */
export const SHEET_OVERSCROLL = -64;

const RESTORE_SLACK = 120;

/**
 * Wohin beim Zurückkommen gescrollt wird; null, solange der Inhalt zu kurz ist. Ist er nur wenig kürzer als vorher (im Chat
 * fällt etwa die Überschrift „Gelesen“ weg), gilt sein Ende: Sonst spränge, wer ganz unten war, an den Anfang.
 */
export function restoreOffset(y: number, content: number, viewport: number): number | null {
  if (y <= 0 || viewport <= 0) return null;
  const max = content - viewport;
  if (max >= y) return y;
  return max > 0 && y - max <= RESTORE_SLACK ? max : null;
}
