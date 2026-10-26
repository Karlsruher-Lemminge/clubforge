/**
 * Farbrechnung für das Vereins-Theme: Kontrast nach WCAG 2.x und die Ableitung der dunklen Flächen aus der
 * Hintergrundfarbe des Vereins. Reine Funktionen ohne Abhängigkeiten.
 */

export type Rgb = [number, number, number];

/** `#rrggbb` (Groß-/Kleinschreibung egal) zu 0…255. */
export function parseHex(hex: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`keine Farbe: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
}

/** Relative Leuchtdichte (WCAG). */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Kontrastverhältnis 1…21 (AA: 4,5 für Text, 3 für große Schrift und Bedienelemente). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Die Textfarbe (hell oder dunkel), die auf `bg` besser lesbar ist. */
export function readableOn(bg: string, light = '#ffffff', dark = '#0f1e2e'): string {
  return contrast(bg, light) >= contrast(bg, dark) ? light : dark;
}

/** Mischung aus `a` und `b` (`p` = Anteil von `b`, 0…1). */
export function mixHex(a: string, b: string, p: number): string {
  const [x, y] = [parseHex(a), parseHex(b)];
  return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * p) as Rgb);
}

export type Hsl = [number, number, number]; // h 0…360, s und l 0…1

export function toHsl(hex: string): Hsl {
  const [r, g, b] = parseHex(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

export function fromHsl([h, s, l]: Hsl): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return toHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}

/**
 * Hellt `fg` (mit `direction` −1: dunkelt es ab) in kleinen Schritten auf, bis es auf allen `bg` mindestens `min`
 * erreicht. Der Farbton bleibt; reicht keine Helligkeit, kommt Weiß bzw. Schwarz zurück.
 */
export function ensureContrast(fg: string, bg: string | string[], min = 4.5, direction: 1 | -1 = 1): string {
  const bgs = Array.isArray(bg) ? bg : [bg];
  const ok = (c: string) => bgs.every((b) => contrast(c, b) >= min);
  if (ok(fg)) return fg;
  const [h, s, l] = toHsl(fg);
  for (let i = 1; i <= 100; i++) {
    const c = fromHsl([h, s, Math.min(1, Math.max(0, l + (direction * i) / 100))]);
    if (ok(c)) return c;
  }
  return direction === 1 ? '#ffffff' : '#000000';
}

/** Flächen und Texte des dunklen Modus, abgeleitet aus dem Seitenhintergrund des Vereins. */
export interface DarkSurfaces {
  /** Der (ggf. begrenzte) Seitenhintergrund selbst. */
  bg: string;
  /** Karten, Gruppen, Eingabefelder. */
  surface: string;
  /** Gewählte und gedrückte Flächen. */
  surface2: string;
  /** Rahmen von Knöpfen und Feldern. */
  border: string;
  /** Trennlinien zwischen Zeilen. */
  divider: string;
  /** Marken und Zähler ohne Signal (z. B. „Dabei“). */
  chip: string;
  text: string;
  muted: string;
  /** Leiser als `muted`: Vergangenes, Platzhalter; erreicht trotzdem AA. */
  faint: string;
}

/**
 * Stufen über dem Hintergrund: gleicher Farbton, Helligkeit in festen Schritten, Sättigung abgeschwächt. Die Schritte
 * stammen aus dem Entwurf „Startblock“ (2026-10-22); für einen Hintergrund `#021934` ergeben sie genau dessen Töne.
 * Ein Hintergrund heller als 20 % Helligkeit wird auf 20 % begrenzt, sonst bliebe zu wenig Spielraum für die Stufen und
 * für hellen Text.
 */
export function deriveDarkSurfaces(background: string): DarkSurfaces {
  const [h, s, l0] = toHsl(background);
  const l = Math.min(l0, 0.2);
  const bg = l0 > 0.2 ? fromHsl([h, s, l]) : background;
  // Die Stufen kippen den Farbton leicht (−2,5°), wie die Töne des Entwurfs gegenüber seinem Hintergrund
  const hs = (h + 357.5) % 360;
  const step = (dl: number, sat: number) => fromHsl([hs, Math.min(1, s * sat), l + dl]);
  const surface = step(0.049, 0.807);
  const surface2 = step(0.084, 0.746);
  const divider = step(0.118, 0.663);
  const chip = step(0.139, 0.752);
  const border = step(0.227, 0.546);
  const all = [bg, surface, surface2];
  const text = ensureContrast(fromHsl([hs, Math.min(0.48, s * 0.516), 0.955]), all, 7);
  const muted = ensureContrast(fromHsl([hs, Math.min(0.32, s * 0.338), 0.743]), all, 4.5);
  const faint = ensureContrast(fromHsl([hs, Math.min(0.24, s * 0.256), 0.594]), [bg, surface], 4.5);
  return { bg, surface, surface2, border, divider, chip, text, muted, faint };
}

/** Schrift auf kräftigen Flächen (Ansicht „Ruhig“, SPEC-darstellung F-DAR-04). */
export const ON_STRONG = '#ffffff';

/**
 * Fläche einer Termin-Zeile in der Ansicht „Ruhig“: die Farbe der Gruppe bzw. des Termins, so weit abgedunkelt, dass
 * weiße Schrift AA erreicht (`min`, bei „Gut lesbar“ 7). Gruppenfarben wählt die Verwaltung frei (auch Hellblau oder
 * Gelb); ohne gültige Farbe gilt `fallback` (die Primärfarbe des Vereins).
 */
export function strongFill(color: string | null | undefined, fallback: string, min = 4.5): string {
  const base = color && /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
  return ensureContrast(base, ON_STRONG, min, -1);
}
