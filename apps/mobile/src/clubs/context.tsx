/**
 * Verbundene Vereine (SPEC-plattform § 5.3): Liste, aktiver Verein, Wechsel, Hinzufügen und Entfernen. Hält Host,
 * Manifest und Aussehen je Verein; Anmeldung und Datenbank gehören zur Sitzung (src/session.tsx) und werden beim
 * Wechsel neu aufgebaut.
 */
import {
  CLUBFORGE,
  activateClub,
  activeClub,
  addClub,
  type ClubEntry,
  type ClubList,
  type ClubManifest,
  ClubError,
  compareVersions,
  emptyClubList,
  findClub,
  MANIFEST_PATH,
  manifestUrl,
  parseManifest,
  removeClub,
  updateClub,
} from '@clubforge/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { Appearance, Platform, View } from 'react-native';

import { APP_VERSION, MULTI_CLUB, SAME_ORIGIN } from '../config';
import { keepFromBackup } from '../db/files';
import { wipes } from '../db/wipes';
import { useI18n } from '../i18n';
import { clearTempFiles } from '../temp-files';
import { type Branding, BrandingContext, brandingOf, clubforgeBranding, DEFAULT_BRANDING } from './branding';
import { forgetClub, launchColor, loadClubs, saveClubs } from './store';
import { useWebHead } from './web-head';

interface Clubs {
  list: ClubList;
  /** Aktiver Verein; `null` nur, wenn keiner (mehr) verbunden ist. */
  active: ClubEntry | null;
  /** Wechseln und Hinzufügen sind möglich (App mit Mehr-Vereine-Funktion). */
  multi: boolean;
  /** Ist gesetzt, solange „Verein verbinden“ offen ist (optional mit vorausgefüllter Adresse). */
  adding: { host?: string } | null;
  startAdd(host?: string): void;
  cancelAdd(): void;
  switchTo(host: string): void;
  /** Nach gelungenem Login: Verein speichern und aktivieren. */
  connect(host: string, manifest: ClubManifest, memberId: string): void;
  remove(host: string): Promise<void>;
  /** Zuletzt angemeldete Person merken; `null` nach beendeter Sitzung (lokale Daten werden dann nicht mehr geöffnet). */
  rememberMember(host: string, memberId: string | null): void;
  /** Zähler des offenen Vereins merken, für die Vereinsliste, wenn seine Datenbank geschlossen ist */
  setCounts(host: string, counts: Pick<ClubEntry, 'unread' | 'unsent'>): void;
  /** Je Verein, dessen Server eine neuere App verlangt: die Mindestversion (aus dem letzten Abgleich oder dem gespeicherten Manifest). */
  requiredApp(host: string): string | null;
}

const ClubsContext = createContext<Clubs | null>(null);

export function useClubs(): Clubs {
  const c = useContext(ClubsContext);
  if (!c) throw new Error('useClubs außerhalb von ClubProvider');
  return c;
}

/** Lädt und prüft das Manifest eines Vereins; wirft `ClubError`. */
export async function fetchManifest(host: string): Promise<ClubManifest> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  let res: Response;
  try {
    // Web: derselbe Ursprung wie die Seite (Caddy liefert das Manifest und die API); nativ der Host des Vereins
    res = await fetch(SAME_ORIGIN ? MANIFEST_PATH : manifestUrl(host), { headers: { Accept: 'application/json' }, signal: ctl.signal });
  } catch {
    throw new ClubError('unreachable');
  } finally {
    clearTimeout(timer);
  }
  if (res.status >= 500) throw new ClubError('unreachable');
  if (!res.ok) throw new ClubError('invalid_manifest');
  const raw: unknown = await res.json().catch(() => null);
  // Nativ muss das Manifest zum eingegebenen Host passen (API, Rückleitung); im Web ist es derselbe Ursprung
  return parseManifest(raw, APP_VERSION, SAME_ORIGIN ? undefined : host);
}

/**
 * Hintergrund, solange noch nichts bekannt ist: wie das Startbild (Mehrvereins-App) bzw. Vereinsfarbe. Im Web gilt
 * die Farbe des zuletzt gesehenen Manifests, sonst neutrales Papier: dasselbe Image bedient jeden Verein, die
 * Build-Farben sind dort nur ein Rückfall und sollen nie kurz aufblitzen.
 */
export function launchBackground(): string {
  if (Platform.OS === 'web') {
    const cached = launchColor();
    if (cached) return cached;
  } else if (!MULTI_CLUB) return DEFAULT_BRANDING.colors.light.navy;
  return Appearance.getColorScheme() === 'dark' ? CLUBFORGE.night : CLUBFORGE.paper;
}

