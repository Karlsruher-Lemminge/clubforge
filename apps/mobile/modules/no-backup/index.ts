/**
 * iOS: Dateien von der Sicherung auf Rechner und in iCloud ausnehmen. Auf Android und in einem Build ohne das Modul passiert
 * nichts (`allowBackup` ist dort aus).
 */
import { requireOptionalNativeModule } from 'expo';

interface NoBackup {
  /** Ordner anlegen, falls er fehlt, und samt allem darin ausnehmen, auch was später dazukommt. False: ging nicht. */
  excludeFolder(path: string): boolean;
  /** Dateien eines Ordners ausnehmen, deren Name `part` enthält; liefert ihre Zahl. Gilt nur, bis jemand sie neu anlegt. */
  excludeFiles(folder: string, part: string): number;
}

const native = requireOptionalNativeModule<NoBackup>('NoBackup');
export const excludeFolder = (path: string): boolean => native?.excludeFolder(path) ?? false;
export const excludeFiles = (folder: string, part: string): number => native?.excludeFiles(folder, part) ?? 0;
