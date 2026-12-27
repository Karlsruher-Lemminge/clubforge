import { expect, it } from 'vitest';

import { safeFileName } from './file-name';

it('safeFileName bleibt im Ordner und behält die Endung', () => {
  expect(safeFileName('Trainingsplan März.pdf')).toBe('Trainingsplan März.pdf');
  expect(safeFileName('../../etc/passwd')).toBe('-..-etc-passwd');
  expect(safeFileName('.versteckt')).toBe('versteckt');
  expect(safeFileName('a%2Fb#1?.gpx')).toBe('a-2Fb-1-.gpx');
  expect(safeFileName('bild\u202egpj.webp\n')).toBe('bildgpj.webp');
  expect(safeFileName(' .. ')).toBe('clubforge');
  const long = safeFileName(`${'ü'.repeat(300)}.webp`);
  expect([...long]).toHaveLength(100);
  expect(long.endsWith('.webp')).toBe(true);
});
