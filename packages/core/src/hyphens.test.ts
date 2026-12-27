import { describe, expect, it } from 'vitest';

import { softHyphens } from './hyphens';

const shown = (s: string) => softHyphens(s).replaceAll('\u00ad', '-');

describe('softHyphens', () => {
  it.each([
    ['Loipentraining Süd', 'Loi-pen-trai-ning Süd'],
    ['Krafttraining', 'Kraft-trai-ning'],
    ['Freiwasserschwimmen', 'Frei-was-ser-schwim-men'],
    ['Anmeldeschluss', 'Anmel-de-schluss'],
    ['Radausfahrt', 'Radaus-fahrt'],
  ])('trennt %s an Silben', (word, want) => expect(shown(word)).toBe(want));

  it('lässt kurze Wörter, Zahlen und Adressen ohne lange Wörter in Ruhe', () => {
    for (const s of ['Lauftreff', 'IOS P5', '10-km-Lauf', '', '🏊 Bad']) expect(softHyphens(s)).toBe(s);
  });

  it('trennt für sehr schmale Spalten auch kürzere Wörter', () => expect(softHyphens('Lauftreff am See', 8).replaceAll('\u00ad', '-')).toBe('Lauf-treff am See'));

  it('ändert nur unsichtbare Zeichen', () => {
    const s = 'Mitgliederversammlung (öffentlich), Übungsleiterinnen';
    expect(softHyphens(s).replaceAll('\u00ad', '')).toBe(s);
  });
});
