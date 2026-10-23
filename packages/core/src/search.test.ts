import { describe, expect, it } from 'vitest';

import { highlightParts, searchWords } from './search';

const marked = (text: string, terms: string[]) =>
  highlightParts(text, terms)
    .filter((p) => p.mark)
    .map((p) => p.text);

describe('Markierung der Suchwörter', () => {
  it('markiert am Wortanfang, ohne Groß- und Kleinschreibung, auch mehrfach', () => {
    expect(marked('Langlauf am Kaltenbronn, Treffpunkt kaltenbronn', ['kaltenbronn'])).toEqual(['Kaltenbronn', 'kaltenbronn']);
    expect(
      highlightParts('Am Kaltenbronn', ['kalt'])
        .map((p) => p.text)
        .join(''),
    ).toBe('Am Kaltenbronn');
  });

  it('nicht mitten im Wort, längeres Wort zuerst', () => {
    expect(marked('Fahrrad und Radtour', ['rad'])).toEqual(['Rad']);
    expect(marked('Radtour', ['rad', 'radtour'])).toEqual(['Radtour']);
  });

  it('Dateinamen auch mitten im Wort', () => {
    expect(
      highlightParts('Lageplan.pdf', ['plan'], true)
        .filter((p) => p.mark)
        .map((p) => p.text),
    ).toEqual(['plan']);
  });

  it('Umlaute, Bindestrich und Emoji davor verschieben nichts', () => {
    expect(marked('🚴 Übungsleiter gesucht', ['übung'])).toEqual(['Übung']);
    expect(marked('Fahrrad-Tour', ['tour'])).toEqual(['Tour']);
  });

  it('ohne Wörter oder bei kurzen Wörtern ein Stück ohne Markierung', () => {
    expect(highlightParts('Text', [])).toEqual([{ text: 'Text', mark: false }]);
    expect(highlightParts('a b', ['a'])).toEqual([{ text: 'a b', mark: false }]);
  });

  it('zerlegt die Eingabe in Wörter', () => {
    expect(searchWords('  Wer fährt zum Kaltenbronn? ')).toEqual(['wer', 'fährt', 'zum', 'kaltenbronn']);
  });
});
