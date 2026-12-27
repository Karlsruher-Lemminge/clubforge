/**
 * Profilbild und Gesicht (F-MEM-04 AK3/AK4): Vorschlag für den Ausschnitt und wie gut man darauf zu erkennen ist. Wo ein
 * Gesicht ist, sagt der Vereinsserver; bewertet wird auf dem Gerät, bei jeder Bewegung neu.
 */
import { clampCrop, type CropRect, cropRect, fitCover } from './image-crop';
import { type Size, type Zoom, ZOOM_MAX, ZOOM_NONE } from './image-view';

/** Gesicht als Anteile des Bildes, links oben beginnend */
export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** So hoch steht das Gesicht im vorgeschlagenen Ausschnitt, gemessen an dessen Kante */
export const FACE_TARGET = 0.45;
/** Darunter gilt es als sehr klein: In einer Liste mit 44 px sind das 11 px */
export const FACE_SMALL = 0.25;
/** Kleiner wird ein vorgeschlagener Ausschnitt nicht (Pixel des Bildes), sonst ist er groß angezeigt unscharf */
export const FACE_CROP_MIN = 160;
/** Größe, in der ein Bild zur Prüfung geht; mehr sieht das Modell nicht */
export const FACE_CHECK_SIDE = 640;
/** So lange wartet das Zuschneiden auf einen Vorschlag */
export const FACE_CHECK_MS = 3000;

export type FaceRating = 'good' | 'small' | 'none';

/** Antwort von `POST /files/face-check`; `undefined`: nicht verfügbar oder unverständlich, `null`: kein Gesicht. */
export function parseFace(raw: unknown): FaceBox | null | undefined {
  const r = raw as { available?: unknown; face?: Record<string, unknown> | null } | null;
  if (!r || typeof r !== 'object' || r.available !== true) return undefined;
  if (r.face === null) return null;
  const { x, y, width, height } = r.face ?? {};
  const share = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
  return share(x) && share(y) && share(width) && share(height) && width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** Stellung, in der das Gesicht mitten im Rahmen steht. */
export function faceZoom(face: FaceBox, side: number, image: Size): Zoom {
  const edge = Math.min(image.width, image.height);
  const most = Math.max(1, Math.min(ZOOM_MAX, edge / FACE_CROP_MIN));
  const scale = Math.min(most, Math.max(1, (FACE_TARGET * edge) / (face.height * image.height)));
  const full = fitCover(side, image);
  return clampCrop({ scale, x: (0.5 - face.x - face.width / 2) * full.width * scale, y: (0.5 - face.y - face.height / 2) * full.height * scale }, side, image);
}

/** Wie gut ist das Gesicht im Ausschnitt zu sehen? Liegt seine Mitte außerhalb des Kreises, zählt es als nicht da. */
export function rateFace(face: FaceBox | null, rect: CropRect, image: Size): FaceRating {
  if (!face) return 'none';
  const dx = (face.x + face.width / 2) * image.width - (rect.x + rect.size / 2);
  const dy = (face.y + face.height / 2) * image.height - (rect.y + rect.size / 2);
  if (Math.hypot(dx, dy) > rect.size / 2) return 'none';
  return (face.height * image.height) / rect.size >= FACE_SMALL ? 'good' : 'small';
}

/** Bewertung einer Stellung und ob der Vorschlag das Gesicht spürbar größer zeigt („Näher heran“ hilft). */
export function faceAdvice(face: FaceBox | null, zoom: Zoom, side: number, image: Size): { rating: FaceRating; closer: Zoom | null } {
  const now = cropRect(zoom, side, image);
  const rating = rateFace(face, now, image);
  if (rating === 'good' || !face) return { rating, closer: null };
  const closer = faceZoom(face, side, image);
  return { rating, closer: rating === 'none' || cropRect(closer, side, image).size < now.size * 0.9 ? closer : null };
}

/** Besserer Ausschnitt für ein schon gespeichertes Bild; `null`, wenn man auch darauf kaum zu erkennen wäre. */
export function betterCrop(face: FaceBox | null, image: Size): CropRect | null {
  if (!face || Math.min(image.width, image.height) < FACE_CROP_MIN) return null;
  const rect = cropRect(faceZoom(face, FACE_CHECK_SIDE, image), FACE_CHECK_SIDE, image);
  return rateFace(face, rect, image) === 'good' && rateFace(face, cropRect(ZOOM_NONE, FACE_CHECK_SIDE, image), image) !== 'good' ? rect : null;
}
