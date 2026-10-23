/**
 * Darstellung dieses Geräts (SPEC-darstellung § 6, Stand v0.3): hell/dunkel und „Gut lesbar“. Gilt für alle Vereine auf
 * dem Gerät, der Server erfährt nichts davon. Legt die Marke des Vereins das Farbschema fest (`scheme` `dark`/`light`),
 * gilt das vor der Wahl der Person; „Gut lesbar“ kann kein Verein sperren (F-DAR-02 AK3). Ohne eigene Wahl gilt der
 * Start des jeweiligen Vereins (`club`, F-DAR-02 AK4).
 */
import { resolveDark, type SchemeDefault, type SchemePref } from '@clubforge/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useColorScheme } from 'react-native';

import { useBranding } from './clubs/branding';
import { loadDisplay, saveDisplay } from './display-store';

export type { SchemePref };
export interface DisplayPrefs {
  scheme: SchemePref;
  readable: boolean;
}

export const DEFAULT_DISPLAY: DisplayPrefs = { scheme: 'club', readable: false };
/** Textgröße bei „Gut lesbar“ (SPEC-darstellung § 2: „Groß“). Die Textgröße des Systems wirkt zusätzlich. */
export const READABLE_SCALE = 1.18;

function parse(raw: string | null): DisplayPrefs {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<DisplayPrefs>) : {};
    return {
      scheme: v.scheme === 'light' || v.scheme === 'dark' || v.scheme === 'system' ? v.scheme : 'club',
      readable: v.readable === true,
    };
  } catch {
    return DEFAULT_DISPLAY;
  }
}

const DisplayContext = createContext<{ prefs: DisplayPrefs; set: (p: Partial<DisplayPrefs>) => void }>({
  prefs: DEFAULT_DISPLAY,
  set: () => {},
});

export function DisplayProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(DEFAULT_DISPLAY);
  useEffect(() => {
    void loadDisplay().then((raw) => setPrefs(parse(raw)));
  }, []);
  const set = useCallback((p: Partial<DisplayPrefs>) => {
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      void saveDisplay(JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);
  const value = useMemo(() => ({ prefs, set }), [prefs, set]);
  return <DisplayContext.Provider value={value}>{children}</DisplayContext.Provider>;
}

export const useDisplay = () => useContext(DisplayContext);

/**
 * Was die Person auf der Seite „Darstellung“ sieht: Wahl des Vereins nur, wenn sein Start nicht „wie das Gerät“ ist
 * (sonst wären beide gleich), und welche davon gewählt ist.
 */
export function schemeChoices(schemeDefault: SchemeDefault, pref: SchemePref): { options: SchemePref[]; value: SchemePref } {
  if (schemeDefault === 'system') return { options: ['system', 'light', 'dark'], value: pref === 'club' ? 'system' : pref };
  return { options: ['club', 'light', 'dark', 'system'], value: pref };
}

/** Dunkel? Festlegung der Marke vor der Wahl der Person vor dem Start des Vereins vor dem Gerät. */
export function useIsDark(): boolean {
  const brand = useBranding();
  const { prefs } = useDisplay();
  return resolveDark(brand, prefs.scheme, useColorScheme() === 'dark');
}
