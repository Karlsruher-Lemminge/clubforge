import { describe, expect, it } from 'vitest';

import { memberState } from './privacy';

describe('Datenschutz', () => {
  it('beschreibt den Stand der Mitgliedschaft', () => {
    const d = (iso: string) => iso.slice(0, 10);
    expect(memberState({ member_status: 'active', anonymized_at: null, anonymize_at: null }, d)).toBe('noch Mitglied');
    expect(memberState({ member_status: 'inactive', anonymized_at: null, anonymize_at: '2026-11-14T10:00:00.000Z' }, d)).toBe(
      'ausgetreten, anonymisiert ab 2026-11-14',
    );
    expect(memberState({ member_status: 'inactive', anonymized_at: '2026-11-14T10:00:00.000Z', anonymize_at: null }, d)).toBe('anonymisiert');
  });
});
