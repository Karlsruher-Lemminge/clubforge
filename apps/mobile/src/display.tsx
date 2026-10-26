/**
 * Darstellung dieses Geräts (SPEC-darstellung § 3): hell/dunkel, „Gut lesbar“ und die Ansicht („Standard“ oder „Minimalistisch“,
 * F-DAR-04). Gilt für alle Vereine auf dem Gerät, der Server erfährt nichts davon. Legt die Marke des Vereins das Farbschema fest (`scheme` `dark`/`light`),
 * gilt das vor der Wahl der Person; „Gut lesbar“ kann kein Verein sperren (F-DAR-02 AK3). Ohne eigene Wahl gilt der
 * Start des jeweiligen Vereins (`club`, F-DAR-02 AK4).
 */
import { resolveDark, type SchemeDefault, type SchemePref } from '@clubforge/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform, useColorScheme } from 'react-native';

import { useBranding } from './clubs/branding';
import { loadDisplay, saveDisplay } from './display-store';

export type { SchemePref };
/** Aufbau der Bildschirme: „Startblock“ (Standard) oder „Minimalistisch“ (Tage groß getrennt, Termine als farbige Zeilen). */
export type DisplayView = 'standard' | 'calm';
export interface DisplayPrefs {
  scheme: SchemePref;
  readable: boolean;
  view: DisplayView;
}

export const DEFAULT_DISPLAY: DisplayPrefs = { scheme: 'club', readable: false, view: 'standard' };
/** Textgröße bei „Gut lesbar“ (SPEC-darstellung § 2: „Groß“). Die Textgröße des Systems wirkt zusätzlich. */
export const READABLE_SCALE = 1.18;

function parse(raw: string | null): DisplayPrefs {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<DisplayPrefs>) : {};
    return {
      scheme: v.scheme === 'light' || v.scheme === 'dark' || v.scheme === 'system' ? v.scheme : 'club',
      readable: v.readable === true,
      view: v.view === 'calm' ? 'calm' : 'standard',
    };
  } catch {
    return DEFAULT_DISPLAY;
  }
}

interface DisplayState {
  prefs: DisplayPrefs;
  set: (p: Partial<DisplayPrefs>) => void;
  /** Gespeicherter Stand gelesen; vorher gilt der Standard. */
  loaded: boolean;
  /**
   * Auf diesem Gerät schon gewählt (F-DAR-04 AK1): Es gibt einen gespeicherten Stand. Geräte, die vor der Ansicht „Minimalistisch“
   * schon hell/dunkel oder „Gut lesbar“ gespeichert haben, zählen als gewählt.
   */
  chosen: boolean;
}

const DisplayContext = createContext<DisplayState>({ prefs: DEFAULT_DISPLAY, set: () => {}, loaded: true, chosen: true });

export function DisplayProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(DEFAULT_DISPLAY);
  const [stored, setStored] = useState<{ loaded: boolean; chosen: boolean }>({ loaded: false, chosen: false });
  useEffect(() => {
    void loadDisplay().then((raw) => {
      setPrefs(parse(raw));
      setStored({ loaded: true, chosen: raw !== null });
    });
  }, []);
  // Jede Änderung speichert den ganzen Stand, auch „Standard“ bei der ersten Wahl: Danach gilt das Gerät als gewählt
  const set = useCallback((p: Partial<DisplayPrefs>) => {
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      void saveDisplay(JSON.stringify(next)).catch(() => {});
      return next;
    });
    setStored({ loaded: true, chosen: true });
  }, []);
  const value = useMemo(() => ({ prefs, set, ...stored }), [prefs, set, stored]);
  useFocusOnlyByKeyboard(prefs.view === 'calm');
  return <DisplayContext.Provider value={value}>{children}</DisplayContext.Provider>;
}

/**
 * „Minimalistisch“ im Browser: Fokusring nur bei Bedienung mit der Tastatur (`:focus-visible`), nicht nach einem
 * Mausklick. react-native-web setzt den Ring als Stil am Element; die Regel mit `!important` überstimmt ihn.
 */
function useFocusOnlyByKeyboard(on: boolean) {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const id = 'cf-focus-visible';
    if (!document.getElementById(id)) {
      const style = document.createElement('style');
      style.id = id;
      style.textContent = 'html[data-cf-view="calm"] :focus:not(:focus-visible){outline-style:none !important}';
      document.head.appendChild(style);
    }
    if (on) document.documentElement.dataset.cfView = 'calm';
    else delete document.documentElement.dataset.cfView;
  }, [on]);
}

export const useDisplay = () => useContext(DisplayContext);

/**
 * Vorschau einer Darstellung, ohne sie zu wählen: Theme und Schrift darin folgen `prefs` (Auswahl beim ersten Start,
 * Seite „Darstellung“).
 */
export function DisplayPreview({ prefs, children }: { prefs: Partial<DisplayPrefs>; children: ReactNode }) {
  const outer = useContext(DisplayContext);
  const value = useMemo(() => ({ ...outer, prefs: { ...outer.prefs, ...prefs }, set: () => {} }), [outer, prefs]);
  return <DisplayContext.Provider value={value}>{children}</DisplayContext.Provider>;
}

/** Die vier Darstellungen, die zur Wahl stehen (F-DAR-04): Aufbau „Standard“ oder „Minimalistisch“, jeweils auch „Gut lesbar“. */
export type DisplayLook = 'standard' | 'readable' | 'calm' | 'calmReadable';
export const LOOKS: DisplayLook[] = ['standard', 'readable', 'calm', 'calmReadable'];
export const LOOK_PREFS: Record<DisplayLook, Pick<DisplayPrefs, 'readable' | 'view'>> = {
  standard: { readable: false, view: 'standard' },
  readable: { readable: true, view: 'standard' },
  calm: { readable: false, view: 'calm' },
  calmReadable: { readable: true, view: 'calm' },
};
export const lookOf = (p: DisplayPrefs): DisplayLook =>
  p.view === 'calm' ? (p.readable ? 'calmReadable' : 'calm') : p.readable ? 'readable' : 'standard';

/** Ansicht „Minimalistisch“ (F-DAR-04)? */
export const useCalm = () => useContext(DisplayContext).prefs.view === 'calm';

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
