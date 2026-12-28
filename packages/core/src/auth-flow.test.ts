import { describe, expect, it } from 'vitest';

import { base64Url, oidcStartUrl, parseAuthReturn } from './auth-flow';

describe('Anmeldung über den Server', () => {
  it('kodiert base64url ohne Auffüllung (RFC 7636, Anhang B)', () => {
    expect(base64Url('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM=')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(base64Url('a+b/c==')).toBe('a-b_c');
    expect(base64Url(new Uint8Array([251, 255, 254]))).toBe('-__-');
  });

  it('liest die Rückleitung an die App', () => {
    expect(parseAuthReturn('org.clubforge.app://oauth/bau.example.org?code=abc&state=s1')).toEqual({
      code: 'abc',
      state: 's1',
      error: null,
      linkCode: null,
      secondCode: null,
    });
    expect(parseAuthReturn('org.clubforge.app:/oauth/x?second_code=z&state=s').secondCode).toBe('z');
    expect(parseAuthReturn('org.clubforge.app:/oauth/x?error=not_member&state=s2#f').error).toBe('not_member');
    expect(parseAuthReturn('org.clubforge.app:/oauth/x').code).toBeNull();
  });

  it('baut die Start-Adresse eines Wegs', () => {
    expect(oidcStartUrl('https://bau.example.org', 'google', { client: 'native', state: 's', next: undefined })).toBe(
      'https://bau.example.org/api/v1/auth/oidc/google/start?client=native&state=s',
    );
    expect(oidcStartUrl('', 'google', { client: 'web', fresh: '1' })).toContain('fresh=1');
    expect(oidcStartUrl('', 'google', { client: 'web', fresh: undefined })).not.toContain('fresh');
    expect(oidcStartUrl('', 'zitadel', { client: 'web', next: '/calendar?x=1' })).toBe(
      '/api/v1/auth/oidc/zitadel/start?client=web&next=%2Fcalendar%3Fx%3D1',
    );
  });
});
