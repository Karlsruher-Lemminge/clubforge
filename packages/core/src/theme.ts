/**
 * Farbtöne der App aus den Vereinsfarben des Manifests (Theme-Tokens). Rein und ohne UI-Abhängigkeit, damit die
 * Kontrastregeln in Tests geprüft werden können.
 */
import { deriveDarkSurfaces, ensureContrast, readableOn } from './color';
import type { ThemeColors } from './clubs';

export interface Theme {
  dark: boolean;
  /** Seitenhintergrund (Eis). */
  bg: string;
  /** Gruppen, Karten, Eingabefelder. */
  surface: string;
  /** Segmente, inaktive Chips, gedrückte Zeilen. */
  surface2: string;
  text: string;
  muted: string;
  /** Rahmen und Trenner zwischen Gruppen. */
  border: string;
  /** Trenner innerhalb einer Gruppe. */
  divider: string;
  /** Ruhige Marken und Zähler (z. B. „Dabei“, Gruppen-Chips); Schrift darauf: `onChip`. */
  chip: string;
  onChip: string;
  /** Leiser als `muted` (Vergangenes, Platzhalter), mit AA auf `bg` und `surface`. */
  faint: string;
  primary: string;
  onPrimary: string;
  accent: string;
  /** Kopfleisten der Detailseiten, Seitenleiste. */
  navy: string;
  onNavy: string;
  mutedOnNavy: string;
  /** Nur für Ungelesen-Zähler. */
  signal: string;
  onSignal: string;
  going: string;
  maybe: string;
  declined: string;
  /** Heller, für Punkte und Streifen ohne Text. */
  declinedDot: string;
  waitlist: string;
  /** Text auf den Statusfarben (AA). */
  onStatus: string;
  danger: string;
  /** Schatten unter Gruppen (nur hell). */
  shadow: object;
}

/**
 * Farben des Vereins (Primär, Kopfzeile, Akzent, Signal, Dunkel-Hintergrund) in die Töne der App einsetzen. Im hellen
 * Modus bleiben Flächen und Texte fest, im dunklen folgen sie dem Farbton des Hintergrunds (deriveDarkSurfaces).
 * Alles, was Text trägt oder als Text dient, wird auf WCAG AA (4,5:1) gebracht; Schrift auf Vereinsfarben wählt
 * die besser lesbare von hell/dunkel.
 */
export function buildTheme(colors: { light: ThemeColors; dark: ThemeColors }, isDark: boolean): Theme {
  if (!isDark) {
    const c = colors.light;
    const bg = '#f4f7fa';
    const surface = '#ffffff';
    const navy = c.navy;
    const onNavy = readableOn(navy);
    const surface2 = '#edf1f5';
    const primary = ensureContrast(c.primary, [surface, bg, surface2], 4.5, -1);
    return {
      dark: false,
      bg,
      surface,
      surface2,
      text: '#0f1e2e',
      muted: '#5a6b7d',
      border: '#c9d5e1',
      divider: '#e3e9ef',
      chip: '#e3ecf5',
      onChip: ensureContrast(primary, '#e3ecf5', 4.5, -1),
      faint: '#5f7083',
      primary,
      onPrimary: readableOn(primary),
      accent: ensureContrast(c.accent, navy, 3),
      navy,
      onNavy,
      mutedOnNavy: onNavy === '#ffffff' ? ensureContrast('#c9dceb', navy, 4.5) : ensureContrast('#3d4b59', navy, 4.5, -1),
      signal: c.signal,
      onSignal: readableOn(c.signal, '#ffffff', '#0b0f14'),
      going: '#1b7f44',
      maybe: '#9a6a14',
      declined: '#5e6b78',
      declinedDot: '#9aa5b1',
      waitlist: '#6b46c1',
      onStatus: '#ffffff',
      danger: '#c53030',
      shadow: { boxShadow: '0 1px 2px rgba(2,25,52,0.08)' },
    };
  }
  const c = colors.dark;
  const d = deriveDarkSurfaces(c.background ?? colors.light.navy);
  const { bg } = d;
  const grounds = [bg, d.surface, d.surface2];
  const primary = ensureContrast(c.primary, grounds, 4.5);
  const navy = c.navy;
  const onNavy = readableOn(navy);
  return {
    dark: true,
    bg,
    surface: d.surface,
    surface2: d.surface2,
    text: d.text,
    muted: d.muted,
    border: d.border,
    divider: d.divider,
    chip: d.chip,
    onChip: ensureContrast(ensureContrast(c.accent, grounds, 3), d.chip, 4.5),
    faint: d.faint,
    primary,
    onPrimary: readableOn(primary, '#ffffff', bg),
    accent: ensureContrast(c.accent, grounds, 3),
    navy,
    onNavy,
    mutedOnNavy: onNavy === '#ffffff' ? ensureContrast('#c9dceb', navy, 4.5) : ensureContrast('#3d4b59', navy, 4.5, -1),
    signal: c.signal,
    onSignal: readableOn(c.signal, '#ffffff', '#0b0f14'),
    going: '#48bb78',
    maybe: '#ecc94b',
    declined: '#8ca0b3',
    declinedDot: '#8ca0b3',
    waitlist: '#b794f4',
    onStatus: bg,
    danger: ensureContrast('#fc8181', grounds, 4.5),
    shadow: {},
  };
}

