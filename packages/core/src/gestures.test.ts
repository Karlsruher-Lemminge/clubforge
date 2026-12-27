import { describe, expect, it } from 'vitest';

import { edgeCommits, edgeShift, isEdgeSwipe, isSheetPull, restoreOffset, sheetCloses, startsAtEdge } from './gestures';

describe('Zurück vom linken Rand', () => {
  it('beginnt nur im Streifen an der Kante der Seite', () => {
    expect(startsAtEdge(3, 0)).toBe(true);
    expect(startsAtEdge(25, 0)).toBe(false);
    // neben Liste oder Seitenleiste: die Kante der rechten Spalte
    expect(startsAtEdge(330, 320)).toBe(true);
    expect(startsAtEdge(10, 320)).toBe(false);
    // iPhone quer: die Aussparung zählt mit
    expect(startsAtEdge(70, 0, 59)).toBe(true);
  });

  it('lässt Tippen, Scrollen und Wischen nach links in Ruhe', () => {
    expect(isEdgeSwipe(5, 0)).toBe(false);
    expect(isEdgeSwipe(12, 20)).toBe(false);
    expect(isEdgeSwipe(-30, 0)).toBe(false);
    expect(isEdgeSwipe(12, 3)).toBe(true);
  });

  it('geht zurück bei genug Weg oder Schwung, nicht nach dem Zurückziehen', () => {
    expect(edgeCommits(80, 0)).toBe(true);
    expect(edgeCommits(30, 0.8)).toBe(true);
    expect(edgeCommits(30, 0.1)).toBe(false);
    expect(edgeCommits(100, -0.5)).toBe(false);
    expect(edgeShift(-20)).toBe(0);
    expect(edgeShift(1000)).toBe(96);
  });
});

describe('Blatt herunterziehen', () => {
  it('nur nach unten und deutlich senkrecht', () => {
    expect(isSheetPull(0, 10)).toBe(true);
    expect(isSheetPull(0, -10)).toBe(false);
    expect(isSheetPull(20, 10)).toBe(false);
  });

  it('schließt bei genug Weg oder Schwung; niedrige Blätter früher', () => {
    expect(sheetCloses(130, 0, 600)).toBe(true);
    expect(sheetCloses(80, 0, 600)).toBe(false);
    expect(sheetCloses(80, 0, 200)).toBe(true);
    expect(sheetCloses(30, 1, 600)).toBe(true);
    expect(sheetCloses(200, -1, 600)).toBe(false);
  });
});

describe('Scrollstand beim Zurückkommen', () => {
  it('wartet, bis der Inhalt lang genug ist', () => {
    expect(restoreOffset(900, 400, 700)).toBeNull();
    expect(restoreOffset(900, 2000, 700)).toBe(900);
    expect(restoreOffset(900, 2000, 0)).toBeNull();
    expect(restoreOffset(0, 2000, 700)).toBeNull();
  });

  it('nimmt das Ende, wenn die Liste ein wenig kürzer wurde', () => {
    expect(restoreOffset(900, 1570, 700)).toBe(870);
    expect(restoreOffset(900, 1400, 700)).toBeNull();
  });
});
