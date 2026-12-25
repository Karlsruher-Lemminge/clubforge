/** App: Dateien, die noch zu löschen sind (`Wipes` in core). Gespeichert ist nur der Dateiname, neben der Vereinsliste. */
import * as SecureStore from 'expo-secure-store';

const KEY = 'cf.wipe';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
let files: string[] | null = null;

// Synchron: Endet die App gleich nach dem Abmelden, steht der Eintrag schon
function read(): string[] {
  if (files) return files;
  try {
    const raw: unknown = JSON.parse(SecureStore.getItem(KEY, OPTIONS) ?? '[]');
    files = Array.isArray(raw) ? raw.filter((f): f is string => typeof f === 'string') : [];
  } catch {
    return []; // Schlüsselbund noch gesperrt: beim nächsten Zugriff wieder lesen
  }
  return files;
}

function write(next: string[]): void {
  files = next;
  try {
    SecureStore.setItem(KEY, JSON.stringify(next), OPTIONS);
  } catch {
    // gilt dann bis zum Ende der App
  }
}

export const wipeMarks = {
  add: (file: string): void => {
    if (!read().includes(file)) write([...read(), file]);
  },
  remove: (file: string): void => {
    if (read().includes(file)) write(read().filter((f) => f !== file));
  },
  list: (): string[] => [...read()],
};

/** Nur ein Prozess, `Wipes` ordnet die Zugriffe selbst. */
export const fileLock = <T>(_file: string, fn: () => Promise<T>): Promise<T> => fn();
