/**
 * Farbtöne der App aus den Vereinsfarben des Manifests (Theme-Tokens). Rein und ohne UI-Abhängigkeit, damit die
 * Kontrastregeln in Tests geprüft werden können.
 */
import { deriveDarkSurfaces, ensureContrast, mixHex, readableOn } from './color';
import type { Brand } from './club-config';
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
  /** Ruhige Marken und Zähler (z. B. „Dabei“, Gruppen-Chips); Schrift darauf: `onChip` (Textfarbe). */
  chip: string;
  onChip: string;
  /** Leiser als `muted` (Vergangenes, Platzhalter), mit AA auf `bg` und `surface`. */
  faint: string;
  primary: string;
  onPrimary: string;
  /** Weitere Aktionen (`secondary`): helle Tönung der Primärfarbe; Schrift darauf: `onTint`. */
  tint: string;
  onTint: string;
  /** Gemeinsame Schiene von Auswahl und Antwort, gesperrte Aktionen; Schrift darauf: `text` bzw. `onRail` (gesperrt). */
  rail: string;
  onRail: string;
  /** Das Gewählte in der Schiene und die Felder der Antwort; Schrift darauf: `text`. */
  thumb: string;
  /** Schatten unter dem Gewählten (nur hell). */
  thumbShadow: object;
  /** Schalter: an (grün, nie die Vereinsfarbe), aus, Knopf. */
  switchOn: string;
  switchOff: string;
  switchThumb: string;
  /** Kalender: getönte Fläche eines Feiertags mit Rand und Name (`onHoliday`), ruhigerer Grund am Wochenende. */
  holiday: string;
  holidayLine: string;
  onHoliday: string;
  /** Kreis einer Person ohne Foto, Ton des Vereins, und ihre Initialen darauf (AA). */
  person: string;
  onPerson: string;
  weekend: string;
  accent: string;
  /** Kopfleisten der Detailseiten, Seitenleiste. */
  navy: string;
  onNavy: string;
  mutedOnNavy: string;
  /** Nur für Ungelesen-Zähler. */
  signal: string;
  onSignal: string;
  going: string;
  /** „Dabei“ als Wort mit Haken auf Seite und Karte (AA). */
  goingInk: string;
  maybe: string;
  /** „Vielleicht“ und fehlende Mindestzahl als Text (AA). */
  maybeInk: string;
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

type Controls = Pick<Theme, 'goingInk' | 'maybeInk' | 'tint' | 'onTint' | 'rail' | 'onRail' | 'thumb' | 'thumbShadow' | 'switchOn' | 'switchOff' | 'switchThumb' | 'holiday' | 'holidayLine' | 'onHoliday' | 'weekend' | 'person' | 'onPerson'>;

/**
 * Farben der Bedienelemente aus den Flächen: getönte Aktion, Schiene, Schalter. `min`: Kontrast der Schrift (bei „Gut
 * lesbar“ 7). Der ausgeschaltete Schalter hebt sich mit 3:1 von jeder Fläche ab (WCAG 1.4.11).
 */
