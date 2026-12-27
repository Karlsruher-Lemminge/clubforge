import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { applyVote, berlinIso, bestOption, optionLabel, pollPhase, pollVoteId, resultsShown } from './polls';

// Datumsformen hängen vom Abstand zu heute ab
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-24T10:00:00.000Z') }));
afterAll(() => void vi.useRealTimers());

describe('Umfragen', () => {
  it('Stimme hat dieselbe ID wie auf dem Server (polls.vote_id)', () => {
    const [a, b, c] = ['0a000000-0000-4000-8000-000000000001', '0b000000-0000-4000-8000-000000000002', '0c000000-0000-4000-8000-000000000003'];
    expect(pollVoteId(a, b, c)).toBe('7f455342-cc97-5b57-a569-21784941b101');
  });

  it('vollständige Auswahl ersetzt die alte in den Zahlen', () => {
    const start = { a: { yes: 2, maybe: 0, no: 0 } };
    const r = applyVote(start, 2, { a: 'yes' }, { b: 'yes' });
    expect(r.counts.a.yes).toBe(1);
    expect(r.counts.b.yes).toBe(1);
    expect(r.voters).toBe(2);
    expect(applyVote(r.counts, r.voters, { b: 'yes' }, {}).voters).toBe(1);
    expect(applyVote({}, 0, {}, { a: 'maybe' })).toEqual({ counts: { a: { yes: 0, maybe: 1, no: 0 } }, voters: 1 });
  });

  it('beste Option: mehr Ja, bei Gleichstand mehr Wenn nötig', () => {
    const counts = { a: { yes: 2, maybe: 0, no: 1 }, b: { yes: 2, maybe: 1, no: 0 }, c: { yes: 1, maybe: 3, no: 0 } };
    expect(bestOption(['a', 'b', 'c'], counts)).toBe('b');
    expect(bestOption(['a', 'b'], { a: { yes: 1, maybe: 0, no: 0 }, b: { yes: 1, maybe: 0, no: 0 } })).toBe('a');
    expect(bestOption(['a'], { a: { yes: 0, maybe: 0, no: 4 } })).toBeNull();
  });

  it('Ergebnisse je Sichtbarkeit', () => {
    expect(resultsShown('immediate', false, false)).toBe(true);
    expect(resultsShown('after_vote', false, false)).toBe(false);
    expect(resultsShown('after_vote', true, false)).toBe(true);
    expect(resultsShown('after_close', true, false)).toBe(false);
    expect(resultsShown('after_close', false, true)).toBe(true);
  });

  it('Frist abgelaufen, aber noch nicht beendet', () => {
    const now = '2026-10-15T12:00:00.000Z';
    expect(pollPhase({ closed_at: null, deadline: null }, now)).toBe('open');
    expect(pollPhase({ closed_at: null, deadline: '2026-10-15T12:00:30.000Z' }, now)).toBe('open');
    expect(pollPhase({ closed_at: null, deadline: '2026-10-15T11:59:30.000Z' }, now)).toBe('closing');
    expect(pollPhase({ closed_at: '2026-10-15T11:59:30.000Z', deadline: '2026-10-15T11:59:30.000Z' }, now)).toBe('closed');
  });

  it('Vereinszeit mit Sommer- und Winterzeit', () => {
    expect(berlinIso('2026-07-01', '18:00')).toBe('2026-07-01T16:00:00.000Z');
    expect(berlinIso('2026-12-01', '18:00')).toBe('2026-12-01T17:00:00.000Z');
    expect(optionLabel({ label: '', starts_at: '2026-12-01T17:00:00.000Z', ends_at: '2026-12-01T19:30:00.000Z', all_day: 0 })).toBe('Di., 1. Dezember, 18:00–20:30');
    expect(optionLabel({ label: '', starts_at: berlinIso('2026-12-01'), ends_at: null, all_day: 1 })).toBe('Di., 1. Dezember');
    expect(optionLabel({ label: 'Dienstag', starts_at: null, ends_at: null, all_day: 0 })).toBe('Dienstag');
    // Text auf Wunsch der Person gelöscht (Art. 17, lifecycle.anonymize_member)
    expect(optionLabel({ label: '', starts_at: null, ends_at: null, all_day: 0 })).toBe('(Text entfernt)');
    const enWhen = optionLabel({ label: '', starts_at: '2026-12-01T17:00:00.000Z', ends_at: '2026-12-01T19:30:00.000Z', all_day: 0 }, 'en');
    expect(enWhen).not.toContain('Di.');
    expect(enWhen).not.toContain('01.12.');
    expect(enWhen).toMatch(/PM|18:00/);
    expect(optionLabel({ label: '', starts_at: null, ends_at: null, all_day: 0 }, 'en')).toBe('(text removed)');
  });
});
