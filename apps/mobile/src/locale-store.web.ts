/** Gewählte Sprache im Browser, Geschwister von `cf-club-manifest`. */
import type { Locale } from '@clubforge/core';

const KEY = 'cf-locale';

export async function loadLocale(): Promise<Locale | null> {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'de' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}

export async function saveLocale(locale: Locale): Promise<void> {
  try {
    window.localStorage.setItem(KEY, locale);
  } catch {
    // privater Modus: die Wahl gilt bis zum Neuladen, das Gerät entscheidet danach wieder
  }
}
