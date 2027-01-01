/**
 * Wo die Datenbanken liegen. Sie sind entschlüsselt und gehören deshalb nicht in die Sicherung des iPhones (Rechner, iCloud):
 * Neue entstehen in einem Ordner, der davon ausgenommen ist. Vorhandene bleiben, wo sie sind, damit beim Umzug nichts
 * Ungesendetes verloren geht; an ihnen hängt das Attribut einzeln und wird nach jedem Öffnen erneuert.
 */
import { IOS_LIBRARY_PATH } from '@op-engineering/op-sqlite';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { excludeFiles, excludeFolder } from '../../modules/no-backup';

const FOLDER = 'datenbanken';
const ios = Platform.OS === 'ios' && !!IOS_LIBRARY_PATH;
/** `tsc` löst die Web-Fassung von expo-file-system auf, der diese Felder fehlen. */
const at = (path: string) => new File(`file://${encodeURI(path)}`) as unknown as { exists: boolean };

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
