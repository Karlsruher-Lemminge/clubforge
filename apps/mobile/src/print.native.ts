/**
 * Drucken über den Dialog des Systems. Die Seite geht als Text hinein (nicht `printToFileAsync`, das ließe eine Datei im Cache liegen);
 * eine Datei entsteht nur, wenn jemand im Dialog selbst „Als PDF sichern“ wählt.
 */
import { Platform } from 'react-native';
import * as Print from 'expo-print';

export const CAN_PRINT: boolean = true;
export async function printHtml(html: string): Promise<void> {
  // iOS meldet auch das Abbrechen als Fehler, ununterscheidbar von einem echten
  await Print.printAsync({ html }).catch((e: unknown) => {
    if (Platform.OS !== 'ios') throw e;
  });
}
