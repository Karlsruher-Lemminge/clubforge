import { buildClubforgeTheme, buildTheme, ensureContrast, ON_STRONG, strongFill, type Theme, withMoreContrast } from '@clubforge/core';
import { createContext, createElement, type ReactNode, useContext, useMemo } from 'react';
import type { ViewStyle } from 'react-native';

import { useBranding } from '../clubs/branding';
import { useCalm, useDisplay, useIsDark } from '../display';
import { FAMILY } from './fonts';

/**
 * Farben für einen Ausschnitt, der auf einer anderen Fläche liegt (Ansicht „Minimalistisch“, F-DAR-04): Kopfzeilen, Reiterleiste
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
  const { readable, view } = useDisplay().prefs;
  const patch = useContext(ThemePatch);
  const base = useMemo(() => {
    const built = branding.clubforge ? buildClubforgeTheme(isDark) : buildTheme(branding.colors, isDark);
    const t = readable ? withMoreContrast(built) : built;
    // „Minimalistisch“: Fokus, Auswahl und Textknöpfe in Textfarbe statt in der Vereinsfarbe (`markInk`, `focusRing`)
    // Schrift auf Chip-Flächen (Marken, Treffer, eigene Reaktionen) ebenso in Textfarbe
    return view === 'calm' ? ({ ...t, calmInk: t.text, onChip: t.text } as Theme) : t;
  }, [branding, isDark, readable, view]);
  return useMemo(() => (patch ? { ...base, ...patch } : base), [base, patch]);
}

/**
 * Farben für Kopf und Leisten in der Ansicht „Minimalistisch“, sonst `null`: auf dem Seitenhintergrund mit der Schrift des
 * Inhalts (Paare wie `text/bg`, AA), mit `tint` (Termin, Gruppe) in der kräftigen Farbe mit weißer Schrift
 * (`strongFill`, bei „Gut lesbar“ 7:1).
 */
export function useCalmPatch(tint?: string | null, light = false): ThemePatchValue | null {
  const calm = useCalm();
  const t = useTheme();
  const readable = useDisplay().prefs.readable;
  return useMemo(() => {
    if (!calm && !light) return null;
    if (calm && tint !== undefined) {
      const fill = strongFill(tint, t.primary, readable ? 7 : 4.5);
      return { navy: fill, onNavy: ON_STRONG, mutedOnNavy: ON_STRONG, headerFill: fill };
    }
    return { navy: t.bg, onNavy: t.text, mutedOnNavy: t.muted, headerFill: t.bg };
  }, [calm, light, tint, t, readable]);
}

export { buildTheme, type Theme };

/**
 * Ecken für Marken, Zähler und alles in „Minimalistisch“ (Entwurf „Startblock“). Karten, Aktionen und Schienen haben im
 * Standard ihre eigene, weichere Rundung (unten).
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
 * der Akzent auf hellem Grund oft zu wenig Kontrast hat. Auch in „Minimalistisch“ (Balken am aktiven Reiter).
 */
export const brandText = (t: Theme) => (t.dark ? ensureContrast(t.accent, [t.bg, t.surface], 4.5) : t.primary);

/**
 * Akzent als Schrift (Links, „in 8 Std.“, große Uhrzeit des nächsten Termins, gewählte Rahmen): `brandText`, in
 * „Minimalistisch“ die Textfarbe (F-DAR-04 AK12: die Vereinsfarbe bleibt der Hauptaktion).
 */
export const accentText = (t: Theme) => (t as { calmInk?: string }).calmInk ?? brandText(t);

/**
 * Gefüllte Statusfläche (erledigt, eigene Fahrt, Vorschau übernommen): in der Primärfarbe mit `onPrimary`, in
 * „Minimalistisch“ leise getönt mit Textfarbe.
 */
export const statusFill = (t: Theme) => ((t as { calmInk?: string }).calmInk ? { bg: t.surface2, fg: t.text } : { bg: t.primary, fg: t.onPrimary });

/** Eingeschaltet bzw. angehakt (Schalter, Kästchen, erledigter Schritt): grün wie der Schalter, in „Minimalistisch“ Textfarbe. */
export const onFill = (t: Theme) => ((t as { calmInk?: string }).calmInk ? { bg: t.text, fg: t.bg } : { bg: t.switchOn, fg: t.switchThumb });

/** Leiste der Reiter unten (Handy) und Seitenleiste (Desktop): die Kopffarbe des Vereins. */
export const navBg = (t: Theme) => t.navy;

