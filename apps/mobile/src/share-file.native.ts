/**
 * Datei über das Teilen-Blatt anbieten (iOS): Der Browser fragte sonst nach einem Download und legte Bilder nie in „Fotos“
 * ab. Das Blatt erkennt an der Endung, ob „Bild sichern“ passt; WebP nimmt „Fotos“ seit iOS 14.
 */
import { safeFileName } from '@clubforge/core';
import { Directory, File, Paths } from 'expo-file-system';
import { Share } from 'react-native';

/** Was hier gebraucht wird; `tsc` löst die Web-Fassung des Pakets auf, der diese Methoden fehlen. */
interface Folder {
  readonly exists: boolean;
  create(): void;
  delete(): void;
}
interface Target {
  readonly uri: string;
  write(content: string): void;
}

const folder = () => new Directory(Paths.cache, 'cf-share');
const clear = () => {
  const d = folder() as unknown as Folder;
  if (d.exists) d.delete();
};

let loading = false;

/**
 * Kehrt zurück, sobald das Blatt aufgeht, `onClosed` folgt beim Schließen. Bricht man darin eine Aktion ab, meldet React
 * Native nichts; deshalb räumt auch der nächste Aufruf auf. Ein zweiter Tipp während des Ladens zählt nicht.
 */
async function share(name: string, fill: (file: File) => Promise<unknown> | void, onClosed?: () => void): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    clear();
    (folder() as unknown as Folder).create();
    const file = new File(folder(), safeFileName(name));
    await fill(file);
    const done = () => {
      if (!loading) clear();
      onClosed?.();
    };
    Share.share({ url: (file as unknown as Target).uri }).then(done, done);
  } finally {
    loading = false;
  }
}

export const shareFile = (url: string, name: string): Promise<void> => share(name, (file) => File.downloadFileAsync(url, file, { idempotent: true }));

export const shareText = (text: string, name: string, onClosed?: () => void): Promise<void> => share(name, (file) => (file as unknown as Target).write(text), onClosed);
