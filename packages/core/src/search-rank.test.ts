import { describe, expect, it } from 'vitest';

import { byRank, compareHits, MATCH_RANK, matchOf, similarQueries, startsWords, typoDistance, wordGroups } from './search-rank';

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

describe('Beste zuerst', () => {
  it('Synonyme wie auf dem Server: am Wortanfang, vor mitten im Wort', () => {
    const groups = wordGroups(['rad', 'see'], [['rad', 'fahrrad', 'bike'], ['lauf', 'run']]);
    expect(groups).toEqual([['rad', 'fahrrad', 'bike'], ['see']]);
    expect(matchOf('Radtour am See', groups)).toBe('word');
    expect(matchOf('Mein Fahrrad am See', groups)).toBe('synonym');
    expect(matchOf('Rennrad am See', groups)).toBe('inside');
    expect(matchOf('Mountainbike am See', groups)).toBeNull();
    expect(matchOf('Radtour', groups)).toBeNull();
    expect(matchOf('Irgendwas', [])).toBe('word');
  });

  it('Güte, dann Titel, dann das zeitlich Nächste', () => {
    const now = '2026-10-24T12:00:00.000Z';
    const hit = (id: string, rank: number, title: boolean, at?: string) => ({ id, rank, title, at });
    const list = [
      hit('bedeutung', MATCH_RANK.meaning, false, '2026-10-25T00:00:00.000Z'),
      hit('wortteil', MATCH_RANK.inside, true, '2026-10-24T13:00:00.000Z'),
      hit('text', MATCH_RANK.word, false, '2026-10-24T13:00:00.000Z'),
      hit('ohne Datum', MATCH_RANK.word, true),
      hit('gestern', MATCH_RANK.word, true, '2026-10-23T00:00:00.000Z'),
      hit('letzter Monat', MATCH_RANK.word, true, '2026-09-23T00:00:00.000Z'),
      hit('übermorgen', MATCH_RANK.word, true, '2026-10-26T00:00:00.000Z'),
      hit('morgen', MATCH_RANK.word, true, '2026-10-25T00:00:00.000Z'),
    ];
    expect(list.sort((a, b) => compareHits(a, b, now)).map((x) => x.id)).toEqual(['morgen', 'übermorgen', 'gestern', 'letzter Monat', 'ohne Datum', 'text', 'wortteil', 'bedeutung']);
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
