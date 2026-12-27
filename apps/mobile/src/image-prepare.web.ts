/**
 * Bilder vor dem Hochladen vorbereiten (Web): große verkleinern (`SHRINK`, der Server speichert ohnehin nicht mehr) und
 * HEIC/HEIF umwandeln, das der Server nicht annimmt. Dekodiert wird mit den Mitteln des Browsers (Safari kann HEIC);
 * kann er es nicht, gibt es einen klaren Hinweis statt eines Fehlers vom Server. Ein eigener HEIF-Decoder wäre im Web zu
 * groß und auf dem Server eine zusätzliche Angriffsfläche für Eingaben von außen.
 */
import { ATTACH_LIMITS, CROP_SIDE, type CropRect, FACE_CHECK_SIDE, fitWithin, imageSize, isHeic, jpegName, looksLikeImage, limiter, type Msg, msg, MsgError, needsShrink, originalProblem, SHRINK } from '@clubforge/core';

import type { AuthClient } from './auth/types';
import type { PickedFile } from './files';

/** So groß darf ein Bild vor dem Verkleinern sein. */
export const IMAGE_SOURCE_BYTES: number = SHRINK.sourceBytes;

/** Maß eines JPEG steht hinter EXIF und Farbprofil. */
const HEAD_BYTES = 256 * 1024;

async function head(file: File): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  } catch {
    return null;
  }
}

/** Geht das Bild in Originalgröße? Sonst der Grund. */
export const checkOriginal = async (f: PickedFile): Promise<Msg | null> => originalProblem(f.size, f.file && (await head(f.file)));

type Decoded = { source: CanvasImageSource; width: number; height: number; close(): void };

/** `createImageBitmap` dreht nach EXIF; ältere Safari können HEIC dort nicht, als `<img>` aber schon. */
async function decode(file: File): Promise<Decoded | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      // weiter mit <img>
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth) throw new Error('leer');
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

const toBlob = (canvas: HTMLCanvasElement, type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));

/** WebP; Safari kann es nicht schreiben und liefert PNG. Ist das zu groß, JPEG auf weißem Grund (kennt keine Transparenz). */
async function encode(d: Decoded, { width, height }: { width: number; height: number }, from: CropRect | null = null): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('kein Canvas');
  ctx.imageSmoothingQuality = 'high';
  if (from) ctx.drawImage(d.source, from.x, from.y, from.size, from.size, 0, 0, width, height);
  else ctx.drawImage(d.source, 0, 0, width, height);
  try {
    let blob = await toBlob(canvas, 'image/webp');
    if (!blob || (blob.type !== 'image/webp' && blob.size > SHRINK.keepBytes)) {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      blob = await toBlob(canvas, 'image/jpeg');
    }
    if (!blob) throw new Error('kein Bild');
    return blob;
  } finally {
    canvas.width = canvas.height = 0; // Safari gibt den Speicher sonst erst spät frei
  }
}

// Ein Bild nach dem anderen: 48 Megapixel belegen dekodiert rund 190 MB
const oneAtATime = limiter(1);

export function prepareImage(f: PickedFile): Promise<PickedFile> {
  return oneAtATime(async () => {
    const file = f.file;
    if (!file) return f;
    const start = await head(file);
    const heic = isHeic(f.name, f.type, start);
    if (!heic && !looksLikeImage(f.name, f.type)) return f;
    const size = start && imageSize(start);
    if (!heic && !needsShrink(file.size, size)) return f;
    if (size && size.width * size.height > SHRINK.sourcePixels) throw new MsgError(msg('attachments.err.pixelsSource', { max: SHRINK.sourcePixels / 1_000_000 }));
    const decoded = await decode(file);
    if (!decoded) {
      if (heic) throw new MsgError(msg('attachments.err.heicBrowser'));
      return f; // unlesbar: Der Server nennt den Grund
    }
    try {
      const blob = await encode(decoded, fitWithin(decoded.width, decoded.height, SHRINK.side));
      // Schon gut komprimiert und klein genug: Das Original ist besser als eine zweite Runde
      if (!heic && blob.size >= file.size && file.size <= ATTACH_LIMITS.imageBytes && Math.max(decoded.width, decoded.height) <= SHRINK.side) return f;
      const name = jpegName(f.name, blob.type.slice('image/'.length).replace('jpeg', 'jpg'));
      const out = new File([blob], name, { type: blob.type });
      return { name, size: out.size, type: out.type, file: out };
    } catch {
      if (heic) throw new MsgError(msg('attachments.err.heic'));
      return f;
    } finally {
      decoded.close();
    }
  });
}

/** Zum Zuschneiden geöffnetes Bild; `width` und `height` sind schon nach EXIF gedreht. */
export interface CropSource {
  uri: string;
  width: number;
  height: number;
  name: string;
  close(): void;
}

const openFiles = new WeakMap<CropSource, File>();

export async function openForCrop(picked: PickedFile): Promise<CropSource> {
  const { file } = await prepareImage(picked);
  const decoded = file && (await decode(file));
  if (!file || !decoded) throw new MsgError(msg('attachments.crop.unreadable'));
  const { width, height } = decoded;
  decoded.close();
  const uri = URL.createObjectURL(file);
  const source: CropSource = { uri, width, height, name: file.name, close: () => URL.revokeObjectURL(uri) };
  openFiles.set(source, file);
  return source;
}

/** Das eigene Profilbild als Datei. Über die API, nicht über `fileUrl`: Der S3-Bucket gibt einem Browser keine Bildpunkte. */
export async function ownAvatar(auth: AuthClient, _attachmentId: string): Promise<PickedFile> {
  const res = await fetch(`${auth.apiBase}/api/v1/files/avatar`, { credentials: 'same-origin', headers: await auth.headers() });
  if (!res.ok) throw new Error(`avatar ${res.status}`);
  const file = new File([await res.blob()], 'profilbild.webp', { type: 'image/webp' });
  return { name: file.name, size: file.size, type: file.type, file };
}

/** Verkleinerte Fassung für die Gesichtsprüfung; mehr braucht der Server dafür nicht zu sehen. */
export function smallCopy(source: CropSource): Promise<PickedFile> {
  return oneAtATime(async () => {
    const file = openFiles.get(source);
    const decoded = file && (await decode(file));
    if (!decoded) throw new MsgError(msg('attachments.crop.unreadable'));
    try {
      const blob = await encode(decoded, fitWithin(decoded.width, decoded.height, FACE_CHECK_SIDE));
      const out = new File([blob], 'klein', { type: blob.type });
      return { name: out.name, size: out.size, type: out.type, file: out };
    } finally {
      decoded.close();
    }
  });
}

export function cropSquare(source: CropSource, rect: CropRect): Promise<PickedFile> {
  return oneAtATime(async () => {
    const file = openFiles.get(source);
    const decoded = file && (await decode(file));
    if (!decoded) throw new MsgError(msg('attachments.crop.unreadable'));
    try {
      const side = Math.min(CROP_SIDE, rect.size);
      const blob = await encode(decoded, { width: side, height: side }, rect);
      const out = new File([blob], jpegName(source.name, blob.type.slice('image/'.length).replace('jpeg', 'jpg')), { type: blob.type });
      return { name: out.name, size: out.size, type: out.type, file: out };
    } finally {
      decoded.close();
    }
  });
}
