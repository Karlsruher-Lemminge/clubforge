/**
 * HEIC/HEIF vor dem Hochladen in JPEG umwandeln (nativ). Die Mediathek liefert schon JPEG (`IMAGE_OPTIONS` in
 * files.ts), aus der Dateien-App und aus manchen Android-Galerien kommt aber HEIC, das der Server nicht annimmt.
 * iOS und Android (ab API 28, die App verlangt 29) dekodieren HEIC selbst; expo-image-manipulator schreibt das
 * Ergebnis als JPEG ohne EXIF in den Cache.
 */
import { ATTACH_LIMITS, fitWithin, isHeic, jpegName, type Msg, msg, MsgError, originalProblem } from '@clubforge/core';
import { ImageManipulator, type ImageManipulatorContext, type ImageRef, SaveFormat } from 'expo-image-manipulator';

import type { PickedFile } from './files';

// tsc liest wegen `moduleSuffixes` auch hier die Web-Typen des Pakets; die beschreiben das Modul als Klasse statt als
// Instanz, `manipulate` fehlt dort deshalb
const manipulator = ImageManipulator as unknown as { manipulate(source: string | ImageRef): ImageManipulatorContext };

/** Nativ wird nur HEIC umgewandelt, sonst gilt die Grenze des Servers. */
export const IMAGE_SOURCE_BYTES: number = ATTACH_LIMITS.imageBytes;

/** Geht das Bild in Originalgröße? Sonst der Grund; die Pixel prüft nativ nur der Server. */
export const checkOriginal = (f: PickedFile): Promise<Msg | null> => Promise.resolve(originalProblem(f.size));

export async function prepareImage(f: PickedFile): Promise<PickedFile> {
  // nativ ohne Blick in den Inhalt: Typ und Endung reichen, der Server prüft ohnehin
  if (!f.uri || !isHeic(f.name, f.type)) return f;
  const refs: { release(): void }[] = [];
  try {
    const ctx = manipulator.manipulate(f.uri);
    refs.push(ctx);
    let image: ImageRef = await ctx.renderAsync();
    refs.push(image);
    const size = fitWithin(image.width, image.height);
    if (size.width < image.width) {
      const smaller = manipulator.manipulate(image).resize(size);
      refs.push(smaller);
      image = await smaller.renderAsync();
      refs.push(image);
    }
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
    const bytes = (await (await fetch(saved.uri)).blob()).size;
    return { name: jpegName(f.name), size: bytes, type: 'image/jpeg', uri: saved.uri };
  } catch {
    throw new MsgError(msg('attachments.err.heic'));
  } finally {
    for (const r of refs) r.release();
  }
}
