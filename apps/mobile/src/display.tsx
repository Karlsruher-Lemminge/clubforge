/**
 * Darstellung dieses Geräts (SPEC-darstellung § 3): hell/dunkel und „Gut lesbar“. Gilt für alle Vereine auf dem Gerät, der Server erfährt nichts davon. Legt die Marke des Vereins das Farbschema fest (`scheme` `dark`/`light`),
 * gilt das vor der Wahl der Person; „Gut lesbar“ kann kein Verein sperren (F-DAR-02 AK3). Ohne eigene Wahl gilt der
 * Start des jeweiligen Vereins (`club`, F-DAR-02 AK4).
 */
import { CHAT_SORTS, type ChatSort, GROUP_SORTS, type GroupSort, resolveDark, type SchemeDefault, type SchemePref } from '@clubforge/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, useColorScheme } from 'react-native';

import { useBranding } from './clubs/branding';
import { loadDisplay, saveDisplay } from './display-store';

export type { SchemePref };
export interface DisplayPrefs {
  scheme: SchemePref;
  readable: boolean;
  /** Reihenfolge der Gruppenliste; `null`: Standard (`groupSortFor`) */
  groupSort: GroupSort | null;
  /** Reihenfolge der Chat-Liste */
  chatSort: ChatSort;
}

export const DEFAULT_DISPLAY: DisplayPrefs = { scheme: 'club', readable: false, groupSort: null, chatSort: 'activity' };
/** Textgröße bei „Gut lesbar“ (SPEC-darstellung § 2: „Groß“). Die Textgröße des Systems wirkt zusätzlich. */
export const READABLE_SCALE = 1.18;

function safe(raw: string): object | null {
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function parse(raw: string | null): DisplayPrefs {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<DisplayPrefs>) : {};
    return {
      scheme: v.scheme === 'light' || v.scheme === 'dark' || v.scheme === 'system' ? v.scheme : 'club',
      readable: v.readable === true,
      groupSort: GROUP_SORTS.find((s) => s === v.groupSort) ?? null,
      chatSort: CHAT_SORTS.find((s) => s === v.chatSort) ?? 'activity',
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
   * Auf diesem Gerät schon gewählt (F-DAR-04 AK1): Es gibt einen gespeicherten Stand. Die frühere Ansicht „Minimalistisch“
   * (`view`, bis 0.8.9) liest `parse` nicht mehr: Es gilt der Standard, „Gut lesbar“ bleibt.
   */
  chosen: boolean;
}

const DisplayContext = createContext<DisplayState>({ prefs: DEFAULT_DISPLAY, set: () => {}, loaded: true, chosen: true });

export function DisplayProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(DEFAULT_DISPLAY);
  const [stored, setStored] = useState<{ loaded: boolean; chosen: boolean }>({ loaded: false, chosen: false });
  const chosen = useRef(false);
  useEffect(() => {
    void loadDisplay().then((raw) => {
      setPrefs(parse(raw));
      setStored({ loaded: true, chosen: raw !== null && 'scheme' in (safe(raw) ?? {}) });
      chosen.current = raw !== null && 'scheme' in (safe(raw) ?? {});
    });
  }, []);
  // Jede Änderung speichert den ganzen Stand, auch „Standard“ bei der ersten Wahl: Danach gilt das Gerät als gewählt
  // (die Reihenfolge von Gruppen und Chats allein ist keine Wahl der Darstellung)
  const set = useCallback((p: Partial<DisplayPrefs>) => {
    if ('scheme' in p || 'readable' in p) chosen.current = true;
    const picked = chosen.current;
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      void saveDisplay(JSON.stringify(picked ? next : { groupSort: next.groupSort, chatSort: next.chatSort })).catch(() => {});
      return next;
    });
    setStored({ loaded: true, chosen: picked });
  }, []);
  const value = useMemo(() => ({ prefs, set, ...stored }), [prefs, set, stored]);
  useEffect(focusOnlyByKeyboard, []);
  return <DisplayContext.Provider value={value}>{children}</DisplayContext.Provider>;
}

/**
 * Im Browser den Fokusring nur bei Bedienung mit der Tastatur zeigen (`:focus-visible`), nicht nach einem Mausklick.
 * react-native-web setzt den Ring als Stil am Element; die Regel mit `!important` überstimmt ihn.
 */
function focusOnlyByKeyboard() {
  const id = 'cf-focus-visible';
  if (Platform.OS !== 'web' || typeof document === 'undefined' || document.getElementById(id)) return;
  const style = document.createElement('style');
  style.id = id;
  // `ringInside` (ui/theme.ts): in Behältern, die abschneiden, liegt der Ring innen
  style.textContent = ':focus:not(:focus-visible){outline-style:none !important}[data-ring="inside"] :focus-visible{outline-offset:-2px !important}';
  document.head.appendChild(style);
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

/** Die Darstellungen, die zur Wahl stehen (F-DAR-04). */
export type DisplayLook = 'standard' | 'readable';
export const LOOKS: DisplayLook[] = ['standard', 'readable'];
export const LOOK_PREFS: Record<DisplayLook, Pick<DisplayPrefs, 'readable'>> = { standard: { readable: false }, readable: { readable: true } };
export const lookOf = (p: DisplayPrefs): DisplayLook => (p.readable ? 'readable' : 'standard');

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
