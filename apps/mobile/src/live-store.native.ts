/** Wie live-store.ts, im Schlüsselbund: Die Kennung der Freigabe berechtigt zum Senden. */
import * as SecureStore from 'expo-secure-store';

const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export function readShares(me: string): string | null {
  try {
    return SecureStore.getItem(`cf-live.${me}`, OPTIONS);
  } catch {
    return null;
  }
}

export function writeShares(me: string, value: string | null): void {
  void (value ? SecureStore.setItemAsync(`cf-live.${me}`, value, OPTIONS) : SecureStore.deleteItemAsync(`cf-live.${me}`, OPTIONS)).catch(() => undefined);
}
