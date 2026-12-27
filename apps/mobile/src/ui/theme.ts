import { buildClubforgeTheme, buildTheme, ensureContrast, type Theme, withMoreContrast } from '@clubforge/core';
import { createContext, createElement, type ReactNode, useContext, useMemo } from 'react';
import type { ViewStyle } from 'react-native';

import { useBranding } from '../clubs/branding';
import { useDisplay, useIsDark } from '../display';
import { FAMILY } from './fonts';

/**
 * Farben für einen Ausschnitt, der auf einer anderen Fläche liegt, etwa Kopfzeilen auf dem Seitenhintergrund. Wer `navy`,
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
  const { readable } = useDisplay().prefs;
  const patch = useContext(ThemePatch);
  const base = useMemo(() => {
    const built = branding.clubforge ? buildClubforgeTheme(isDark) : buildTheme(branding.colors, isDark);
    return readable ? withMoreContrast(built) : built;
  }, [branding, isDark, readable]);
  return useMemo(() => (patch ? { ...base, ...patch } : base), [base, patch]);
}

/** Kopfzeile auf dem Seitenhintergrund mit der Schrift des Inhalts (Paare wie `text/bg`, AA); `off`: nichts ändern. */
export function usePaperPatch(off = false): ThemePatchValue | null {
  const t = useTheme();
  return useMemo(() => (off ? null : { navy: t.bg, onNavy: t.text, mutedOnNavy: t.muted, headerFill: t.bg }), [off, t]);
}

export { buildTheme, type Theme };

/**
 * Ecken für Marken und Zähler (Entwurf „Startblock“). Karten, Aktionen und Schienen haben ihre eigene, weichere Rundung
 * (unten).
 */
export const RADIUS = 6;
/** Eigene Rundungen je Art (Umbau 0.8.3): Karten und Gruppen, Aktionen, gemeinsame Schiene von Auswahl und Antwort. */
export const CARD_RADIUS = 12;
export const INPUT_RADIUS = 10;
export const ACTION_RADIUS = 13;
export const RAIL_RADIUS = 14;

/**
 * Kopfzeilen der Detailseiten und der Rahmen: im Dunkeln der Seitenhintergrund (Entwurf „Startblock“), im Hellen die
 * Kopffarbe des Vereins. Darauf `t.onNavy`/`t.mutedOnNavy`; im Dunkeln entsprechen sie Text und gedämpftem Text.
 */
export const headerBg = (t: Theme) => (t as ThemePatchValue).headerFill ?? (t.dark ? t.bg : t.navy);

/**
 * Vereinsfarbe als Schrift oder Marke auf dem Seitenhintergrund: im Dunkeln der Akzent, im Hellen die Primärfarbe, weil
 * der Akzent auf hellem Grund oft zu wenig Kontrast hat.
 */
export const brandText = (t: Theme) => (t.dark ? ensureContrast(t.accent, [t.bg, t.surface], 4.5) : t.primary);

/**
 * Akzent als Schrift (Links, „in 8 Std.“, große Uhrzeit des nächsten Termins, gewählte Rahmen).
 */
export const accentText = brandText;

/** Gefüllte Statusfläche (erledigt, eigene Fahrt, Vorschau übernommen). */
export const statusFill = (t: Theme) => ({ bg: t.primary, fg: t.onPrimary });

/** Eingeschaltet bzw. angehakt (Schalter, Kästchen, erledigter Schritt): grün wie der Schalter. */
export const onFill = (t: Theme) => ({ bg: t.switchOn, fg: t.switchThumb });

/** Leiste der Reiter unten (Handy) und Seitenleiste (Desktop): die Kopffarbe des Vereins. */
export const navBg = (t: Theme) => t.navy;

/** Vollfarbe zum Status (Text darauf: `onStatus`). */
export const statusColor = (t: Theme, s?: string | null) =>
  s === 'going' ? t.going : s === 'maybe' ? t.maybe : s === 'waitlist' ? t.waitlist : s === 'declined' ? t.declined : t.border;

/** Für Streifen und Punkte ohne Text. */
export const statusDot = (t: Theme, s?: string | null) => (s === 'declined' ? t.declinedDot : statusColor(t, s));

/** Farbe für Auswahl, Haken und Textknöpfe auf dem Seitenhintergrund: im Hellen die Primärfarbe, im Dunkeln der Akzent. */
export const markInk = (t: Theme) => (t.dark ? t.accent : t.primary);

/**
 * Sichtbarer Fokus im Web: 2 px Ring. Auf hellem Grund in der Primärfarbe (der Akzent hätte dort oft zu wenig Kontrast),
 * auf dunklem und auf der Kopffarbe im Akzent.
 */
export const focusRing = (t: Theme, onNavy = false) =>
  ({ outlineColor: onNavy ? t.accent : markInk(t), outlineWidth: 2, outlineOffset: 2, outlineStyle: 'solid' }) as object;

/**
 * Für Behälter mit `overflow: 'hidden'`, die bis zum Rand aus Knöpfen bestehen (Pfeile im Kalender, Antwort, Listenkarten):
 * Der Fokusring liegt darin innen, sonst schnitte der Behälter ihn ab. Die Regel steht in `display.tsx`.
 */
export const ringInside = { dataSet: { ring: 'inside' } } as object;

/** Schriftstile der Titel-Schrift (nie mit fontWeight: Einzelschnitt). */
export const FONT = {
  display: { fontFamily: FAMILY.display },
  heading: { fontFamily: FAMILY.display, letterSpacing: 0.2 },
  /** Seitentitel, normal geschrieben (Umbau 0.8.3): liest sich schneller, lange Wörter passen besser. */
  title: { fontFamily: FAMILY.display, letterSpacing: 0.2 },
};

/** Fläche eines Abschnitts (Antwort, Mitfahrten, Chat zum Termin, Profil-Karte). */
export function useSectionSurface(): ViewStyle {
  const t = useTheme();
  return useMemo(
    () => ({ padding: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }),
    [t],
  );
}

/** Aussehen eines Wahl-Knopfs: Fläche und Rahmen, Schrift und Gewicht. */
export interface ChoiceLook {
  box: ViewStyle;
  ink: string;
  weight: '400' | '700' | '900';
}

/**
 * Gewählt in einem Formular (Häufigkeit, Tage, Uhrzeiten): dunkel gefüllt, die Schrift in der Seitenfarbe. Reiter tragen
 * einen Unterstrich (`Tabs`), Filter die helle Marke auf der Schiene (`Segmented`); Grün heißt „an“ oder „dabei“.
 * `offInk`: Schrift nicht gewählter Knöpfe.
 */
export function choiceLook(t: Theme, on: boolean, offInk: string = t.text): ChoiceLook {
  return on
    ? { box: { backgroundColor: t.text, borderColor: t.text }, ink: t.bg, weight: '700' }
    : { box: { backgroundColor: 'transparent', borderColor: t.border }, ink: offInk, weight: '700' };
}

export function useChoiceLook(): (on: boolean, offInk?: string) => ChoiceLook {
  const t = useTheme();
  return useMemo(() => (on: boolean, offInk?: string) => choiceLook(t, on, offInk), [t]);
}
