/**
 * Vereinskonfiguration auf dem Gerät (SPEC-plattform § 4.2/4.3): aus der synchronisierten Tabelle `club_setting`, bis
 * zum ersten Sync aus dem Instanz-Manifest. Legt Begriffe und Marke über das Branding des Manifests (Änderungen der
 * Admins wirken ohne Neuladen) und stellt die Modulschalter bereit.
 *
 *   const t = useAllTerms();  // t.event.other → „Termine“
 *   const on = useModules();  // on.rides → Mitfahrten zeigen
 *
 * Was die Verwaltung gesendet hat, gilt sofort (`useMarkConfigSent`), bis der Sync diesen Stand erreicht
 * (`settlePending` über `updated_at`); sonst sähe ein Schalter bis zum Sync noch den alten Stand.
 */
import {
  brandColors,
  type AllTerms,
  allTermsOf,
  apiBase,
  type ClubConfig,
  type ConfigKey,
  configUpdatedAt,
  CUSTOM_FONT,
  DEFAULT_GROUP,
  isBrandFont,
  isColorScheme,
  isSchemeDefault,
  keepUnchanged,
  type ModuleKey,
  type Modules,
  modulesOf,
  parseClubConfig,
  PENDING_CONFIG_MS,
  type PendingConfig,
  settlePending,
  withPending,
} from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { type Branding, BrandingContext, useBranding } from './clubs/branding';
import { useClubs } from './clubs/context';
import { useI18n } from './i18n';

interface ClubConfigValue {
  config: ClubConfig;
  terms: AllTerms;
  modules: Modules;
  /** Der gespeicherte Stand ist gelesen; vorher sähe die Verwaltung leere Formulare. */
  loaded: boolean;
  /** Gesendeten Wert sofort wirken lassen (`undefined` = zurückgesetzt), bis der Sync `updatedAt` erreicht. */
  markSent: (key: ConfigKey, value: object | undefined, updatedAt?: string) => void;
}

const ClubConfigContext = createContext<ClubConfigValue>({ config: {}, terms: allTermsOf(null), modules: modulesOf(null), loaded: true, markSent: () => undefined });

export function ClubConfigProvider({ children }: { children: ReactNode }) {
  const { active } = useClubs();
  const manifest = active?.manifest ?? null;
  const outer = useBranding();
  const { locale } = useI18n();
  const { data, isLoading } = useQuery<{ key: string; value: string; updated_at: string }>('SELECT key, value, updated_at FROM club_setting');
  const synced = useMemo(() => parseClubConfig(data), [data]);
  const syncedAt = useMemo(() => configUpdatedAt(data), [data]);
  const [pending, setPending] = useState<PendingConfig>({});
  const markSent = useCallback(
    (key: ConfigKey, v: object | undefined, updatedAt?: string) => setPending((p) => ({ ...p, [key]: { value: v, updatedAt, at: Date.now() } })),
    [],
  );
  // Erledigtes abräumen, sobald der Sync nachzieht; spätestens nach der Frist noch einmal prüfen
  useEffect(() => {
    setPending((p) => settlePending(synced, syncedAt, p, Date.now()));
    if (Object.keys(pending).length === 0) return;
    const h = setTimeout(() => setPending((p) => settlePending(synced, syncedAt, p, Date.now())), PENDING_CONFIG_MS + 100);
    return () => clearTimeout(h);
  }, [synced, syncedAt, pending]);
  const last = useRef<ClubConfig>({});
  const value = useMemo<ClubConfigValue>(() => {
    const config = (last.current = keepUnchanged(last.current, withPending(synced, pending)));
    return {
      config,
      terms: allTermsOf(
        manifest,
        config,
        outer.clubforge ? DEFAULT_GROUP : { one: outer.terms.one, other: outer.terms.other, gender: outer.terms.gender },
        locale,
      ),
      modules: modulesOf(manifest, config),
      loaded: !isLoading,
      markSent,
    };
  }, [synced, pending, manifest, outer, markSent, locale, isLoading]);
  const branding = useMemo<Branding>(() => {
    const b = value.config.brand ?? {};
    const asset = (sha?: string) => (sha && manifest ? `${apiBase(manifest)}/api/v1/branding/${sha}` : undefined);
    return {
      ...outer,
      name: b.name ?? outer.name,
      logo: asset(b.logo) ?? outer.logo,
      terms: value.terms.group,
      // Die Schrift der Instanz nur, solange der Server sie anbietet (Manifest), sonst der Startwert
      font: isBrandFont(b.font) && (b.font !== CUSTOM_FONT || outer.customFont) ? b.font : outer.font,
      scheme: isColorScheme(b.scheme) ? b.scheme : outer.scheme,
      schemeDefault: isSchemeDefault(b.scheme_default) ? b.scheme_default : outer.schemeDefault,
      colors: brandColors(outer.colors, b),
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
export const useConfigLoaded = () => useContext(ClubConfigContext).loaded;
export const useModules = () => useContext(ClubConfigContext).modules;
export const useModule = (key: ModuleKey) => useContext(ClubConfigContext).modules[key];
/** Für die Verwaltung: nach einem erfolgreichen `config.set`/`config.unset` den Wert sofort wirken lassen. */
export const useMarkConfigSent = () => useContext(ClubConfigContext).markSent;
