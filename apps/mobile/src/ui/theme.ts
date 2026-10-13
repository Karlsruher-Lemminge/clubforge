import { buildClubforgeTheme, buildTheme, type Theme } from '@clubforge/core';
import { useMemo } from 'react';
import { useColorScheme } from 'react-native';

import { useBranding } from '../clubs/branding';
import { FAMILY } from './fonts';

export function useTheme(): Theme {
  const branding = useBranding();
  const isDark = useColorScheme() === 'dark';
  return useMemo(() => (branding.clubforge ? buildClubforgeTheme(isDark) : buildTheme(branding.colors, isDark)), [branding, isDark]);
}

export { buildTheme, type Theme };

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
