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
      border: '#dce4ec',
      divider: '#edf1f5',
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

