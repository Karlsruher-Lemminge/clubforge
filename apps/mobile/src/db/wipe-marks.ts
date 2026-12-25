/**
 * Web und Desktop: Dateien, die noch zu löschen sind (`Wipes` in core). Ein Eintrag je Datei, damit sich zwei Tabs nicht
 * gegenseitig überschreiben. Gespeichert ist nur der Dateiname.
 */
const PREFIX = 'cf-wipe.';
/** Ersatz bei gesperrtem Speicher; gilt dann nur, bis die Seite neu lädt */
const memory = new Set<string>();

export const wipeMarks = {
  add(file: string): void {
    memory.add(file);
    try {
      window.localStorage.setItem(PREFIX + file, '1');
      memory.delete(file); // ab hier zählt, was alle Tabs sehen
    } catch {
      // Speicher voll oder gesperrt
    }
  },
  remove(file: string): void {
    memory.delete(file);
    try {
      window.localStorage.removeItem(PREFIX + file);
    } catch {
      // Speicher gesperrt
    }
  },
  list(): string[] {
    const files = new Set(memory);
    try {
      for (const key of Object.keys(window.localStorage)) if (key.startsWith(PREFIX)) files.add(key.slice(PREFIX.length));
    } catch {
      // Speicher gesperrt
    }
    return [...files];
  },
};

/** Zwischen Tabs. Endet der Tab, gibt der Browser die Sperre frei; ohne Web Locks (`tauri://`) gibt es nur ein Fenster. */
export const fileLock = async <T>(file: string, fn: () => Promise<T>): Promise<T> => {
  const locks = (navigator as { locks?: LockManager }).locks;
  return locks ? await locks.request(`cf-wipe.${file}`, fn) : fn();
};
