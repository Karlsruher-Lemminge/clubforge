import { describe, expect, it } from 'vitest';

import { DEFAULT_COLORS, type ThemeColors } from './clubs';
import { deriveDarkSurfaces } from './color';
import { contrast } from './color';
import { brandColors, buildClubforgeTheme, buildTheme, headerDark, themePairs, withMoreContrast } from './theme';

// Fiktive blaue Vereinsmarke (Werte wie im Entwurf „Startblock“), nur als Testfall
const BLAU = {
  light: { primary: '#095291', navy: '#021934', accent: '#76cae5', signal: '#e8590c' },
  dark: { primary: '#76cae5', navy: '#01101f', accent: '#76cae5', signal: '#ff8a4c', background: '#021934' },
};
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
  ['Blau', BLAU],
  ['Standard (clubforge)', DEFAULT_COLORS],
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
    it(`${dark ? 'dunkel' : 'hell'}, gut lesbar: gedämpfter Text 7:1, Paarungen weiter AA`, () => {
      const t = withMoreContrast(buildTheme(colors, dark));
      for (const g of [t.bg, t.surface, t.surface2]) expect(contrast(t.muted, g)).toBeGreaterThanOrEqual(7);
      for (const [name, fg, bg, min] of themePairs(t)) {
        expect(contrast(fg, bg), `${name} ${fg} auf ${bg}`).toBeGreaterThanOrEqual(min);
      }
    });
  }
});

describe('Bedienelemente', () => {
  it('Schalter und Antwort tragen nie die Vereinsfarbe, die Tönung schon', () => {
    for (const dark of [false, true]) {
      const [a, b] = [buildTheme(BLAU, dark), buildTheme(RADTREFF, dark)];
      expect([a.switchOn, a.going, a.maybe, a.declined]).toEqual([b.switchOn, b.going, b.maybe, b.declined]);
      expect(a.tint).not.toBe(b.tint);
    }
  });
  it('das Gewählte hebt sich von der Schiene ab', () => {
    for (const c of [BLAU, RADTREFF, BLASS]) for (const dark of [false, true]) {
      const t = buildTheme(c, dark);
      expect(contrast(t.thumb, t.rail)).toBeGreaterThan(1.2);
    }
  });
});

describe('Dunkelmodus folgt dem Verein', () => {
  it('Blau bleibt blau, Radtreff wird neutral grau', () => {
    const l = buildTheme(BLAU, true);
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

describe('Entwurf „Startblock“', () => {
  it('Hintergrund #021934 ergibt die Töne des Entwurfs', () => {
    const d = deriveDarkSurfaces('#021934');
    const t = buildTheme(BLAU, true);
    expect([d.surface, d.surface2, d.chip, d.text, d.muted, d.faint]).toEqual(['#0a2845', '#0f3152', '#133f6a', '#eef4f9', '#a9bed2', '#7f98b0']);
    expect(t.onPrimary).toBe('#021934');
    // Etiketten in Textfarbe, die Vereinsfarbe bleibt den Aktionen (Umbau 0.8.3)
    expect(t.onChip).toBe(t.text);
  });
});

describe('brandColors', () => {
  const blue = { primary: '#1f5fbf', dark: '#0c2340', accent: '#4aa3ff', signal: '#1f5fbf' };
  it('Leisten und Signal im Dunkeln folgen den Farben des Vereins, nicht der clubforge-Marke', () => {
    const c = brandColors(DEFAULT_COLORS, blue);
    expect(c.dark).toEqual({ primary: '#4aa3ff', navy: headerDark('#0c2340'), accent: '#4aa3ff', signal: '#1f5fbf', background: '#0c2340' });
    expect(headerDark('#0c2340')).toBe('#08172a'); // gleicher Wert wie auf dem Server (test_manifest.py)
    const t = buildTheme(c, true);
    for (const [name, fg, bg, min] of themePairs(t)) expect(contrast(fg, bg), name).toBeGreaterThanOrEqual(min);
    expect(contrast(t.signal, t.surface)).toBeGreaterThanOrEqual(4.5);
  });
  it('eigene Angaben gelten, ohne Marke und bei ungültigen Werten bleibt die Vorgabe', () => {
    const c = brandColors(DEFAULT_COLORS, { ...blue, header_dark: '#010203', signal_dark: '#ff8a4c', primary_dark: '#abcdef' });
    expect([c.dark.navy, c.dark.signal, c.dark.primary]).toEqual(['#010203', '#ff8a4c', '#abcdef']);
    expect(brandColors(DEFAULT_COLORS, {})).toEqual(DEFAULT_COLORS);
    expect(brandColors(DEFAULT_COLORS, { dark: 'blau' })).toEqual(DEFAULT_COLORS);
  });
});
