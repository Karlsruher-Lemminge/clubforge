/**
 * Sprache der Oberfläche. Standard ist das Gerät, eine gespeicherte Wahl gewinnt, nach der Anmeldung die
 * Festlegung auf dem Server (`member_setting.locale`), solange hier niemand gerade umschaltet.
 */
import { type Locale, translate, type TranslateVars } from '@clubforge/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';

import { errorText } from './online';
import { activeLocale, deviceLocale, localeDirty, markLocaleDirty, persistLocale, setActiveLocale } from './locale-active';
import { loadLocale, saveLocale } from './locale-store';

interface I18nValue {
  locale: Locale;
  t: (key: string, vars?: TranslateVars, fallback?: string) => string;
  chooseLocale: (next: Locale) => void;
  /** NULL vom Server heißt: keine Festlegung, die lokale Wahl bleibt. */
  applyRemote: (remote: string | null | undefined) => void;
}

const I18nContext = createContext<I18nValue>({
  locale: 'de',
  t: (key, vars, fallback) => translate('de', key, vars, fallback),
  chooseLocale: () => undefined,
  applyRemote: () => undefined,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(() => {
    const initial = deviceLocale();
    setActiveLocale(initial);
    return initial;
  });

  useEffect(() => {
    let cancel = false;
    void loadLocale().then((stored) => {
      if (cancel || !stored || localeDirty()) return;
      setLocale(stored);
      setActiveLocale(stored);
    });
    return () => {
      cancel = true;
    };
  }, []);

  // Sprache der Seite für Silbentrennung und Screenreader
  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') document.documentElement.lang = locale;
  }, [locale]);

  const chooseLocale = useCallback((next: Locale) => {
    markLocaleDirty(true);
    setLocale(next);
    setActiveLocale(next);
    void saveLocale(next);
    persistLocale(next);
  }, []);

  const applyRemote = useCallback((remote: string | null | undefined) => {
    if (remote !== 'de' && remote !== 'en') return;
    if (localeDirty()) {
      if (remote === activeLocale()) markLocaleDirty(false);
      return;
    }
    setLocale(remote);
    setActiveLocale(remote);
    void saveLocale(remote);
  }, []);

  const t = useCallback((key: string, vars?: TranslateVars, fallback?: string) => translate(locale, key, vars, fallback), [locale]);
  const value = useMemo(() => ({ locale, t, chooseLocale, applyRemote }), [locale, t, chooseLocale, applyRemote]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  return useContext(I18nContext);
}

/** Fehlermeldung in der aktuellen Sprache. Liegt hier, damit `online.ts` die Oberfläche nicht importiert. */
export function useErrorText(): (e: unknown) => string {
  const { locale } = useI18n();
  return useCallback((e: unknown) => errorText(e, locale), [locale]);
}
