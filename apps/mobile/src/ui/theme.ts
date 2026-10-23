import { buildClubforgeTheme, buildTheme, ensureContrast, type Theme, withMoreContrast } from '@clubforge/core';
import { useMemo } from 'react';

import { useBranding } from '../clubs/branding';
import { useDisplay, useIsDark } from '../display';
import { FAMILY } from './fonts';

/** Farben aus der Marke; hell/dunkel nach Marke, Person und System (`useIsDark`), „Gut lesbar“ hebt den Kontrast. */
export function useTheme(): Theme {
  const branding = useBranding();
  const isDark = useIsDark();
  const readable = useDisplay().prefs.readable;
  return useMemo(() => {
    const t = branding.clubforge ? buildClubforgeTheme(isDark) : buildTheme(branding.colors, isDark);
    return readable ? withMoreContrast(t) : t;
  }, [branding, isDark, readable]);
}

export { buildTheme, type Theme };

/**
 * Ecken des Entwurfs „Startblock“: eine Rundung für Flächen, Knöpfe, Felder und Marken. Nur Avatare und
 * Zähler-Punkte sind rund.
 */
export const RADIUS = 6;

/**
 * Kopfzeilen der Detailseiten und der Rahmen: im Dunkeln der Seitenhintergrund (Entwurf „Startblock“), im Hellen die
 * Kopffarbe des Vereins. Darauf `t.onNavy`/`t.mutedOnNavy`; im Dunkeln entsprechen sie Text und gedämpftem Text.
 */
export const headerBg = (t: Theme) => (t.dark ? t.bg : t.navy);

/**
 * Akzent als Schrift (Links, „in 8 Std.“, große Uhrzeit des nächsten Termins): im Dunkeln der Akzent, im Hellen die
 * Primärfarbe, weil der Akzent auf hellem Grund oft zu wenig Kontrast hat.
 */
export const accentText = (t: Theme) => (t.dark ? ensureContrast(t.accent, [t.bg, t.surface], 4.5) : t.primary);

/** Leiste der Reiter unten (Handy) und Seitenleiste (Desktop): die Kopffarbe des Vereins. */
export const navBg = (t: Theme) => t.navy;

/** Vollfarbe zum Status (Text darauf: `onStatus`). */
export const statusColor = (t: Theme, s?: string | null) =>
  s === 'going' ? t.going : s === 'maybe' ? t.maybe : s === 'waitlist' ? t.waitlist : s === 'declined' ? t.declined : t.border;

/** Für Streifen und Punkte ohne Text. */
export const statusDot = (t: Theme, s?: string | null) => (s === 'declined' ? t.declinedDot : statusColor(t, s));

/**
 * Sichtbarer Fokus im Web: 2 px Ring. Auf hellem Grund in der Primärfarbe (der Akzent hätte dort oft zu wenig Kontrast),
 * auf dunklem und auf der Kopffarbe im Akzent.
 */
export const focusRing = (t: Theme, onNavy = false) =>
  ({ outlineColor: t.dark || onNavy ? t.accent : t.primary, outlineWidth: 2, outlineOffset: 2, outlineStyle: 'solid' }) as object;

/** Schriftstile der Titel-Schrift (nie mit fontWeight: Einzelschnitt). */
export const FONT = {
  display: { fontFamily: FAMILY.display },
  heading: { fontFamily: FAMILY.display, letterSpacing: 0.2 },
  /** Seitentitel des Entwurfs: Großbuchstaben nur über die Darstellung, der Text bleibt für Screenreader und Tests gleich. */
  title: { fontFamily: FAMILY.display, textTransform: 'uppercase', letterSpacing: 0.5 } as const,
};
