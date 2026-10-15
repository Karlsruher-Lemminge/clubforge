import { describe, expect, it } from 'vitest';

import { fmtBytes, memberState } from './privacy';

describe('Datenschutz', () => {
  it('zeigt Größen lesbar', () => {
    expect(fmtBytes(null)).toBe('–');
    expect(fmtBytes(850)).toBe('850 B');
    expect(fmtBytes(12_300)).toBe('12 KB');
    expect(fmtBytes(3_565_158)).toBe('3,4 MB');
  });

  it('beschreibt den Stand der Mitgliedschaft', () => {
    const d = (iso: string) => iso.slice(0, 10);
    expect(memberState({ member_status: 'active', anonymized_at: null, anonymize_at: null }, d)).toBe('noch Mitglied');
    expect(memberState({ member_status: 'inactive', anonymized_at: null, anonymize_at: '2026-11-14T10:00:00.000Z' }, d)).toBe(
      'ausgetreten, anonymisiert ab 2026-11-14',
    );
    expect(memberState({ member_status: 'inactive', anonymized_at: '2026-11-14T10:00:00.000Z', anonymize_at: null }, d)).toBe('anonymisiert');
  });
});
