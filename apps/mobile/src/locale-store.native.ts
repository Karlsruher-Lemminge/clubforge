/** Gewählte Sprache im Schlüsselbund, gleiches Schloss wie die Vereinsliste. */
import type { Locale } from '@clubforge/core';
import * as SecureStore from 'expo-secure-store';

const KEY = 'cf.locale';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function loadLocale(): Promise<Locale | null> {
  try {
    const v = await SecureStore.getItemAsync(KEY);
    return v === 'de' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}

export async function saveLocale(locale: Locale): Promise<void> {
  await SecureStore.setItemAsync(KEY, locale, OPTIONS);
}
