import { describe, expect, it } from 'vitest';

import { groupTones, toneDistance } from './group-tones';

const g = (id: string, color: string | null, department_id: string | null = 'rad') => ({ id, color, department_id });

describe('groupTones', () => {
  it('erste Gruppe behält ihre Farbe, gleiche Farben derselben Abteilung unterscheiden sich', () => {
    for (const color of ['#e0672b', '#3a9b5c', '#2a7fc4', '#111111', '#f4f4f4', '#ffe600']) {
      const t = groupTones(['a', 'b', 'c', 'd'].map((id) => g(id, color)));
      expect(t.get('a')).toBe(color);
      const all = [...t.values()];
      for (const [i, x] of all.entries()) for (const y of all.slice(i + 1)) expect(toneDistance(x, y), `${color}: ${x} ${y}`).toBeGreaterThan(25);
    }
  });
  it('verschiedene Abteilungen und verschiedene Farben bleiben unverändert', () => {
    const t = groupTones([g('a', '#E0672B'), g('b', '#e0672b', 'lauf'), g('c', '#3a9b5c')]);
    expect([...t.values()]).toEqual(['#e0672b', '#e0672b', '#3a9b5c']);
  });
  it('hängt nicht von der Reihenfolge ab, eine neue Gruppe ändert die alten nicht', () => {
    const old = [g('1', '#e0672b'), g('2', '#e0672b'), g('3', '#e0672b')];
    const before = groupTones(old);
    const after = groupTones([g('4', '#e0672b'), ...[...old].reverse()]);
    for (const [id, c] of before) expect(after.get(id)).toBe(c);
  });
  it('ohne gültige Farbe kein Ton', () => {
    expect(groupTones([g('a', null), g('b', 'rot')]).size).toBe(0);
  });
});
