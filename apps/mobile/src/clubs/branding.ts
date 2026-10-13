/** Aussehen des aktiven Vereins: aus dem Manifest, sonst aus der Build-Konfiguration (`CLUB`). */
import { type ClubManifest, DEFAULT_COLORS, type ThemeColors } from '@clubforge/core';
import { createContext, useContext } from 'react';

import { CLUB } from '../config';

export interface Branding {
  name: string;
  /** Weißes Logo für Navy-Grund; `null` heißt: Wortmarke in Fjalla One. */
  logo: string | null;
  colors: { light: ThemeColors; dark: ThemeColors };
  groupOne: string;
  groupOther: string;
}

export const DEFAULT_BRANDING: Branding = {
  name: CLUB.name,
  logo: CLUB.logo ?? null,
  colors: {
    light: { primary: CLUB.primary, navy: CLUB.dark, accent: CLUB.accent, signal: CLUB.signal },
    dark: { ...DEFAULT_COLORS.dark, primary: CLUB.accent, accent: CLUB.accent, background: CLUB.dark },
  },
  groupOne: 'Rudel',
  groupOther: 'Rudel',
};

export function brandingOf(m: ClubManifest | null): Branding {
  if (!m) return DEFAULT_BRANDING;
  const terms = m.terms.de ?? {};
  return {
    name: m.club.name,
    logo: m.club.logo ?? m.club.wordmark.dark,
    colors: m.theme,
    groupOne: terms['group.one'] ?? DEFAULT_BRANDING.groupOne,
    groupOther: terms['group.other'] ?? DEFAULT_BRANDING.groupOther,
  };
}

export const BrandingContext = createContext<Branding>(DEFAULT_BRANDING);

export const useBranding = () => useContext(BrandingContext);
