/**
 * Wo die Datenbanken liegen. Sie sind entschlüsselt und gehören deshalb nicht in die Sicherung des iPhones (Rechner, iCloud):
 * Neue entstehen in einem Ordner, der davon ausgenommen ist. Vorhandene bleiben, wo sie sind, damit beim Umzug nichts
 * Ungesendetes verloren geht; an ihnen hängt das Attribut einzeln und wird nach jedem Öffnen erneuert.
 */
import { ANDROID_DATABASE_PATH, IOS_LIBRARY_PATH } from '@op-engineering/op-sqlite';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { excludeFiles, excludeFolder } from '../../modules/no-backup';

const FOLDER = 'datenbanken';
const ios = Platform.OS === 'ios' && !!IOS_LIBRARY_PATH;
/** `tsc` löst die Web-Fassung von expo-file-system auf, der diese Felder fehlen. */
const at = (path: string) => new File(`file://${encodeURI(path)}`) as unknown as { exists: boolean; delete(): void };

/** Ordner für diese Datei, relativ zum Standard von op-sqlite; `undefined`: der Standard */
export function databaseFolder(file: string): string | undefined {
  if (!ios || at(`${IOS_LIBRARY_PATH}/${file}`).exists) return undefined;
  excludeFolder(`${IOS_LIBRARY_PATH}/${FOLDER}`);
  return FOLDER;
}

/** Beim Start für alle Vereine, auch die nicht geöffneten, und nach jedem Öffnen, weil dabei `-wal` und `-shm` neu entstehen */
export function keepFromBackup(): void {
  if (ios) excludeFiles(IOS_LIBRARY_PATH, '.db');
}

/** Geschlossene Datenbank mit allem, was SQLite daneben ablegt, an jedem Ort, an dem sie liegen kann */
export function deleteDatabase(file: string): void {
  // Android: Sehr alte Fassungen legten sie unter `files` ab (`resolveDefaultDatabaseLocation`)
  const folders = ios ? [IOS_LIBRARY_PATH, `${IOS_LIBRARY_PATH}/${FOLDER}`] : [ANDROID_DATABASE_PATH, decodeURI((Paths.document as unknown as { uri: string }).uri).replace(/^file:\/\//, '').replace(/\/$/, '')];
  for (const folder of folders)
    for (const end of ['', '-wal', '-shm', '-journal']) {
      const f = at(`${folder}/${file}${end}`);
      if (f.exists) f.delete();
    }
}
