import { describe, expect, it } from 'vitest';

import { applyMarkdown, foldAudit, matchesWords, sameValue } from './admin-forms';

describe('sameValue', () => {
  it('ignoriert Reihenfolge und fehlende Felder, nicht aber Werte', () => {
    expect(sameValue({ a: 1, b: undefined, c: { x: [1, 2], y: 2 } }, { c: { y: 2, x: [1, 2] }, a: 1 })).toBe(true);
    expect(sameValue({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameValue({ a: null }, {})).toBe(false);
  });
});

describe('matchesWords', () => {
  it('findet jedes Wort ohne Akzente und Großschreibung', () => {
    expect(matchesWords('Schwimmen Frühgruppe', 'fruh schwi')).toBe(true);
    expect(matchesWords('Laufen', 'laufen rad')).toBe(false);
    expect(matchesWords('Laufen', '  ')).toBe(true);
  });
});

describe('foldAudit', () => {
  const e = (id: string, actor_id: string | null, action: string, at = '2026-10-01T10:00:00.000Z') => ({ id, actor_id, action, at });
  it('fasst nur zusammen, was hintereinander steht', () => {
    const rows = [e('1', 'a', 'x'), e('2', 'a', 'x'), e('3', 'b', 'x'), e('4', 'a', 'x'), e('5', 'a', 'x', '2026-09-30T10:00:00.000Z')];
    expect(foldAudit(rows, (at) => at.slice(0, 10)).map((g) => g.map((r) => r.id))).toEqual([['1', '2'], ['3'], ['4'], ['5']]);
  });
});

describe('applyMarkdown', () => {
  const words = { text: 'Text', url: 'https://' };
  const put = (text: string, start: number, end: number, mark: 'bold' | 'list' | 'link') => {
    const r = applyMarkdown(text, { start, end }, mark, words);
    return [r.text, r.text.slice(r.selection.start, r.selection.end)];
  };
  it('fett, ohne Leerraum am Rand, und wieder zurück', () => {
    expect(put('ein Wort hier', 4, 9, 'bold')).toEqual(['ein **Wort** hier', 'Wort']);
    expect(put('ein **Wort** hier', 4, 12, 'bold')).toEqual(['ein Wort hier', 'Wort']);
    expect(put('', 0, 0, 'bold')).toEqual(['**Text**', 'Text']);
  });
  it('Liste über alle berührten Zeilen, mit Leerzeile nach einem Absatz', () => {
    expect(put('a\nb', 0, 3, 'list')[0]).toBe('- a\n- b');
    expect(put('- a\n- b', 0, 7, 'list')[0]).toBe('a\nb');
    expect(put('Absatz\na', 7, 8, 'list')[0]).toBe('Absatz\n\n- a');
    expect(put('- a\nb', 4, 5, 'list')[0]).toBe('- a\n- b');
  });
  it('Link um die Auswahl oder um eine Adresse', () => {
    expect(put('siehe hier', 6, 10, 'link')).toEqual(['siehe [hier](https://)', 'https://']);
    expect(put('https://example.org', 0, 19, 'link')).toEqual(['[Text](https://example.org)', 'Text']);
  });
});
