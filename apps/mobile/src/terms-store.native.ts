/** Zustimmung zu den Nutzungsbedingungen auf diesem Gerät (core `termsRecord`), gleiches Schloss wie die Sprache. */
import * as SecureStore from 'expo-secure-store';

const KEY = 'cf.terms';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function loadTerms(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(KEY);
  } catch {
    return null;
  }
}

export async function saveTerms(raw: string | null): Promise<void> {
  if (raw === null) await SecureStore.deleteItemAsync(KEY);
  else await SecureStore.setItemAsync(KEY, raw, OPTIONS);
}