function controls(t: Omit<Theme, keyof Controls>, min = 4.5): Controls {
  const grounds = [t.bg, t.surface, t.surface2];
  const dir = t.dark ? 1 : -1;
  const tint = mixHex(t.surface, t.primary, t.dark ? 0.2 : 0.11);
  // Fester warmer Ton in der Fläche des Vereins; Tag und Name müssen darauf lesbar bleiben
  const holiday = ensureContrast(mixHex(t.surface, t.dark ? '#ff2d3a' : '#e0552f', t.dark ? 0.165 : 0.1), [t.text, t.muted], min, t.dark ? -1 : 1);
  // Dunkel trägt der Kreis weiße Schrift und weicht bei blassen Vereinsfarben selbst aus
  const person = t.dark ? ensureContrast(mixHex(t.surface, t.primary, 0.42), '#ffffff', min, -1) : mixHex(t.surface, t.primary, 0.24);
  const rail = t.dark ? t.surface2 : mixHex(t.surface2, t.text, 0.05);
  return {
    goingInk: ensureContrast(t.going, grounds, min, dir),
    maybeInk: ensureContrast(t.maybe, grounds, min, dir),
    tint,
    onTint: ensureContrast(t.dark ? t.primary : mixHex(t.primary, '#000000', 0.12), tint, min, dir),
    rail,
    onRail: ensureContrast(t.muted, rail, min, dir),
    thumb: t.dark ? ensureContrast(mixHex(t.surface2, t.text, 0.18), t.text, 4.5, -1) : t.surface,
    thumbShadow: t.dark ? {} : { boxShadow: '0 1px 3px rgba(18,32,47,0.2)' },
    switchOn: t.going,
    switchOff: ensureContrast(t.dark ? t.border : '#c0cbd4', grounds, 3, dir),
    switchThumb: t.dark ? t.bg : '#ffffff',
    holiday,
    holidayLine: mixHex(holiday, t.dark ? '#ff8a80' : '#c0391b', 0.25),
    onHoliday: ensureContrast(t.dark ? '#ffc2b5' : '#8f2a17', [holiday, ...grounds], min, dir),
    weekend: t.dark ? mixHex(t.bg, t.surface, 0.2) : t.surface2,
    person,
    // Hell muss die Schrift dunkler werden: Aufgehellt endet sie bei Weiß auf Hellblau
    onPerson: t.dark ? '#ffffff' : ensureContrast(t.primary, person, min, dir),
  };
}

const withControls = (t: Omit<Theme, keyof Controls>): Theme => ({ ...t, ...controls(t) });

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
    return withControls({
      dark: false,
      bg,
      surface,
      surface2,
      text: '#0f1e2e',
      muted: '#5a6b7d',
      border: '#c9d5e1',
      divider: '#e3e9ef',
      chip: '#e3ecf5',
      onChip: '#0f1e2e',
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
    });
  }
  const c = colors.dark;
  const d = deriveDarkSurfaces(c.background ?? colors.light.navy);
  const { bg } = d;
  const grounds = [bg, d.surface, d.surface2];
  const primary = ensureContrast(c.primary, grounds, 4.5);
  // Oft die Signalfarbe des Hellen (`brandColors`): im Dunkeln so weit aufgehellt, dass sie auch als Text trägt
  const signal = ensureContrast(c.signal, grounds, 4.5);
  const navy = c.navy;
  const onNavy = readableOn(navy);
  return withControls({
    dark: true,
    bg,
    surface: d.surface,
    surface2: d.surface2,
    text: d.text,
    muted: d.muted,
    border: d.border,
    divider: d.divider,
    chip: d.chip,
    onChip: ensureContrast(d.text, d.chip, 4.5),
    faint: d.faint,
    primary,
    onPrimary: readableOn(primary, '#ffffff', bg),
    accent: ensureContrast(c.accent, grounds, 3),
    navy,
    onNavy,
    mutedOnNavy: onNavy === '#ffffff' ? ensureContrast('#c9dceb', navy, 4.5) : ensureContrast('#3d4b59', navy, 4.5, -1),
    signal,
    onSignal: readableOn(signal, '#ffffff', '#0b0f14'),
    going: '#48bb78',
    maybe: '#ecc94b',
    declined: '#8ca0b3',
    declinedDot: '#8ca0b3',
    waitlist: '#b794f4',
    onStatus: bg,
    danger: ensureContrast('#fc8181', grounds, 4.5),
    shadow: {},
  });
}

/** Leisten im Dunkeln, wenn der Verein nur „Dunkle Flächen“ festlegt: dieselbe Farbe, etwas tiefer (Server: `manifest.header_dark`). */
export const headerDark = (dark: string) => mixHex(dark, '#000000', 0.35);

/**
 * Farben der Marke auf die Theme-Farben gelegt. Was der Verein im Dunkeln nicht eigens festlegt (die Verwaltung fragt es
 * nicht ab), folgt seinen übrigen Farben, nicht der clubforge-Marke. Ungültige Werte zählen als nicht gesetzt.
 */
