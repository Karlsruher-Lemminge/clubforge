import { describe, expect, it } from 'vitest';

import { httpsUrl, termsAccepted, termsRecord } from './store';

const URL_A = 'https://example.org/bedingungen';

describe('Adressen aus der Build-Konfiguration', () => {
  it('nimmt nur https', () => {
    expect(httpsUrl(` ${URL_A} `)).toBe(URL_A);
    for (const v of [undefined, '', 'http://example.org', 'example.org', 'javascript:alert(1)', 'https://']) expect(httpsUrl(v)).toBeNull();
  });
});

describe('Zustimmung zu den Nutzungsbedingungen', () => {
  it('gilt für die Adresse, der zugestimmt wurde', () => {
    const rec = termsRecord(URL_A, '2026-12-22T10:00:00.000Z');
    expect(termsAccepted(rec, URL_A)).toBe(true);
    expect(termsAccepted(rec, 'https://example.org/bedingungen-2')).toBe(false);
  });

  it('fehlt ohne oder mit unlesbarem Eintrag', () => {
    for (const v of [null, '', 'kaputt', 'null', '{}', `"${URL_A}"`]) expect(termsAccepted(v, URL_A)).toBe(false);
  });

  it('ist ohne Bedingungen nicht nötig (eigene Builds, Web)', () => {
    expect(termsAccepted(null, null)).toBe(true);
  });
});
