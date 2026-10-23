/** Darstellung dieses Geräts (Farbschema, „Gut lesbar“) im Schlüsselbund, gleiches Schloss wie die Sprache. */
import * as SecureStore from 'expo-secure-store';

const KEY = 'cf.display';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function loadDisplay(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(KEY);
  } catch {
    return null;
  }
}

export async function saveDisplay(raw: string): Promise<void> {
  await SecureStore.setItemAsync(KEY, raw, OPTIONS);
}
