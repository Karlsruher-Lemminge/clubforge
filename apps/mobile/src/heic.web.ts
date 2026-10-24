/**
 * HEIC/HEIF vor dem Hochladen in JPEG umwandeln (Web). Erkannt wird am Dateikopf, sonst an Typ und Endung (Windows
 * und Android nennen für `.heic` oft keinen Typ). Dekodiert wird mit den Mitteln des Browsers (Safari kann HEIC);
 * kann er es nicht, gibt es einen klaren Hinweis statt eines Fehlers vom Server. Ein eigener HEIF-Decoder wäre im Web
 * zu groß und auf dem Server eine zusätzliche Angriffsfläche für Eingaben von außen.
 */
import { fitWithin, isHeic, jpegName, msg, MsgError } from '@clubforge/core';

import type { PickedFile } from './files';

async function head(file: File): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await file.slice(0, 12).arrayBuffer());
  } catch {
    return null;
  }
}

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

export async function convertHeic(f: PickedFile): Promise<PickedFile> {
  const file = f.file;
  if (!file || !isHeic(f.name, f.type, await head(file))) return f;
  const decoded = await decode(file);
  if (!decoded) throw new MsgError(msg('attachments.err.heicBrowser'));
  try {
    const { width, height } = fitWithin(decoded.width, decoded.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('kein Canvas');
    ctx.drawImage(decoded.source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) throw new Error('kein JPEG');
    const name = jpegName(f.name);
    const out = new File([blob], name, { type: 'image/jpeg' });
    return { name, size: out.size, type: out.type, file: out };
  } catch {
    throw new MsgError(msg('attachments.err.heic'));
  } finally {
    decoded.close();
  }
}