export function brandColors(base: { light: ThemeColors; dark: ThemeColors }, b: Brand): { light: ThemeColors; dark: ThemeColors } {
  const ok = (v: string | undefined) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);
  const dark = ok(b.dark);
  const accent = ok(b.accent);
  const signal = ok(b.signal);
  const set = (c: ThemeColors, o: Partial<ThemeColors>): ThemeColors => ({ ...c, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v)) });
  return {
    light: set(base.light, { primary: ok(b.primary), navy: dark, accent, signal }),
    dark: set(base.dark, { primary: ok(b.primary_dark) ?? accent, navy: ok(b.header_dark) ?? (dark && headerDark(dark)), accent, signal: ok(b.signal_dark) ?? signal, background: dark }),
  };
}

/**
 * „Gut lesbar“ (SPEC-darstellung § 2, Kontrast „Mehr“): gedämpfter Text und Rahmen rücken näher an den Text, Text auf
 * Flächen erreicht 7:1. Farben des Vereins bleiben, nur ihre Helligkeit darf sich für die Lesbarkeit ändern.
 */
export function withMoreContrast(t: Theme): Theme {
  const dir = t.dark ? 1 : -1;
  const grounds = [t.bg, t.surface, t.surface2];
  const more = {
    ...t,
    text: ensureContrast(t.text, [...grounds, t.chip], 10, dir),
    muted: ensureContrast(t.muted, grounds, 7, dir),
    faint: ensureContrast(t.faint, [t.bg, t.surface], 5.5, dir),
    border: ensureContrast(t.border, grounds, 3, dir),
    divider: ensureContrast(t.divider, grounds, 1.6, dir),
    primary: ensureContrast(t.primary, grounds, 7, dir),
    onChip: ensureContrast(t.onChip, t.chip, 7, dir),
  };
  return { ...more, ...controls(more, 7) };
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
    ['onTint/tint', t.onTint, t.tint, 4.5],
    ['text/rail', t.text, t.rail, 4.5],
    ['onRail/rail', t.onRail, t.rail, 4.5],
    ['text/thumb', t.text, t.thumb, 4.5],
    ['text/holiday', t.text, t.holiday, 4.5],
    ['muted/holiday', t.muted, t.holiday, 4.5],
    ['onHoliday/holiday', t.onHoliday, t.holiday, 4.5],
    ['onHoliday/bg', t.onHoliday, t.bg, 4.5],
    ['text/weekend', t.text, t.weekend, 4.5],
    ['muted/weekend', t.muted, t.weekend, 4.5],
    ['onPerson/person', t.onPerson, t.person, 4.5],
    // Antwort in Worten („Dabei“ grün mit Haken) auf Seite und Karte
    ...grounds.map(([n, g]): [string, string, string, number] => [`goingInk/${n}`, t.goingInk, g, 4.5]),
    ...grounds.map(([n, g]): [string, string, string, number] => [`maybeInk/${n}`, t.maybeInk, g, 4.5]),
    // Bedienelemente 3:1 (WCAG 1.4.11)
    ...grounds.map(([n, g]): [string, string, string, number] => [`switchOff/${n}`, t.switchOff, g, 3]),
    ...grounds.map(([n, g]): [string, string, string, number] => [`switchOn/${n}`, t.switchOn, g, 3]),
    ['switchThumb/switchOn', t.switchThumb, t.switchOn, 3],
    ['switchThumb/switchOff', t.switchThumb, t.switchOff, 3],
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
    return withControls({
      dark: false,
      bg,
      surface,
      surface2,
      text: CLUBFORGE.ink,
      muted: '#5e564d',
      border: '#d9d0c1',
      divider: '#ece5d8',
      chip: '#efe4d6',
      onChip: CLUBFORGE.ink,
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
    });
  }
  const bg = CLUBFORGE.night;
  const surface = '#221d19';
  const surface2 = '#2c2621';
  const grounds = [bg, surface, surface2];
  const primary = ensureContrast(CLUBFORGE.glow, grounds, 4.5);
  return withControls({
    dark: true,
    bg,
    surface,
    surface2,
    text: '#f3ece1',
    muted: '#b3a898',
    border: '#4a423b',
    divider: '#2c2621',
    chip: '#3a312a',
    onChip: '#f3ece1',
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
  });
}
