import { describe, expect, it } from 'vitest';

import { clampCrop, cropRect, fitCover } from './image-crop';
import { ZOOM_MAX, ZOOM_NONE } from './image-view';

const WIDE = { width: 1200, height: 600 };
const TALL = { width: 600, height: 1500 };

describe('Zuschneiden', () => {
  it('füllt den Rahmen an der kürzeren Seite', () => {
    expect(fitCover(300, WIDE)).toEqual({ width: 600, height: 300 });
    expect(fitCover(300, TALL)).toEqual({ width: 300, height: 750 });
  });

  it('beginnt in der Mitte', () => {
    expect(cropRect(ZOOM_NONE, 300, WIDE)).toEqual({ x: 300, y: 0, size: 600 });
    expect(cropRect(ZOOM_NONE, 300, TALL)).toEqual({ x: 0, y: 450, size: 600 });
  });

  it('verschiebt auch ohne Vergrößerung, aber nie über den Rand', () => {
    expect(clampCrop({ scale: 1, x: 999, y: 40 }, 300, WIDE)).toEqual({ scale: 1, x: 150, y: 0 });
    // Bild nach rechts gezogen: Der Rahmen zeigt seinen linken Rand
    expect(cropRect({ scale: 1, x: 999, y: 0 }, 300, WIDE)).toEqual({ x: 0, y: 0, size: 600 });
    expect(cropRect({ scale: 1, x: -999, y: 0 }, 300, WIDE)).toEqual({ x: 600, y: 0, size: 600 });
  });

  it('zeigt vergrößert einen kleineren Ausschnitt', () => {
    expect(cropRect({ scale: 2, x: 0, y: 0 }, 300, WIDE)).toEqual({ x: 450, y: 150, size: 300 });
    expect(cropRect({ scale: 2, x: 0, y: 150 }, 300, WIDE)).toEqual({ x: 450, y: 0, size: 300 });
  });

  it('begrenzt die Vergrößerung nach beiden Seiten', () => {
    expect(clampCrop({ scale: 0.2, x: 0, y: 0 }, 300, WIDE).scale).toBe(1);
    expect(clampCrop({ scale: 99, x: 0, y: 0 }, 300, WIDE).scale).toBe(ZOOM_MAX);
  });

  it('bleibt bei krummen Maßen und winzigen Bildern im Bild', () => {
    for (const image of [{ width: 333, height: 1001 }, { width: 3, height: 2 }, { width: 1, height: 1 }])
      for (const z of [ZOOM_NONE, { scale: 3.3, x: 1e4, y: -1e4 }, { scale: ZOOM_MAX, x: -1e4, y: 1e4 }]) {
        const r = cropRect(z, 287, image);
        expect(r.size).toBeGreaterThanOrEqual(1);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.size).toBeLessThanOrEqual(image.width);
        expect(r.y + r.size).toBeLessThanOrEqual(image.height);
      }
  });
});
