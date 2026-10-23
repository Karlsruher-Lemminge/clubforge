/**
 * Darstellung dieses Geräts (SPEC-darstellung § 6, Stand v0.3): hell/dunkel und „Gut lesbar“. Gilt für alle Vereine auf
 * dem Gerät, der Server erfährt nichts davon. Legt die Marke des Vereins das Farbschema fest (`scheme` `dark`/`light`),
 * gilt das vor der Wahl der Person; „Gut lesbar“ kann kein Verein sperren (F-DAR-02 AK3).
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useColorScheme } from 'react-native';

import { useBranding } from './clubs/branding';
import { loadDisplay, saveDisplay } from './display-store';

export type SchemePref = 'system' | 'light' | 'dark';
export interface DisplayPrefs {
  scheme: SchemePref;
  readable: boolean;
}

export const DEFAULT_DISPLAY: DisplayPrefs = { scheme: 'system', readable: false };
/** Textgröße bei „Gut lesbar“ (SPEC-darstellung § 2: „Groß“). Die Textgröße des Systems wirkt zusätzlich. */
export const READABLE_SCALE = 1.18;

function parse(raw: string | null): DisplayPrefs {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<DisplayPrefs>) : {};
    return {
      scheme: v.scheme === 'light' || v.scheme === 'dark' ? v.scheme : 'system',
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

/** Dunkel? Festlegung der Marke vor der Wahl der Person vor dem System. */
export function useIsDark(): boolean {
  const { scheme } = useBranding();
  const { prefs } = useDisplay();
  const os = useColorScheme() === 'dark';
  if (scheme === 'dark') return true;
  if (scheme === 'light') return false;
  return prefs.scheme === 'system' ? os : prefs.scheme === 'dark';
}
