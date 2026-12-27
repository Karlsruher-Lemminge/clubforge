import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { memberState } from './privacy';

// Datumsformen hängen vom Abstand zu heute ab
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-24T10:00:00.000Z') }));
afterAll(() => void vi.useRealTimers());

describe('Datenschutz', () => {
  it('beschreibt den Stand der Mitgliedschaft', () => {
    expect(memberState({ member_status: 'active', anonymized_at: null, anonymize_at: null })).toBe('noch Mitglied');
    expect(memberState({ member_status: 'inactive', anonymized_at: null, anonymize_at: '2026-11-14T10:00:00.000Z' })).toMatch(
      /^ausgetreten, anonymisiert ab .*14\. November$/,
    );
    expect(memberState({ member_status: 'inactive', anonymized_at: '2026-11-14T10:00:00.000Z', anonymize_at: null })).toBe('anonymisiert');
    expect(memberState({ member_status: 'active', anonymized_at: null, anonymize_at: null }, 'en')).toBe('still a member');
  });
});
