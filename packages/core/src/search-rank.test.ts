import { describe, expect, it } from 'vitest';

import { byRank, similarQueries, startsWords, typoDistance } from './search-rank';

describe('Reihenfolge der Treffer', () => {
  it('Wortanfang vor mitten im Wort, sonst bleibt die Reihenfolge', () => {
    const list = ['Protokoll', 'Tom', 'Foto', 'Der Tony'];
    expect(byRank(list, (x) => (startsWords(x, ['to']) ? 0 : 1))).toEqual(['Tom', 'Der Tony', 'Protokoll', 'Foto']);
  });

  it('jedes Suchwort muss ein Wort beginnen', () => {
    expect(startsWords('Schwimmen am Montag', ['schwimm', 'mon'])).toBe(true);
    expect(startsWords('Schwimmen am Montag', ['schwimm', 'tag'])).toBe(false);
    expect(startsWords('Irgendwas', [])).toBe(true);
  });
});

describe('Ähnliche Wörter', () => {
  const texts = ['Schwimmzeiten 2026', 'Schwimmen Früh', 'Schwimmen Ausdauer', 'Tom', 'Tina Muster'];

  it('zählt Tippfehler, auch vertauschte Buchstaben', () => {
    expect(typoDistance('tmo', 'tom', 2)).toBe(1);
    expect(typoDistance('schwimzeitn', 'schwimmzeiten', 3)).toBe(2);
    expect(typoDistance('rad', 'laufen', 2)).toBe(3);
  });

  it('schlägt die nächsten zuerst vor und behält den Rest der Eingabe', () => {
    expect(similarQueries('schwimzeitn', texts)).toEqual(['Schwimmzeiten', 'Schwimmen']);
    expect(similarQueries('schwimen früh', texts)).toEqual(['Schwimmen früh']);
  });

  it('nichts, wenn das Wort vorkommt, zu kurz ist oder nichts ähnlich ist', () => {
    expect(similarQueries('schwimm', texts)).toEqual([]);
    expect(similarQueries('xy', texts)).toEqual([]);
    expect(similarQueries('radrennen', texts)).toEqual([]);
  });
});
