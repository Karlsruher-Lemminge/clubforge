import { useColorScheme } from 'react-native';

import { CLUB } from '../config';
import { FAMILY } from './fonts';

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

const NAVY = CLUB.dark;

const light: Theme = {
  dark: false,
  bg: '#f4f7fa',
  surface: '#ffffff',
  surface2: '#edf1f5',
  text: '#0f1e2e',
  muted: '#5a6b7d',
  border: '#dce4ec',
  divider: '#edf1f5',
  primary: CLUB.primary,
  onPrimary: '#ffffff',
  accent: CLUB.accent,
  navy: NAVY,
  onNavy: '#ffffff',
  mutedOnNavy: '#c9dceb',
  signal: CLUB.signal,
  onSignal: NAVY,
  going: '#1b7f44',
  maybe: '#9a6a14',
  declined: '#5e6b78',
  declinedDot: '#9aa5b1',
  waitlist: '#6b46c1',
  onStatus: '#ffffff',
  danger: '#c53030',
  shadow: { boxShadow: '0 1px 2px rgba(2,25,52,0.08)' },
};

const dark: Theme = {
  dark: true,
  bg: NAVY,
  surface: '#0b2747',
  surface2: '#123359',
  text: '#e8f1fa',
  muted: '#9db3c8',
  border: '#1d406a',
  divider: '#16365c',
  primary: CLUB.accent,
  onPrimary: NAVY,
  accent: CLUB.accent,
  navy: '#01101f',
  onNavy: '#ffffff',
  mutedOnNavy: '#c9dceb',
  signal: '#ff8a4c',
  onSignal: NAVY,
  going: '#48bb78',
  maybe: '#ecc94b',
  declined: '#8ca0b3',
  declinedDot: '#8ca0b3',
  waitlist: '#b794f4',
  onStatus: NAVY,
  danger: '#fc8181',
  shadow: {},
};

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}

/** Vollfarbe zum Status (Text darauf: `onStatus`). */
export const statusColor = (t: Theme, s?: string | null) =>
  s === 'going' ? t.going : s === 'maybe' ? t.maybe : s === 'waitlist' ? t.waitlist : s === 'declined' ? t.declined : t.border;

/** Für Streifen und Punkte ohne Text. */
export const statusDot = (t: Theme, s?: string | null) => (s === 'declined' ? t.declinedDot : statusColor(t, s));

/**
 * Sichtbarer Fokus im Web: 2 px Ring. Auf hellem Grund in Vereinsblau (Gletscher hätte dort zu wenig Kontrast),
 * auf dunklem und auf Navy in Gletscher.
 */
export const focusRing = (t: Theme, onNavy = false) =>
  ({ outlineColor: t.dark || onNavy ? t.accent : t.primary, outlineWidth: 2, outlineOffset: 2, outlineStyle: 'solid' }) as object;

/** Schriftstile: Fjalla One nie mit fontWeight. */
export const FONT = {
  display: { fontFamily: FAMILY.display },
  /** Alter Name aus dem früheren Kit. */
  heading: { fontFamily: FAMILY.display, letterSpacing: 0.2 },
};
