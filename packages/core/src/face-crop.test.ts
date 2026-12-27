import { describe, expect, it } from 'vitest';

import { betterCrop, FACE_CROP_MIN, FACE_SMALL, FACE_TARGET, type FaceBox, faceAdvice, faceZoom, parseFace, rateFace } from './face-crop';
import { cropRect } from './image-crop';
import { ZOOM_MAX, ZOOM_NONE } from './image-view';

const PHOTO = { width: 2000, height: 1500 };
/** Gesicht um die Bildmitte (px) mit Höhe `h` */
const at = (cx: number, cy: number, h: number, image = PHOTO): FaceBox => ({
  x: (cx - 0.4 * h) / image.width,
  y: (cy - h / 2) / image.height,
  width: (0.8 * h) / image.width,
  height: h / image.height,
});

describe('Ausschnitt um das Gesicht', () => {
  it('stellt das Gesicht in die Mitte und auf die gewünschte Höhe', () => {
    const r = cropRect(faceZoom(at(1200, 700, 270), 300, PHOTO), 300, PHOTO);
    expect(270 / r.size).toBeCloseTo(FACE_TARGET, 2);
    expect(r.x + r.size / 2).toBeCloseTo(1200, -1);
    expect(r.y + r.size / 2).toBeCloseTo(700, -1);
  });

  it('bleibt am Rand im Bild', () => {
    const r = cropRect(faceZoom(at(60, 80, 100), 300, PHOTO), 300, PHOTO);
    expect([r.x, r.y]).toEqual([0, 0]);
    expect(rateFace(at(60, 80, 100), r, PHOTO)).toBe('good');
  });

  it('hält sich an die größte Vergrößerung und an die Auflösung', () => {
    expect(faceZoom(at(1000, 700, 20), 300, PHOTO).scale).toBe(ZOOM_MAX);
    const small = { width: 400, height: 320 };
    expect(cropRect(faceZoom(at(200, 160, 20, small), 300, small), 300, small).size).toBe(FACE_CROP_MIN);
    const tiny = { width: 100, height: 90 };
    expect(faceZoom(at(50, 45, 10, tiny), 300, tiny).scale).toBe(1);
  });

  it('vergrößert nicht, was schon groß ist', () => {
    expect(faceZoom(at(1000, 750, 1300), 300, PHOTO).scale).toBe(1);
  });
});

describe('Bewertung', () => {
  const rect = { x: 0, y: 0, size: 1000 };
  it('kennt die Schwelle', () => {
    expect(rateFace(at(500, 500, 1000 * FACE_SMALL), rect, PHOTO)).toBe('good');
    expect(rateFace(at(500, 500, 1000 * FACE_SMALL - 2), rect, PHOTO)).toBe('small');
  });
  it('zählt nur, was im Kreis liegt', () => {
    expect(rateFace(null, rect, PHOTO)).toBe('none');
    expect(rateFace(at(1400, 500, 400), rect, PHOTO)).toBe('none');
    expect(rateFace(at(60, 60, 400), rect, PHOTO)).toBe('none'); // im Quadrat, aber in der Ecke
  });
  it('bietet „Näher heran“ nur, wenn es hilft', () => {
    const far = at(1000, 750, 150);
    const { rating, closer } = faceAdvice(far, ZOOM_NONE, 300, PHOTO);
    expect(rating).toBe('small');
    expect(faceAdvice(far, closer!, 300, PHOTO)).toEqual({ rating: 'good', closer: null });
    const dot = at(1000, 750, 20);
    expect(faceAdvice(dot, faceZoom(dot, 300, PHOTO), 300, PHOTO)).toEqual({ rating: 'small', closer: null });
    // aus dem Bild geschoben: zurück zum Gesicht
    expect(faceAdvice(at(1900, 750, 150), ZOOM_NONE, 300, PHOTO)).toMatchObject({ rating: 'none', closer: { scale: expect.any(Number) } });
    expect(faceAdvice(null, ZOOM_NONE, 300, PHOTO)).toEqual({ rating: 'none', closer: null });
  });
});

describe('Vorhandenes Bild', () => {
  const stored = { width: 512, height: 512 };
  it('schlägt nur vor, was besser ist und genug Pixel behält', () => {
    const r = betterCrop(at(300, 200, 80, stored), stored)!;
    expect(r.size).toBeGreaterThanOrEqual(FACE_CROP_MIN);
    expect(rateFace(at(300, 200, 80, stored), r, stored)).toBe('good');
    expect(betterCrop(at(256, 256, 200, stored), stored)).toBeNull(); // schon gut
    expect(betterCrop(at(256, 256, 30, stored), stored)).toBeNull(); // auch nah nur ein Punkt
    expect(betterCrop(null, stored)).toBeNull();
    const small = { width: 128, height: 128 };
    expect(betterCrop(at(64, 64, 20, small), small)).toBeNull();
  });
});

describe('Antwort des Servers', () => {
  it('unterscheidet kein Gesicht und nicht verfügbar', () => {
    const face = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
    expect(parseFace({ available: true, face })).toEqual(face);
    expect(parseFace({ available: true, face: null })).toBeNull();
    for (const raw of [null, 'x', {}, { available: false, face: null }, { available: true }, { available: true, face: { ...face, x: 'a' } }, { available: true, face: { ...face, height: 0 } }])
      expect(parseFace(raw)).toBeUndefined();
  });
});