/** Vollfarbe zum Status (Text darauf: `onStatus`). */
export const statusColor = (t: Theme, s?: string | null) =>
  s === 'going' ? t.going : s === 'maybe' ? t.maybe : s === 'waitlist' ? t.waitlist : s === 'declined' ? t.declined : t.border;

/** Für Streifen und Punkte ohne Text. */
export const statusDot = (t: Theme, s?: string | null) => (s === 'declined' ? t.declinedDot : statusColor(t, s));

const calmInk = (t: Theme) => (t as { calmInk?: string }).calmInk;

/**
 * Farbe für Auswahl, Haken und Textknöpfe auf dem Seitenhintergrund: im Hellen die Primärfarbe, im Dunkeln der Akzent,
 * in „Minimalistisch“ die Textfarbe (die Vereinsfarbe bleibt der Hauptaktion, F-DAR-04 AK6).
 */
export const markInk = (t: Theme) => calmInk(t) ?? (t.dark ? t.accent : t.primary);

/**
 * Sichtbarer Fokus im Web: 2 px Ring. Auf hellem Grund in der Primärfarbe (der Akzent hätte dort oft zu wenig Kontrast),
 * auf dunklem und auf der Kopffarbe im Akzent; in „Minimalistisch“ in Textfarbe bzw. der Schrift der Kopffläche.
 */
export const focusRing = (t: Theme, onNavy = false) =>
  ({ outlineColor: onNavy ? (calmInk(t) ? t.onNavy : t.accent) : markInk(t), outlineWidth: 2, outlineOffset: 2, outlineStyle: 'solid' }) as object;

/** Schriftstile der Titel-Schrift (nie mit fontWeight: Einzelschnitt). */
export const FONT = {
  display: { fontFamily: FAMILY.display },
  heading: { fontFamily: FAMILY.display, letterSpacing: 0.2 },
  /** Seitentitel, normal geschrieben (Umbau 0.8.3): liest sich schneller, lange Wörter passen besser. */
  title: { fontFamily: FAMILY.display, letterSpacing: 0.2 },
};

/**
 * Fläche eines Abschnitts (Antwort, Mitfahrten, Chat zum Termin, Profil-Karte): im Standard eine Karte, in der Ansicht
 * „Minimalistisch“ ohne Fläche, nur mit einer Linie oben (Entwurf „Ruhige Ansicht“: Abschnitte statt Karten).
 */
export function useSectionSurface(): ViewStyle {
  const calm = useCalm();
  const t = useTheme();
  return useMemo(
    () =>
      calm
        ? { paddingHorizontal: 0, paddingBottom: 0, paddingTop: 14, borderRadius: 0, borderTopWidth: 1, borderColor: t.divider }
        : { padding: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 },
    [calm, t],
  );
}

/** Aussehen eines Wahl-Knopfs: Fläche und Rahmen, Schrift und Gewicht. */
export interface ChoiceLook {
  box: ViewStyle;
  ink: string;
  weight: '400' | '700' | '900';
}

/**
 * Gewählter Wahl-Knopf (Häufigkeit, Tage und Uhrzeiten, Filter): im Standard getönt mit Rahmen in Textfarbe, nie in der
 * Vereinsfarbe (die bleibt den Aktionen, Umbau 0.8.3), in der Ansicht „Minimalistisch“ hell mit dunklem Rahmen und Haken, nicht gewählte leise (SPEC-darstellung
 * F-DAR-04 AK6: Vereinsfarbe nur für die Hauptaktion). Der dickere Rahmen wächst über einen negativen Rand nach außen,
 * damit beim Umschalten nichts springt. `offInk`: Schrift nicht gewählter Knöpfe im Standard.
 */
export function choiceLook(t: Theme, on: boolean, calm: boolean, offInk: string = t.text): ChoiceLook {
  if (!calm)
    return on
      ? { box: { backgroundColor: t.chip, borderColor: t.text }, ink: t.onChip, weight: '700' }
      : { box: { backgroundColor: 'transparent', borderColor: t.border }, ink: offInk, weight: '700' };
  return on
    ? { box: { backgroundColor: t.surface, borderColor: t.text, borderWidth: 2, margin: -1 }, ink: t.text, weight: '900' }
    : { box: { backgroundColor: 'transparent', borderColor: t.border }, ink: t.muted, weight: '400' };
}

export function useChoiceLook(): (on: boolean, offInk?: string) => ChoiceLook {
  const t = useTheme();
  const calm = useCalm();
  return useMemo(() => (on: boolean, offInk?: string) => choiceLook(t, on, calm, offInk), [t, calm]);
}
