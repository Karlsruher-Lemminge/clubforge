import { describe, expect, it } from 'vitest';

import { highlightParts, searchWords, snippetOf } from './search';

const marked = (text: string, terms: string[]) =>
  highlightParts(text, terms)
    .filter((p) => p.mark)
    .map((p) => p.text);

describe('Markierung der Suchwörter', () => {
  it('markiert am Wortanfang, ohne Groß- und Kleinschreibung, auch mehrfach', () => {
    expect(marked('Langlauf am Kaltenberg, Treffpunkt kaltenberg', ['kaltenberg'])).toEqual(['Kaltenberg', 'kaltenberg']);
    expect(
      highlightParts('Am Kaltenberg', ['kalt'])
        .map((p) => p.text)
        .join(''),
    ).toBe('Am Kaltenberg');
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
    expect(searchWords('  Wer fährt zum Kaltenberg? ')).toEqual(['wer', 'fährt', 'zum', 'kaltenberg']);
  });
});

describe('Ausschnitt vom Gerät', () => {
  it('ohne Wortanfang um die Stelle mitten im Wort', () => {
    expect(snippetOf(`${'Vorab '.repeat(60)}Schwimmtraining heute ${'danach '.repeat(60)}`, ['training'])).toContain('Schwimmtraining');
  });


  it('wie auf dem Server: kurz ganz, lang um die Fundstelle', () => {
    expect(snippetOf('Kurzer  Text', ['text'])).toBe('Kurzer Text');
    const s = snippetOf(`${'Wort '.repeat(60)}Treffpunkt am Bahnhof ${'danach '.repeat(30)}`, ['treffpunkt']);
    expect(s.startsWith('… ')).toBe(true);
    expect(s).toContain('Treffpunkt am Bahnhof');
    expect(s.endsWith(' …')).toBe(true);
  });
});
