/**
 * Rechnen für Bilder: Zoom in der Großansicht und das Raster in einer Nachricht. Koordinaten der Großansicht zählen ab
 * ihrer Mitte; ein Punkt `c` des Bildes erscheint bei `x + scale * c`.
 */
export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Zoom extends Point {
  scale: number;
}

export const ZOOM_NONE: Zoom = { scale: 1, x: 0, y: 0 };
export const ZOOM_MAX = 5;
/** Vergrößerung beim Doppeltipp */
export const ZOOM_TAP = 2.5;

/** Größe des Bildes, ganz in die Fläche gepasst; ohne bekannte Maße die Fläche selbst. */
export function fitContain(box: Size, image: { width: number | null; height: number | null }): Size {
  if (!image.width || !image.height) return box;
  const k = Math.min(box.width / image.width, box.height / image.height);
  return { width: image.width * k, height: image.height * k };
}

/** Neue Vergrößerung, bei der die Stelle unter `from` danach unter `to` liegt (Finger, die sich dabei verschieben). */
export function zoomAt(z: Zoom, scale: number, from: Point, to: Point = from): Zoom {
  const k = scale / z.scale;
  return { scale, x: to.x - k * (from.x - z.x), y: to.y - k * (from.y - z.y) };
}

/** Zulässige Lage: nie kleiner als eingepasst, und kein Rand im Bild, solange es die Fläche füllen kann. */
export function clampZoom(z: Zoom, box: Size, fitted: Size): Zoom {
  const scale = Math.min(ZOOM_MAX, Math.max(1, z.scale));
  if (scale === 1) return ZOOM_NONE;
  const at = z.scale === scale ? z : zoomAt(z, scale, { x: 0, y: 0 });
  const mx = Math.max(0, (fitted.width * scale - box.width) / 2);
  const my = Math.max(0, (fitted.height * scale - box.height) / 2);
  return { scale, x: Math.min(mx, Math.max(-mx, at.x)) + 0, y: Math.min(my, Math.max(-my, at.y)) + 0 };
}

/** Liegt der Punkt auf dem eingepassten, nicht vergrößerten Bild? */
export const onImage = (p: Point, fitted: Size): boolean => Math.abs(p.x) <= fitted.width / 2 && Math.abs(p.y) <= fitted.height / 2;

/** Breite eines Rasters, wenn der Platz reicht: zwei Bilder zu 140 */
const GRID_FULL = 288;
const GRID_SINGLE = 240;

/**
 * Bilder einer Nachricht: eines groß im eigenen Seitenverhältnis, sonst zwei je Zeile. Bei ungerader Zahl geht das erste
 * über beide Spalten, damit keine Lücke in der Farbe der Blase bleibt. `room` ist die Breite, die die Blase bietet.
 */
export function imageGrid(images: { width: number | null; height: number | null }[], room: number, gap: number): { width: number; tiles: Size[] } {
  if (images.length === 1) {
    const [{ width: w, height: h }] = images;
    const width = Math.floor(Math.min(GRID_SINGLE, room));
    const ratio = w && h ? Math.min(1.8, Math.max(0.75, w / h)) : 1;
    return { width, tiles: [{ width, height: Math.round(width / ratio) }] };
  }
  const side = Math.floor((Math.min(GRID_FULL, room) - gap) / 2);
  const width = 2 * side + gap;
  const odd = images.length % 2 === 1;
  return { width, tiles: images.map((_, i) => ({ width: odd && i === 0 ? width : side, height: side })) };
}
