import { describe, expect, it } from 'vitest';

import { caretShare, revealMove } from './caret';

describe('caretShare', () => {
  it('steht am Ende ganz unten, sonst in der geschätzten Zeile', () => {
    expect(caretShare('', 0, 40)).toBe(1);
    expect(caretShare('a\nb\nc', 5, 40)).toBe(1);
    expect(caretShare('a\nb\nc\nd', 0, 40)).toBe(0.25);
    expect(caretShare('a\nb\nc\nd', 3, 40)).toBe(0.5);
    expect(caretShare('x'.repeat(100), 45, 10)).toBe(0.5); // umbrochen
  });
});

describe('revealMove', () => {
  const view = { top: 100, bottom: 500 };
  it('lässt Sichtbares stehen', () => {
    expect(revealMove({ top: 200, height: 96 }, 1, 24, view)).toBe(0);
  });
  it('holt ein Feld, das passt, ganz ins Bild', () => {
    expect(revealMove({ top: 450, height: 96 }, 0.2, 24, view)).toBe(58);
    expect(revealMove({ top: 60, height: 96 }, 1, 24, view)).toBe(-52);
  });
  it('folgt bei hohen Feldern der Cursorzeile', () => {
    expect(revealMove({ top: 50, height: 900 }, 1, 24, view)).toBe(462);
    // Zeile in der Mitte (Unterkante 350) ist samt Spielraum zu sehen
    expect(revealMove({ top: -100, height: 900 }, 0.5, 24, view)).toBe(0);
    expect(revealMove({ top: -600, height: 900 }, 0.5, 24, view)).toBeLessThan(0);
  });
});
