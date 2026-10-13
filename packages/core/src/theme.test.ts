import { describe, expect, it } from 'vitest';

import { DEFAULT_COLORS, type ThemeColors } from './clubs';
import { contrast } from './color';
import { buildClubforgeTheme, buildTheme, themePairs } from './theme';

const LEMMINGE = DEFAULT_COLORS;
// Fiktiver zweiter Verein: Graphit mit mittlerem Blau
const RADTREFF = {
  light: { primary: '#1d6fbf', navy: '#222027', accent: '#1d6fbf', signal: '#e8590c' },
  dark: { primary: '#1d6fbf', navy: '#1b1a1f', accent: '#1d6fbf', signal: '#e8590c', background: '#222027' },
};
// Ungünstige Eingaben: blasse Primärfarbe, helle Kopfzeile, grelle Signalfarbe
const BLASS: { light: ThemeColors; dark: ThemeColors } = {
  light: { primary: '#9ad0ff', navy: '#f0e68c', accent: '#ffff00', signal: '#00ff00' },
  dark: { primary: '#0a0a60', navy: '#ffffff', accent: '#101030', signal: '#003300', background: '#7a8899' },
};

describe.each([
  ['Lemminge', LEMMINGE],
  ['Radtreff', RADTREFF],
  ['ungünstig', BLASS],
])('Theme %s', (_name, colors) => {
  for (const dark of [false, true]) {
    it(`${dark ? 'dunkel' : 'hell'}: alle Text-Paarungen erreichen AA`, () => {
      const t = buildTheme(colors, dark);
      for (const [name, fg, bg, min] of themePairs(t)) {
        expect(contrast(fg, bg), `${name} ${fg} auf ${bg}`).toBeGreaterThanOrEqual(min);
      }
    });
  }
});

describe('Dunkelmodus folgt dem Verein', () => {
  it('Lemminge bleibt blau, Radtreff wird neutral grau', () => {
    const l = buildTheme(LEMMINGE, true);
    const r = buildTheme(RADTREFF, true);
    expect(l.bg).toBe('#021934');
    expect(r.bg).toBe('#222027');
    expect(r.surface2).not.toBe(l.surface2);
    const blueish = (hex: string) => parseInt(hex.slice(5, 7), 16) - parseInt(hex.slice(1, 3), 16);
    expect(blueish(l.surface2)).toBeGreaterThan(40);
    expect(Math.abs(blueish(r.surface2))).toBeLessThan(15);
  });
});

describe('clubforge-Theme', () => {
  for (const dark of [false, true]) {
    it(`${dark ? 'dunkel' : 'hell'}: alle Text-Paarungen erreichen AA`, () => {
      const t = buildClubforgeTheme(dark);
      for (const [name, fg, bg, min] of themePairs(t)) {
        expect(contrast(fg, bg), `${name} ${fg} auf ${bg}`).toBeGreaterThanOrEqual(min);
      }
    });
  }
});
