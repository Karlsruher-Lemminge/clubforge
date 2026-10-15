/**
 * Vereinskonfiguration auf dem Gerät (SPEC-plattform § 4.2/4.3): aus der synchronisierten Tabelle `club_setting`, bis
 * zum ersten Sync aus dem Instanz-Manifest. Legt Begriffe und Marke über das Branding des Manifests (Änderungen der
 * Admins wirken ohne Neuladen) und stellt die Modulschalter bereit.
 *
 *   const t = useAllTerms();  // t.event.other → „Termine“
 *   const on = useModules();  // on.rides → Mitfahrten zeigen
 */
import { type AllTerms, allTermsOf, apiBase, type ClubConfig, DEFAULT_GROUP, type ModuleKey, type Modules, modulesOf, parseClubConfig } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { createContext, type ReactNode, useContext, useMemo } from 'react';

import { type Branding, BrandingContext, useBranding } from './clubs/branding';
import { useClubs } from './clubs/context';

interface ClubConfigValue {
  config: ClubConfig;
  terms: AllTerms;
  modules: Modules;
}

const ClubConfigContext = createContext<ClubConfigValue>({ config: {}, terms: allTermsOf(null), modules: modulesOf(null) });

export function ClubConfigProvider({ children }: { children: ReactNode }) {
  const { active } = useClubs();
  const manifest = active?.manifest ?? null;
  const outer = useBranding();
  const { data } = useQuery<{ key: string; value: string }>('SELECT key, value FROM club_setting');
  const value = useMemo<ClubConfigValue>(() => {
    const config = parseClubConfig(data);
    return { config, terms: allTermsOf(manifest, config, outer.clubforge ? DEFAULT_GROUP : { one: outer.terms.one, other: outer.terms.other, gender: outer.terms.gender }), modules: modulesOf(manifest, config) };
  }, [data, manifest, outer]);
  const branding = useMemo<Branding>(() => {
    const b = value.config.brand ?? {};
    const asset = (sha?: string) => (sha && manifest ? `${apiBase(manifest)}/api/v1/branding/${sha}` : undefined);
    const set = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'string')) as Partial<T>;
    return {
      ...outer,
      name: b.name ?? outer.name,
      logo: asset(b.logo) ?? outer.logo,
      terms: value.terms.group,
      colors: {
        light: { ...outer.colors.light, ...set({ primary: b.primary, navy: b.dark, accent: b.accent, signal: b.signal }) },
        dark: {
          ...outer.colors.dark,
          ...set({ primary: b.primary_dark ?? b.accent, navy: b.header_dark, accent: b.accent, signal: b.signal_dark, background: b.dark }),
        },
      },
    };
  }, [outer, value, manifest]);
  return (
    <ClubConfigContext.Provider value={value}>
      <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>
    </ClubConfigContext.Provider>
  );
}

export const useClubConfig = () => useContext(ClubConfigContext).config;
/** Alle Begriffe des Vereins (Gruppe, Abteilung, Mitglied, Termin, Kanal, Thema) samt Artikeln und Fällen. */
export const useAllTerms = () => useContext(ClubConfigContext).terms;
export const useModules = () => useContext(ClubConfigContext).modules;
export const useModule = (key: ModuleKey) => useContext(ClubConfigContext).modules[key];
