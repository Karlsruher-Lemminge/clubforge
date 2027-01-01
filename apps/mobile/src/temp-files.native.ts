/**
 * Was Auswahl, Kamera und Verkleinern im Cache ablegen, räumt niemand weg: Dort lägen Fotos und Dokumente aus dem Verein noch
 * lange nach dem Senden, auch nach dem Abmelden. Während die App läuft, zeigt eine Vorschau sie vielleicht noch; deshalb beim
 * Start und beim Abmelden.
 */
import { Directory, File, Paths } from 'expo-file-system';

/** Ordner von expo-image-picker, expo-document-picker, expo-image-manipulator und `share-file` */
const FOLDERS = ['ImagePicker', 'DocumentPicker', 'ImageManipulator', 'cf-share'];
/** `tsc` löst die Web-Fassung von expo-file-system auf, der diese Felder fehlen. */
interface Node {
  exists: boolean;
  delete(): void;
}
const remove = (n: unknown) => {
  try {
    if ((n as Node).exists) (n as Node).delete();
  } catch {
    // gerade in Gebrauch: beim nächsten Start wieder
  }
};

export function clearTempFiles(): void {
  for (const name of FOLDERS) remove(new Directory(Paths.cache, name));
  remove(new File(Paths.cache, 'profilbild.webp'));
}