/**
 * „Gut lesbar“ (SPEC-darstellung § 2, Kontrast „Mehr“): gedämpfter Text und Rahmen rücken näher an den Text, Text auf
 * Flächen erreicht 7:1. Farben des Vereins bleiben, nur ihre Helligkeit darf sich für die Lesbarkeit ändern.
 */
export function withMoreContrast(t: Theme): Theme {
  const dir = t.dark ? 1 : -1;
  const grounds = [t.bg, t.surface, t.surface2];
  return {
    ...t,
    text: ensureContrast(t.text, [...grounds, t.chip], 10, dir),
    muted: ensureContrast(t.muted, grounds, 7, dir),
    faint: ensureContrast(t.faint, [t.bg, t.surface], 5.5, dir),
    border: ensureContrast(t.border, grounds, 3, dir),
    divider: ensureContrast(t.divider, grounds, 1.6, dir),
    primary: ensureContrast(t.primary, grounds, 7, dir),
    onChip: ensureContrast(t.onChip, t.chip, 7, dir),
  };
}

/** Wichtige Paarungen, die buildTheme einhalten muss (Text, Statusfarben, Schrift auf Vereinsfarben). */
export function themePairs(t: Theme): [name: string, fg: string, bg: string, min: number][] {
  const grounds: [string, string][] = [['bg', t.bg], ['surface', t.surface], ['surface2', t.surface2]];
  return [
    ...grounds.flatMap(([n, g]): [string, string, string, number][] => [
      [`text/${n}`, t.text, g, 4.5],
      [`muted/${n}`, t.muted, g, 4.5],
      [`primary/${n}`, t.primary, g, 4.5],
      [`danger/${n}`, t.danger, g, 4.5],
    ]),
    ['faint/bg', t.faint, t.bg, 4.5],
    ['faint/surface', t.faint, t.surface, 4.5],
    ['text/chip', t.text, t.chip, 4.5],
    ['onChip/chip', t.onChip, t.chip, 4.5],
    ['onPrimary/primary', t.onPrimary, t.primary, 4.5],
    ['onNavy/navy', t.onNavy, t.navy, 4.5],
    ['mutedOnNavy/navy', t.mutedOnNavy, t.navy, 4.5],
    ['onSignal/signal', t.onSignal, t.signal, 4.5],
    ['onStatus/going', t.onStatus, t.going, 4.5],
    ['onStatus/maybe', t.onStatus, t.maybe, 4.5],
    ['onStatus/declined', t.onStatus, t.declined, 4.5],
    ['onStatus/waitlist', t.onStatus, t.waitlist, 4.5],
  ];
}


