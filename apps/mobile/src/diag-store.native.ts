/**
 * Speicher des Protokolls auf dem Handy (packages/core/src/diag-log.ts): je Schlüssel eine Datei im Cache-Ordner. Der ist
 * privat, steht in keinem Backup und darf vom System geleert werden. Synchron, damit ein Absturz noch hineinkommt.
 */
import type { DiagStore } from '@clubforge/core';
import { File, Paths } from 'expo-file-system';

/** Was hier gebraucht wird; `tsc` löst die Web-Fassung des Pakets auf, der diese Methoden fehlen. */
interface SyncFile {
  readonly exists: boolean;
  textSync(): string;
  write(content: string): void;
  delete(): void;
}

const file = (key: string) => new File(Paths.cache, `cf-diag-${key}.json`) as unknown as SyncFile;

export const diagStore: DiagStore = {
  read(key) {
    const f = file(key);
    return f.exists ? f.textSync() : null;
  },
  write(key, value) {
    const f = file(key);
    if (value !== null) f.write(value);
    else if (f.exists) f.delete();
  },
};
