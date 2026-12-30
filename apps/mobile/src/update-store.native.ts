/** Merker zum Hinweis „Neue Version“ je Gerät, im gleichen Schloss wie die Sprache (locale-store.native.ts). */
import * as SecureStore from 'expo-secure-store';

export type UpdateNote = 'later' | 'seen';

const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function loadNote(k: UpdateNote): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(`cf.update.${k}`);
  } catch {
    return null;
  }
}

export async function saveNote(k: UpdateNote, value: string): Promise<void> {
  await SecureStore.setItemAsync(`cf.update.${k}`, value, OPTIONS).catch(() => undefined);
}
