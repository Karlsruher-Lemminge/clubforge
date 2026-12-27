import { describe, expect, it } from 'vitest';

import { clampZoom, fitContain, imageGrid, onImage, ZOOM_MAX, ZOOM_NONE, zoomAt } from './image-view';

const box = { width: 400, height: 800 };
const fitted = fitContain(box, { width: 2000, height: 1000 }); // 400 × 200

describe('Zoom', () => {
  it('passt das Bild ein, ohne Maße gilt die Fläche', () => {
    expect(fitted).toEqual({ width: 400, height: 200 });
    expect(fitContain(box, { width: null, height: null })).toEqual(box);
  });

  it('hält die Stelle unter den Fingern fest, auch wenn sie sich verschieben', () => {
    const from = { x: 100, y: -40 };
    const z = zoomAt({ scale: 2, x: 10, y: 20 }, 3, from, { x: 120, y: -30 });
    const content = { x: (from.x - 10) / 2, y: (from.y - 20) / 2 };
    expect(z.x + 3 * content.x).toBeCloseTo(120);
    expect(z.y + 3 * content.y).toBeCloseTo(-30);
  });

  it('zeigt keinen Rand und geht nicht über die Grenzen', () => {
    expect(clampZoom({ scale: 0.6, x: 50, y: 9 }, box, fitted)).toEqual(ZOOM_NONE);
    // 800 × 400 in 400 × 800: seitlich 200 Spielraum, senkrecht keiner
    expect(clampZoom({ scale: 2, x: 999, y: 70 }, box, fitted)).toEqual({ scale: 2, x: 200, y: 0 });
    expect(clampZoom({ scale: 9, x: -9999, y: 0 }, box, fitted)).toEqual({ scale: ZOOM_MAX, x: -800, y: 0 });
  });

  it('erkennt Tipps neben dem Bild', () => {
    expect(onImage({ x: 0, y: 99 }, fitted)).toBe(true);
    expect(onImage({ x: 0, y: 140 }, fitted)).toBe(false);
  });
});

describe('imageGrid', () => {
  const sq = { width: 100, height: 100 };
  it('stellt zwei Bilder nebeneinander, auch in einer schmalen Blase', () => {
    expect(imageGrid([sq, sq], 269, 8)).toEqual({ width: 268, tiles: [{ width: 130, height: 130 }, { width: 130, height: 130 }] });
    expect(imageGrid([sq, sq], 900, 8).width).toBe(288);
  });
  it('zeigt ein Bild groß im eigenen Verhältnis, extreme begrenzt', () => {
    expect(imageGrid([{ width: 300, height: 200 }], 900, 8)).toEqual({ width: 240, tiles: [{ width: 240, height: 160 }] });
    expect(imageGrid([{ width: 100, height: 1000 }], 200, 8).tiles[0]).toEqual({ width: 200, height: 267 });
    expect(imageGrid([{ width: null, height: null }], 200, 8).tiles[0]).toEqual({ width: 200, height: 200 });
  });
  it('füllt jede Zeile', () => {
    for (const n of [2, 3, 4, 5]) {
      const { width, tiles } = imageGrid(Array(n).fill(sq), 250, 8);
      let row = 0;
      for (const t of tiles) {
        row = row ? row + 8 + t.width : t.width;
        if (row === width) row = 0;
        expect(row).toBeLessThan(width);
      }
      expect(row).toBe(0);
    }
  });
});
