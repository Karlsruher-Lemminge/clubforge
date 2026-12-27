/**
 * HEIC/HEIF vor dem Hochladen in JPEG umwandeln (nativ). Die Mediathek liefert schon JPEG (`IMAGE_OPTIONS` in
 * files.ts), aus der Dateien-App und aus manchen Android-Galerien kommt aber HEIC, das der Server nicht annimmt.
 * iOS und Android (ab API 28, die App verlangt 29) dekodieren HEIC selbst; expo-image-manipulator schreibt das
 * Ergebnis als JPEG ohne EXIF in den Cache.
 */
import { ATTACH_LIMITS, CROP_SIDE, type CropRect, FACE_CHECK_SIDE, fitWithin, isHeic, jpegName, type Msg, msg, MsgError, originalProblem } from '@clubforge/core';
import { File, Paths } from 'expo-file-system';
import { ImageManipulator, type ImageManipulatorContext, type ImageRef, SaveFormat } from 'expo-image-manipulator';

import type { AuthClient } from './auth/types';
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
    return { name: jpegName(f.name), size: await sizeOf(saved), type: 'image/jpeg', uri: saved.uri };
  } catch {
    throw new MsgError(msg('attachments.err.heic'));
  } finally {
    for (const r of refs) r.release();
  }
}

/** Zum Zuschneiden geöffnetes Bild; `width` und `height` sind schon nach EXIF gedreht. */
export interface CropSource {
  uri: string;
  width: number;
  height: number;
  name: string;
  close(): void;
}

/** PNG und WebP können durchsichtig sein (Logos), JPEG nicht. */
const maybeClear = (name: string) => /\.(png|webp|gif)$/i.test(name);

const sizeOf = async (saved: { uri: string }) => (await (await fetch(saved.uri)).blob()).size;

/** Einmal neu geschrieben: Danach stimmen Maße und Lage auf beiden Systemen, auch bei gedrehten Fotos und HEIC. */
export async function openForCrop(picked: PickedFile): Promise<CropSource> {
  const refs: { release(): void }[] = [];
  try {
    if (!picked.uri) throw new Error('ohne Datei');
    const ctx = manipulator.manipulate(picked.uri);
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
    const { uri, width, height } = await image.saveAsync(maybeClear(picked.name) ? { format: SaveFormat.PNG } : { format: SaveFormat.JPEG, compress: 0.95 });
    return { uri, width, height, name: picked.name, close: () => undefined };
  } catch {
    throw new MsgError(msg('attachments.crop.unreadable'));
  } finally {
    for (const r of refs) r.release();
  }
}

/** Das eigene Profilbild als Datei im Cache; überschreibt die vom letzten Mal. */
export async function ownAvatar(auth: AuthClient, attachmentId: string): Promise<PickedFile> {
  const { url } = await auth.apiGet<{ url: string }>(`/api/v1/files/${attachmentId}/url?variant=512`);
  const file = new File(Paths.cache, 'profilbild.webp');
  await File.downloadFileAsync(url, file, { idempotent: true });
  return { name: 'profilbild.webp', size: 0, type: 'image/webp', uri: (file as unknown as { uri: string }).uri };
}

/** Verkleinerte Fassung für die Gesichtsprüfung; mehr braucht der Server dafür nicht zu sehen. */
export async function smallCopy(source: CropSource): Promise<PickedFile> {
  const refs: { release(): void }[] = [];
  try {
    const ctx = manipulator.manipulate(source.uri);
    refs.push(ctx);
    const size = fitWithin(source.width, source.height, FACE_CHECK_SIDE);
    if (size.width < source.width) ctx.resize(size);
    const image = await ctx.renderAsync();
    refs.push(image);
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
    return { name: 'klein.jpg', size: 0, type: 'image/jpeg', uri: saved.uri };
  } finally {
    for (const r of refs) r.release();
  }
}

export async function cropSquare(source: CropSource, rect: CropRect): Promise<PickedFile> {
  const refs: { release(): void }[] = [];
  try {
    const ctx = manipulator.manipulate(source.uri).crop({ originX: rect.x, originY: rect.y, width: rect.size, height: rect.size });
    refs.push(ctx);
    if (rect.size > CROP_SIDE) ctx.resize({ width: CROP_SIDE, height: CROP_SIDE });
    const image = await ctx.renderAsync();
    refs.push(image);
    const clear = maybeClear(source.name);
    const saved = await image.saveAsync(clear ? { format: SaveFormat.PNG } : { format: SaveFormat.JPEG, compress: 0.9 });
    return { name: jpegName(source.name, clear ? 'png' : 'jpg'), size: await sizeOf(saved), type: clear ? 'image/png' : 'image/jpeg', uri: saved.uri };
  } catch {
    throw new MsgError(msg('attachments.crop.unreadable'));
  } finally {
    for (const r of refs) r.release();
  }
}