/**
 * Farben und Töne der clubforge-Marke (Webseite site/style.css): Ember auf Tinte und Papier. Gilt in der App überall
 * dort, wo kein Verein aktiv ist (Start ohne Verein, „Verein verbinden“, Vereinswechsel); im Verein gelten dessen Farben.
 */
export const CLUBFORGE = {
  ink: '#1b1714',
  paper: '#f6f1e9',
  ember: '#d9540c',
  glow: '#f26a1b',
  /** Dunkler Seitenhintergrund wie auf der Webseite. */
  night: '#14110f',
} as const;

export const CLUBFORGE_COLORS: { light: ThemeColors; dark: ThemeColors } = {
  light: { primary: CLUBFORGE.ember, navy: CLUBFORGE.ink, accent: CLUBFORGE.glow, signal: CLUBFORGE.ember },
  dark: { primary: CLUBFORGE.glow, navy: CLUBFORGE.ink, accent: CLUBFORGE.glow, signal: CLUBFORGE.glow, background: CLUBFORGE.night },
};

/** Theme der clubforge-Marke; gleiche Kontrastregeln wie `buildTheme` (AA), Flächen warm statt blau. */
export function buildClubforgeTheme(isDark: boolean): Theme {
  const navy = CLUBFORGE.ink;
  const onNavy = readableOn(navy, CLUBFORGE.paper, CLUBFORGE.ink);
  const mutedOnNavy = ensureContrast('#d9d0c1', navy, 4.5);
  if (!isDark) {
    const bg = CLUBFORGE.paper;
    const surface = '#fffdf9';
    const surface2 = '#ece5d8';
    const primary = ensureContrast(CLUBFORGE.ember, [surface, bg, surface2], 4.5, -1);
    const signal = ensureContrast(CLUBFORGE.ember, '#ffffff', 4.5, -1);
    return {
      dark: false,
      bg,
      surface,
      surface2,
      text: CLUBFORGE.ink,
      muted: '#5e564d',
      border: '#d9d0c1',
      divider: '#ece5d8',
      chip: '#efe4d6',
      onChip: ensureContrast(primary, '#efe4d6', 4.5, -1),
      faint: '#6e655b',
      primary,
      onPrimary: readableOn(primary),
      accent: ensureContrast(CLUBFORGE.glow, navy, 3),
      navy,
      onNavy,
      mutedOnNavy,
      signal,
      onSignal: readableOn(signal, '#ffffff', CLUBFORGE.ink),
      going: '#1b7f44',
      maybe: '#9a6a14',
      declined: '#5e6b78',
      declinedDot: '#9aa5b1',
      waitlist: '#6b46c1',
      onStatus: '#ffffff',
      danger: ensureContrast('#c53030', [surface, bg, surface2], 4.5, -1),
      shadow: { boxShadow: '0 1px 2px rgba(27,23,20,0.08)' },
    };
  }
  const bg = CLUBFORGE.night;
  const surface = '#221d19';
  const surface2 = '#2c2621';
  const grounds = [bg, surface, surface2];
  const primary = ensureContrast(CLUBFORGE.glow, grounds, 4.5);
  return {
    dark: true,
    bg,
    surface,
    surface2,
    text: '#f3ece1',
    muted: '#b3a898',
    border: '#4a423b',
    divider: '#2c2621',
    chip: '#3a312a',
    onChip: ensureContrast(CLUBFORGE.glow, '#3a312a', 4.5),
    faint: '#9a8f81',
    primary,
    onPrimary: readableOn(primary, '#ffffff', CLUBFORGE.ink),
    accent: ensureContrast(CLUBFORGE.glow, grounds, 3),
    navy,
    onNavy,
    mutedOnNavy,
    signal: CLUBFORGE.glow,
    onSignal: readableOn(CLUBFORGE.glow, '#ffffff', CLUBFORGE.ink),
    going: '#48bb78',
    maybe: '#ecc94b',
    declined: '#8ca0b3',
    declinedDot: '#8ca0b3',
    waitlist: '#b794f4',
    onStatus: bg,
    danger: ensureContrast('#fc8181', grounds, 4.5),
    shadow: {},
  };
}
