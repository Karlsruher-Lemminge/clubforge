/** Aussehen des aktiven Vereins: aus dem Manifest, sonst aus der Build-Konfiguration (`CLUB`). */
import { CLUBFORGE_COLORS, type ClubManifest, DEFAULT_COLORS, DEFAULT_GROUP, type GroupTerms, groupTerms, groupTermsOf, type ThemeColors } from '@clubforge/core';
import { createContext, type ReactNode, useContext } from 'react';

import { CLUB } from '../config';

export interface Branding {
  name: string;
  /** Weißes Logo für Navy-Grund; `null` heißt: Wortmarke in Fjalla One. */
  logo: string | null;
  colors: { light: ThemeColors; dark: ThemeColors };
  /** Begriff für Rudel/Gruppen samt Artikeln und Fällen (`useTerms`). */
  terms: GroupTerms;
  /** Marke der App selbst (kein Verein aktiv): Theme und Typografie von clubforge statt Vereinsdesign. */
  clubforge?: boolean;
}

export const DEFAULT_BRANDING: Branding = {
  name: CLUB.name,
  logo: CLUB.logo ?? null,
  colors: {
    light: { primary: CLUB.primary, navy: CLUB.dark, accent: CLUB.accent, signal: CLUB.signal },
    dark: { ...DEFAULT_COLORS.dark, primary: CLUB.accent, accent: CLUB.accent, background: CLUB.dark },
  },
  terms: groupTerms(DEFAULT_GROUP.one, DEFAULT_GROUP.other, DEFAULT_GROUP.gender),
};

/** Aussehen der App ohne Verein und in ihrem Gerüst (Verein verbinden, Vereinswechsel). */
export const CLUBFORGE_BRANDING: Branding = {
  name: 'clubforge',
  logo: null,
  colors: CLUBFORGE_COLORS,
  terms: DEFAULT_BRANDING.terms,
  clubforge: true,
};

export function brandingOf(m: ClubManifest | null): Branding {
  if (!m) return DEFAULT_BRANDING;
  return {
    name: m.club.name,
    logo: m.club.logo ?? m.club.wordmark.dark,
    colors: m.theme,
    terms: groupTermsOf(m),
  };
}

export const BrandingContext = createContext<Branding>(DEFAULT_BRANDING);

/** Setzt das clubforge-Design für den Teilbaum, auch wenn darüber ein Verein aktiv ist. */
export function ClubforgeScope({ children }: { children: ReactNode }) {
  return <BrandingContext.Provider value={CLUBFORGE_BRANDING}>{children}</BrandingContext.Provider>;
}

export const useBranding = () => useContext(BrandingContext);

/** Begriffe des aktiven Vereins für Texte: `const g = useTerms(); … ${g.the.nom} …` (Satzanfang: `cap(...)`). */
export const useTerms = () => useContext(BrandingContext).terms;
