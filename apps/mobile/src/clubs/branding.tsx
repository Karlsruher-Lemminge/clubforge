/** Aussehen des aktiven Vereins: aus dem Manifest, sonst aus der Build-Konfiguration (`CLUB`). */
import { type BrandFont, type ClubFont, CLUBFORGE_COLORS, type ClubManifest, type ColorScheme, DEFAULT_COLORS, type SchemeDefault, DEFAULT_FONT_SET, DEFAULT_GROUP, type GroupTerms, groupTerms, groupTermsOf, type TermLocale, type ThemeColors } from '@clubforge/core';
import { createContext, type ReactNode, useContext, useMemo } from 'react';

import { CLUB } from '../config';
import { useI18n } from '../i18n';

export interface Branding {
  name: string;
  /** Weißes Logo für Navy-Grund; `null` heißt: Wortmarke in der Titel-Schrift. */
  logo: string | null;
  colors: { light: ThemeColors; dark: ThemeColors };
  /** Schriftpaar der Marke (`FONT_SETS`) oder `custom`, die Schrift der Instanz. */
  font: BrandFont;
  /** Schrift der Instanz, wenn der Vereinsserver eine anbietet (auch, wenn ein anderes Paar gilt). */
  customFont: ClubFont | null;
  /** `choice`: jede Person wählt hell/dunkel; `dark`/`light`: vom Verein festgelegt. */
  scheme: ColorScheme;
  /** Bei `choice`: Start für alle, die auf dem Gerät nichts gewählt haben. */
  schemeDefault: SchemeDefault;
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
  font: DEFAULT_FONT_SET,
  customFont: null,
  scheme: 'choice',
  schemeDefault: 'system',
  terms: groupTerms(DEFAULT_GROUP.one, DEFAULT_GROUP.other, DEFAULT_GROUP.gender),
};

/** Aussehen der App ohne Verein und in ihrem Gerüst (Verein verbinden, Vereinswechsel). */
export const CLUBFORGE_BRANDING: Branding = {
  name: 'clubforge',
  logo: null,
  colors: CLUBFORGE_COLORS,
  font: DEFAULT_FONT_SET,
  customFont: null,
  scheme: 'choice',
  schemeDefault: 'system',
  terms: DEFAULT_BRANDING.terms,
  clubforge: true,
};

export function brandingOf(m: ClubManifest | null, locale: TermLocale = 'de'): Branding {
  const terms = locale === 'de' && !m ? DEFAULT_BRANDING.terms : groupTermsOf(m, DEFAULT_GROUP, locale);
  if (!m) return locale === 'de' ? DEFAULT_BRANDING : { ...DEFAULT_BRANDING, terms };
  return {
    name: m.club.name,
    logo: m.club.logo ?? m.club.wordmark.dark,
    colors: { light: m.theme.light, dark: m.theme.dark },
    font: m.theme.font,
    customFont: m.theme.customFont ?? null,
    scheme: m.theme.scheme,
    schemeDefault: m.theme.schemeDefault,
    terms,
  };
}

/** clubforge-Marke in der gewählten Sprache. Ohne Argument bleibt sie Deutsch, wie `CLUBFORGE_BRANDING`. */
export function clubforgeBranding(locale: TermLocale = 'de'): Branding {
  if (locale === 'de') return CLUBFORGE_BRANDING;
  return { ...CLUBFORGE_BRANDING, terms: groupTermsOf(null, DEFAULT_GROUP, locale) };
}

/** Folgt der Sprache. Aufruf ohne Bedingung, auch wenn `m` noch null ist. */
export function useBrandingOf(m: ClubManifest | null): Branding {
  const { locale } = useI18n();
  return brandingOf(m, locale);
}

export const BrandingContext = createContext<Branding>(DEFAULT_BRANDING);

/** Setzt das clubforge-Design für den Teilbaum, auch wenn darüber ein Verein aktiv ist. */
export function ClubforgeScope({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const value = useMemo(() => clubforgeBranding(locale), [locale]);
  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}

export const useBranding = () => useContext(BrandingContext);

/** Begriffe des aktiven Vereins für Texte: `const g = useTerms(); … ${g.the.nom} …` (Satzanfang: `cap(...)`). */
export const useTerms = () => useContext(BrandingContext).terms;
