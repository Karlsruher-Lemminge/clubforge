/**
 * Breitenstufen (SPEC-darstellung § 1.1): Handy unter 700 px, Tablet ab 700 px, Desktop ab 900 px. Grundlage ist allein
 * die Fensterbreite, nie der Gerätetyp: Split View, Stage Manager, Foldables und ein schmales Browserfenster wechseln die
 * Stufe mit der Fenstergröße, im Web wie nativ.
 *
 * - Handy: Reiterleiste unten, eine Spalte, „Termin anlegen“ schwebt über der Reiterleiste.
 * - Tablet: Reiterleiste bleibt; Chats, Gruppen und Mitglieder zweispaltig, im Kalender die Woche als Standard.
 * - Desktop: Seitenleiste statt Reiterleiste; zweispaltig, sobald neben der Seitenleiste genug Platz bleibt.
 */

export const TABLET_MIN = 700;
export const DESKTOP_MIN = 900;
/** Breite der Seitenleiste am Desktop (Rahmen der App). */
export const SIDEBAR_WIDTH = 276;
/** Höchstbreite des Seiteninhalts und sein Innenabstand. */
export const CONTENT_MAX = 960;
export const CONTENT_PAD = 16;
/** Ab dieser Breite neben der Seitenleiste stehen Liste und Inhalt nebeneinander. */
export const SPLIT_MIN = 700;
/** Ab dieser Innenbreite stehen die Abschnitte der Formulare (Termin, Neuigkeit) in zwei Spalten. */
export const FORM_COLUMNS_MIN = 720;
/** Ab dieser Breite neben der Seitenleiste hat die Wochenansicht links Platz für Monatsblatt und Legende. */
export const WEEK_SIDE_MIN = 1000;

/** Darunter passt „Antworten“ nicht mehr in die Karte eines Tages, Titel brechen mitten im Wort. */
export const WEEK_COLUMN_MIN = 96;
/** Höchstbreite der Raster im Kalender und Abstand der Tagesspalten. */
export const GRID_MAX = 1320;
export const WEEK_GAP = 10;

export type WidthClass = 'phone' | 'tablet' | 'desktop';

export const widthClass = (width: number): WidthClass => (width >= DESKTOP_MIN ? 'desktop' : width >= TABLET_MIN ? 'tablet' : 'phone');

/** Platz neben der Seitenleiste (am Handy und Tablet die ganze Breite). */
export const mainWidth = (width: number): number => (width >= DESKTOP_MIN ? width - SIDEBAR_WIDTH : width);

/** Innenbreite einer Seite: neben der Seitenleiste, höchstens `CONTENT_MAX`, ohne Innenabstand. */
export const contentWidth = (width: number): number => Math.min(CONTENT_MAX, mainWidth(width)) - 2 * CONTENT_PAD;

export const splitAvailable = (width: number): boolean => mainWidth(width) >= SPLIT_MIN;

/** Breite der Liste links in der zweispaltigen Ansicht: gut ein Drittel, mindestens 320, höchstens 380 px. */
export const listPaneWidth = (width: number): number => Math.min(380, Math.max(320, Math.round(mainWidth(width) * 0.38)));

export const formColumns = (width: number): boolean => contentWidth(width) >= FORM_COLUMNS_MIN;

export const weekSide = (width: number): boolean => mainWidth(width) >= WEEK_SIDE_MIN;

/** Breite einer Tagesspalte bei `columns` Tagen nebeneinander. */
export const weekColumn = (width: number, columns: number): number =>
  (Math.min(GRID_MAX, mainWidth(width)) - 2 * CONTENT_PAD - (columns - 1) * WEEK_GAP) / columns;

/** Die Woche in zwei Reihen (vier und drei Tage), wenn sieben Spalten zu schmal würden. `textScale` wie bei `answerSticks`. */
export const weekInTwoRows = (width: number, textScale: number): boolean =>
  weekColumn(width, 7) < WEEK_COLUMN_MIN * Math.max(1, textScale);

/**
 * Textgröße aus der Basis-Schriftgröße des Browsers (Einstellung „Schriftgröße“, Standard 16 px). Die App rechnet in px;
 * ohne diesen Faktor wirkte die Einstellung nicht. Nur vergrößern, höchstens 3-fach; unlesbare Werte zählen als 1.
 */
export function textScaleFromRootPx(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return 1;
  return Math.min(3, Math.max(1, Math.round((px / 16) * 100) / 100));
}


/** Ab so viel Fensterhöhe (px bei Standardschrift) bleibt die Antwort am Termin am unteren Rand stehen. */
export const STICKY_ANSWER_MIN = 600;

/**
 * Antwort am Termin fest am unteren Rand? Bei großer Schrift und im Querformat nähme sie dem Inhalt den Platz und
 * scrollt mit. `textScale`: Vergrößerung der Schrift insgesamt (System, Browser, „Gut lesbar“).
 */
export const answerSticks = (height: number, textScale: number): boolean => height / Math.max(1, textScale) >= STICKY_ANSWER_MIN;
