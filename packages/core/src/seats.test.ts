import { describe, expect, it } from 'vitest';

import { seats } from './seats';

const text = (o: Parameters<typeof seats>[0], l: 'de' | 'en' = 'de') => seats(o, l)?.text ?? null;

describe('Belegung', () => {
  it('ohne Zusagen und Grenzen nichts, sonst die Zahl ohne Balken', () => {
    expect(seats({ going: null })).toBeNull();
    expect(seats({ going: 7 })).toEqual({ tone: 'plain', text: '7 dabei', bar: null });
  });

  it('Plätze: frei, belegt, knapp, voll mit Warteliste', () => {
    expect(text({ going: 0, capacity: 12 })).toBe('12 Plätze frei');
    expect(text({ going: 0, capacity: 1 })).toBe('1 Platz frei');
    expect(seats({ going: 4, guests: 2, capacity: 12 })).toEqual({ tone: 'plain', text: '6 von 12 dabei', bar: { fill: 0.5, mark: null } });
    expect(text({ going: 10, capacity: 12 })).toBe('10 von 12, noch 2 frei');
    expect(seats({ going: 12, capacity: 12, waitlist: 3 })).toEqual({ tone: 'full', text: 'Voll, 3 warten', bar: { fill: 1, mark: null } });
    expect(text({ going: 1, capacity: 1, waitlist: 1 })).toBe('Voll, 1 wartet');
    expect(seats({ going: 14, capacity: 12 })?.bar?.fill).toBe(1);
  });

  it('Mindestzahl: Hinweis, bis sie erreicht ist; Gäste zählen nicht dazu', () => {
    expect(seats({ going: 0, min_participants: 6 })).toEqual({ tone: 'plain', text: 'Ab 6 Zusagen', bar: { fill: 0, mark: null } });
    expect(seats({ going: 3, min_participants: 6 })).toEqual({ tone: 'short', text: '3 dabei, noch 3 nötig', bar: { fill: 0.5, mark: null } });
    expect(text({ going: 5, guests: 4, min_participants: 6 })).toBe('9 dabei, noch 1 nötig');
    expect(seats({ going: 6, min_participants: 6 })).toEqual({ tone: 'plain', text: '6 dabei', bar: null });
    expect(seats({ going: 3, min_participants: 6, capacity: 12 })).toEqual({ tone: 'short', text: '3 dabei, noch 3 nötig', bar: { fill: 0.25, mark: 0.5 } });
  });

  it('auf Englisch', () => {
    expect([text({ going: 3, min_participants: 6 }, 'en'), text({ going: 1, capacity: 1 }, 'en')]).toEqual(['3 going, 3 more needed', 'Full']);
  });
});