export function ClubProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<ClubList | null>(null);
  const [adding, setAdding] = useState<{ host?: string } | null>(null);
  const [outdated, setOutdated] = useState<Record<string, string>>({});
  // Web ohne gespeichertes Manifest: bis die Antwort (oder ein Fehler) da ist, kein Vereinsdesign raten
  const [webSettled, setWebSettled] = useState(false);
  const saving = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    keepFromBackup();
    clearTempFiles();
    void wipes.sweep(); // was beim letzten Abmelden liegen blieb, gleich von welchem Verein
    void loadClubs()
      .then(setList)
      .catch(() => setList(emptyClubList()));
  }, []);

  // Änderungen der Reihe nach speichern, damit ein später Schreibvorgang nie einen neueren überholt
  useEffect(() => {
    if (!list) return;
    saving.current = saving.current.then(() => saveClubs(list)).catch(() => undefined);
  }, [list]);

  const apply = useCallback((fn: (l: ClubList) => ClubList) => setList((l) => (l ? fn(l) : l)), []);

  const active = list ? activeClub(list) : null;
  const activeHost = active?.host ?? null;

  // Manifest des aktiven Vereins im Hintergrund auffrischen (Name, Farben, Logo ändern sich selten)
  useEffect(() => {
    // Web hat genau einen Verein (Ursprung der Seite), kennt sein Manifest aber ebenso: Begriffe und Farben
    if ((!MULTI_CLUB && Platform.OS !== 'web') || !activeHost) return;
    let cancelled = false;
    fetchManifest(activeHost)
      .then((m) => {
        if (cancelled) return;
        setWebSettled(true);
        setOutdated((o) => (activeHost in o ? Object.fromEntries(Object.entries(o).filter(([h]) => h !== activeHost)) : o));
        apply((l) => (findClub(l, activeHost) && JSON.stringify(findClub(l, activeHost)?.manifest) !== JSON.stringify(m) ? updateClub(l, activeHost, { manifest: m }) : l));
      })
      .catch((e) => {
        if (!cancelled) setWebSettled(true);
        // Server verlangt eine neuere App: sichtbar machen, nicht still weiterlaufen
        if (e instanceof ClubError && e.code === 'app_too_old' && !cancelled) setOutdated((o) => ({ ...o, [activeHost]: e.detail ?? '' }));
        // sonst offline oder Fehler: das gespeicherte Manifest gilt weiter
      });
    return () => {
      cancelled = true;
    };
  }, [activeHost, apply]);

  const value = useMemo<Clubs | null>(
    () =>
      list && {
        list,
        active,
        multi: MULTI_CLUB,
        adding,
        startAdd: (host) => setAdding({ host }),
        cancelAdd: () => setAdding(null),
        switchTo(host) {
          setAdding(null);
          apply((l) => activateClub(l, host, Date.now()));
        },
        connect(host, manifest, memberId) {
          setAdding(null);
          apply((l) => addClub(l, { host, manifest, member_id: memberId }, Date.now()));
        },
        async remove(host) {
          await forgetClub(host);
          apply((l) => removeClub(l, host));
        },
        rememberMember: (host, memberId) => apply((l) => (findClub(l, host)?.member_id === memberId ? l : updateClub(l, host, { member_id: memberId }))),
        requiredApp(host) {
          if (host in outdated) return outdated[host];
          const min = findClub(list, host)?.manifest?.min_app_version;
          return min && compareVersions(APP_VERSION, min) < 0 ? min : null;
        },
        setCounts: (host, counts) =>
          apply((l) => {
            const c = findClub(l, host);
            return c?.unread === counts.unread && c.unsent === counts.unsent ? l : updateClub(l, host, counts);
          }),
      },
    [list, active, adding, apply, outdated],
  );

  const { locale } = useI18n();
  const branding = useMemo<Branding>(
    () => (!active && MULTI_CLUB ? clubforgeBranding(locale) : brandingOf(active?.manifest ?? null, locale)),
    [active, active?.manifest, locale],
  );
  useWebHead(active?.manifest ?? null);
  const awaitingManifest = Platform.OS === 'web' && !!active && !active.manifest && !webSettled;
  if (!value || awaitingManifest) return <View style={{ flex: 1, backgroundColor: launchBackground() }} />; // kurz: Liste bzw. Manifest werden gelesen
  return (
    <ClubsContext.Provider value={value}>
      <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>
    </ClubsContext.Provider>
  );
}
