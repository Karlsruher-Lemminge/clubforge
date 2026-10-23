import { describe, expect, it } from 'vitest';

import { contrast, deriveDarkSurfaces, ensureContrast, fromHsl, mixHex, readableOn, toHsl } from './color';

describe('contrast', () => {
  it('kennt die Eckwerte', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrast('#777777', '#777777')).toBe(1);
    expect(contrast('#767676', '#ffffff')).toBeGreaterThan(4.5); // klassischer AA-Grenzfall
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.6);
  });

  it('readableOn wählt hell oder dunkel nach Lesbarkeit', () => {
    expect(readableOn('#021934')).toBe('#ffffff');
    expect(readableOn('#76cae5')).toBe('#0f1e2e');
    expect(readableOn('#1d6fbf')).toBe('#ffffff');
    expect(readableOn('#e8590c', '#ffffff', '#021934')).toBe('#021934'); // Orange: dunkle Schrift hat mehr Kontrast
  });

  it('HSL-Umrechnung ist umkehrbar', () => {
    for (const c of ['#021934', '#222027', '#1d6fbf', '#76cae5', '#ff8a4c']) expect(fromHsl(toHsl(c))).toBe(c);
  });
});

describe('mixHex', () => {
  it('mischt anteilig', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixHex('#102030', '#ffffff', 0)).toBe('#102030');
    expect(mixHex('#102030', '#ffffff', 1)).toBe('#ffffff');
  });
});

describe('ensureContrast', () => {
  it('lässt gute Farben unverändert', () => {
    expect(ensureContrast('#76cae5', '#021934')).toBe('#76cae5');
  });
  it('hellt auf (dunkler Grund) bzw. dunkelt ab (heller Grund), bis AA erreicht ist', () => {
    const up = ensureContrast('#1d6fbf', '#222027', 4.5, 1);
    expect(contrast(up, '#222027')).toBeGreaterThanOrEqual(4.5);
    const down = ensureContrast('#76cae5', '#ffffff', 4.5, -1);
    expect(contrast(down, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
  it('mehrere Gründe zugleich', () => {
    const c = ensureContrast('#1d6fbf', ['#222027', '#3a3844'], 4.5);
    expect(contrast(c, '#222027')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c, '#3a3844')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('deriveDarkSurfaces', () => {
  it('Lemminge-Blau bleibt nahe an den bisherigen festen Tönen', () => {
    const d = deriveDarkSurfaces('#021934');
    const near = (a: string, b: string) => {
      const [, , la] = toHsl(a);
      const [, , lb] = toHsl(b);
      expect(Math.abs(la - lb)).toBeLessThan(0.03);
    };
    near(d.surface, '#0a2845');
    near(d.surface2, '#0f3052');
    near(d.border, '#2a5480');
    near(d.divider, '#16385c');
    near(d.chip, '#13406a');
  });

  it('folgt dem Farbton des Vereins (graphitgrau bleibt neutral)', () => {
    const d = deriveDarkSurfaces('#222027');
    const [, s] = toHsl(d.surface2);
    expect(s).toBeLessThan(0.15);
    expect(d.surface2).not.toBe(deriveDarkSurfaces('#021934').surface2);
  });

  it.each(['#021934', '#222027', '#101010', '#000000', '#1a3d1f', '#3b0d0d', '#2a1a40', '#808080', '#ffffff'])(
    'Text und gedämpfter Text erreichen AA auf allen Flächen (Hintergrund %s)',
    (bg) => {
      const d = deriveDarkSurfaces(bg);
      for (const surface of [d.bg, d.surface, d.surface2]) {
        expect(contrast(d.text, surface)).toBeGreaterThanOrEqual(7);
        expect(contrast(d.muted, surface)).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it('begrenzt zu helle Hintergründe', () => {
    const d = deriveDarkSurfaces('#ffffff');
    expect(toHsl(d.bg)[2]).toBeCloseTo(0.2, 1);
  });
});
