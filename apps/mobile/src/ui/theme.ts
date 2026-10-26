import { buildClubforgeTheme, buildTheme, ensureContrast, ON_STRONG, strongFill, type Theme, withMoreContrast } from '@clubforge/core';
import { createContext, createElement, type ReactNode, useContext, useMemo } from 'react';
import type { ViewStyle } from 'react-native';

import { useBranding } from '../clubs/branding';
import { useCalm, useDisplay, useIsDark } from '../display';
import { FAMILY } from './fonts';

/**
 * Farben für einen Ausschnitt, der auf einer anderen Fläche liegt (Ansicht „Ruhig“, F-DAR-04): Kopfzeilen, Reiterleiste
 * und Seitenleiste liegen dort auf dem Papier statt in der Kopffarbe, Termin und Gruppe in deren Farbe. Wer `navy`,
 * `onNavy` und `mutedOnNavy` nutzt (`headerBg`, `navBg`, `onNavy`-Knöpfe), folgt damit ohne eigene Abfrage.
 */
export type ThemePatchValue = Partial<Theme> & {
  /** Fläche der Kopfzeilen (`headerBg`), auch im Dunkeln; sonst dort der Seitenhintergrund. */
  headerFill?: string;
};
export const ThemePatch = createContext<ThemePatchValue | null>(null);

/** Überschreibt Farben für den Ausschnitt; ergänzt eine Überschreibung weiter außen. `null`: nichts ändern. */
export function PatchTheme({ patch, children }: { patch: ThemePatchValue | null; children: ReactNode }) {
  const outer = useContext(ThemePatch);
  const value = useMemo(() => (patch ? { ...outer, ...patch } : outer), [outer, patch]);
  return createElement(ThemePatch.Provider, { value }, children);
}

/** Farben aus der Marke; hell/dunkel nach Marke, Person und System (`useIsDark`), „Gut lesbar“ hebt den Kontrast. */
export function useTheme(): Theme {
  const branding = useBranding();
  const isDark = useIsDark();
  const readable = useDisplay().prefs.readable;
  const patch = useContext(ThemePatch);
  const base = useMemo(() => {
    const t = branding.clubforge ? buildClubforgeTheme(isDark) : buildTheme(branding.colors, isDark);
    return readable ? withMoreContrast(t) : t;
  }, [branding, isDark, readable]);
  return useMemo(() => (patch ? { ...base, ...patch } : base), [base, patch]);
}

/**
 * Farben für Kopf und Leisten in der Ansicht „Ruhig“, sonst `null`: auf dem Seitenhintergrund mit der Schrift des
 * Inhalts (Paare wie `text/bg`, AA), mit `tint` (Termin, Gruppe) in der kräftigen Farbe mit weißer Schrift
 * (`strongFill`, bei „Gut lesbar“ 7:1).
 */
export function useCalmPatch(tint?: string | null): ThemePatchValue | null {
  const calm = useCalm();
  const t = useTheme();
  const readable = useDisplay().prefs.readable;
  return useMemo(() => {
    if (!calm) return null;
    if (tint !== undefined) {
      const fill = strongFill(tint, t.primary, readable ? 7 : 4.5);
      return { navy: fill, onNavy: ON_STRONG, mutedOnNavy: ON_STRONG, headerFill: fill };
    }
    return { navy: t.bg, onNavy: t.text, mutedOnNavy: t.muted, headerFill: t.bg };
  }, [calm, tint, t, readable]);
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
export const headerBg = (t: Theme) => (t as ThemePatchValue).headerFill ?? (t.dark ? t.bg : t.navy);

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

/**
 * Fläche eines Abschnitts (Antwort, Mitfahrten, Chat zum Termin, Profil-Karte): im Standard eine Karte, in der Ansicht
 * „Ruhig“ ohne Fläche, nur mit einer Linie oben (Entwurf „Ruhige Ansicht“: Abschnitte statt Karten).
 */
export function useSectionSurface(): ViewStyle {
  const calm = useCalm();
  const t = useTheme();
  return useMemo(
    () =>
      calm
        ? { paddingHorizontal: 0, paddingBottom: 0, paddingTop: 14, borderRadius: 0, borderTopWidth: 1, borderColor: t.divider }
        : { padding: 14, borderRadius: RADIUS, backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 },
    [calm, t],
  );
}
