import { describe, expect, it } from 'vitest';

import { memberState } from './privacy';

describe('Datenschutz', () => {
  it('beschreibt den Stand der Mitgliedschaft', () => {
    expect(memberState({ member_status: 'active', anonymized_at: null, anonymize_at: null })).toBe('noch Mitglied');
    expect(memberState({ member_status: 'inactive', anonymized_at: null, anonymize_at: '2026-11-14T10:00:00.000Z' })).toMatch(
      /^ausgetreten, anonymisiert ab .*14\.11\.$/,
    );
    expect(memberState({ member_status: 'inactive', anonymized_at: '2026-11-14T10:00:00.000Z', anonymize_at: null })).toBe('anonymisiert');
    expect(memberState({ member_status: 'active', anonymized_at: null, anonymize_at: null }, 'en')).toBe('still a member');
  });
});
