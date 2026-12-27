/**
 * Rechnen für das quadratische Zuschneiden (Gruppenbild, F-RUD-05 AK5). Das Bild füllt den Rahmen in Grundstellung an der
 * kürzeren Seite; Koordinaten zählen wie in `image-view.ts` ab der Mitte des Rahmens.
 */
import { type Size, type Zoom, ZOOM_MAX, zoomAt } from './image-view';

/** Kantenlänge, mit der das zugeschnittene Bild hochgeladen wird; der Server speichert 512 und 128. */
export const CROP_SIDE = 1024;

/** Ausschnitt in Pixeln des Bildes */
export interface CropRect {
  x: number;
  y: number;
  size: number;
}

/** Größe des Bildes, die den Rahmen gerade ganz füllt. */
export function fitCover(side: number, image: Size): Size {
  const k = side / Math.min(image.width, image.height);
  return { width: image.width * k, height: image.height * k };
}

/** Zulässige Lage: Der Rahmen bleibt immer ganz gefüllt. */
export function clampCrop(z: Zoom, side: number, image: Size): Zoom {
  const scale = Math.min(ZOOM_MAX, Math.max(1, z.scale));
  const at = z.scale === scale ? z : zoomAt(z, scale, { x: 0, y: 0 });
  const full = fitCover(side, image);
  const mx = Math.max(0, (full.width * scale - side) / 2);
  const my = Math.max(0, (full.height * scale - side) / 2);
  return { scale, x: Math.min(mx, Math.max(-mx, at.x)) + 0, y: Math.min(my, Math.max(-my, at.y)) + 0 };
}

/** Was der Rahmen zeigt, in ganzen Pixeln und nie über den Rand des Bildes hinaus. */
export function cropRect(z: Zoom, side: number, image: Size): CropRect {
  const at = clampCrop(z, side, image);
  const k = (side / Math.min(image.width, image.height)) * at.scale;
  const size = Math.max(1, Math.min(Math.round(side / k), image.width, image.height));
  const from = (length: number, shift: number) => Math.min(length - size, Math.max(0, Math.round((length - size) / 2 - shift / k)));
  return { x: from(image.width, at.x), y: from(image.height, at.y), size };
}
