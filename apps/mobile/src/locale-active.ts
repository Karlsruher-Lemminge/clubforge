/**
 * Aktive Sprache außerhalb von React, damit `fetchJson` den Header setzen kann, ohne die Sitzung zu importieren.
 * Eine ausdrückliche Wahl (dirty) darf ein später eintreffender Sync nicht überschreiben.
 */
import { type Locale, pickLocale } from '@clubforge/core';

let current: Locale = 'de';
let dirty = false;
let persist: ((locale: Locale) => void) | null = null;

export function activeLocale(): Locale {
  return current;
}

export function setActiveLocale(locale: Locale): void {
  current = locale;
}

export function localeDirty(): boolean {
  return dirty;
}

export function markLocaleDirty(value = true): void {
  dirty = value;
}

/** Die Sitzung registriert das Hochladen (`member_locale.set`). Vor der Anmeldung ist es leer. */
export function registerLocalePersist(fn: ((locale: Locale) => void) | null): void {
  persist = fn;
}

export function persistLocale(locale: Locale): void {
  persist?.(locale);
}

/** `navigator.language`, sonst Intl. Playwright setzt beides auf de-DE, die Tests bleiben Deutsch. */
export function deviceLocale(): Locale {
  let tag: string | undefined;
  if (typeof navigator !== 'undefined' && navigator.language) tag = navigator.language;
  else {
    try {
      tag = Intl.DateTimeFormat().resolvedOptions().locale;
    } catch {
      tag = undefined;
    }
  }
  return pickLocale(tag, 'de');
}
