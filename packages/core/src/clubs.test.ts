import { describe, expect, it } from 'vitest';

import {
  activateClub,
  addClub,
  apiBase,
  clubApiBase,
  clubDbFilename,
  ClubError,
  type ColorScheme,
  compareVersions,
  DEFAULT_COLORS,
  FONT_SETS,
  fontNames,
  emptyClubList,
  hostKey,
  manifestUrl,
  isNativeAuthCallback,
  nativeAuthRoute,
  nativeRedirectMatches,
  nativeRedirectUri,
  normalizeHost,
  parseManifest,
  removeClub,
  resolveDark,
  type SchemeDefault,
  seedFromBuild,
  term,
  updateClub,
} from './clubs';

const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof ClubError ? e.code : 'other';
  }
  return null;
};

const raw = () => ({
  schema: 1,
  server_version: '0.0.1',
  min_app_version: '0.1.0',
  club: { name: 'Radtreff Beispiel', short_name: 'Radtreff', logo: 'https://radtreff.example.org/branding/logo.svg', favicon: 'https://radtreff.example.org/branding/favicon.svg', wordmark: { light: null, dark: 'https://radtreff.example.org/w.svg' } },
  theme: {
    light: { primary: '#117733', navy: '#0a2a14', accent: '#88ccaa', signal: '#e8590c' },
    dark: { primary: '#88ccaa', navy: '#05140a', accent: '#88ccaa', signal: '#ff8a4c', background: '#0a2a14' },
  },
  terms: { de: { 'group.one': 'Gruppe', 'group.other': 'Gruppen' } },
  auth: {
    methods: [
      { id: 'google', type: 'oidc', label: 'Mit Google anmelden', icon: 'google' },
      { id: 'email', type: 'email', label: 'Link per Mail', icon: 'mail' },
    ] as unknown[],
    redirect_uri_native: 'org.clubforge.app:/oauth/radtreff.example.org',
  },
  endpoints: { api: 'https://radtreff.example.org/api/v1', sync: 'https://sync.radtreff.example.org' },
  modules: ['events', 'chat'],
});

const ME = '0192f0c1-0000-7000-8000-000000000001';

describe('normalizeHost', () => {
  it.each([
    ['bau.example.org', 'bau.example.org'],
    ['  BAU.Example.org  ', 'bau.example.org'],
    ['https://bau.example.org', 'bau.example.org'],
    ['https://bau.example.org/', 'bau.example.org'],
    ['HTTPS://bau.example.org/pfad?x=1#a', 'bau.example.org'],
    ['bau.example.org/.well-known/clubforge.json', 'bau.example.org'],
    ['bau.example.org:8443', 'bau.example.org:8443'],
    ['bau.example.org:443', 'bau.example.org'],
    ['bau.example.org.', 'bau.example.org'],
  ])('%s -> %s', (input, host) => expect(normalizeHost(input)).toBe(host));

  it('lehnt http und andere Schemata ab', () => {
    expect(code(() => normalizeHost('http://bau.example.org'))).toBe('insecure');
    expect(code(() => normalizeHost('ftp://bau.example.org'))).toBe('insecure');
  });

  it.each(['', '   '])('leer: %j', (s) => expect(code(() => normalizeHost(s))).toBe('empty'));

  it.each(['bau', 'localhost', 'bau example.org', 'bau..example.org', '-bau.example.org', 'bau.example.org:0', 'bau.example.org:99999', 'bau.example.org:x', 'user@bau.example.org', 'https://user:pw@bau.example.org', '.example.org', 'bau_x.example.org'])(
    'ungültig: %s',
    (s) => expect(code(() => normalizeHost(s))).toBe('invalid_host'),
  );

  it('baut die Manifest-Adresse', () => {
    expect(manifestUrl('bau.example.org:8443')).toBe('https://bau.example.org:8443/.well-known/clubforge.json');
  });

  it('hostKey ist für Schlüsselbund und Dateinamen unbedenklich', () => {
    expect(hostKey('bau.example.org:8443')).toBe('bau.example.org_8443');
  });
});

describe('compareVersions', () => {
  it('vergleicht numerisch', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.1')).toBe(0);
    expect(compareVersions('0.9', '1.0.0')).toBeLessThan(0);
  });
});

describe('parseManifest', () => {
  it('übernimmt ein gültiges Manifest', () => {
    const m = parseManifest(raw(), '0.1.0');
    expect(m.club.name).toBe('Radtreff Beispiel');
    expect(m.theme.light.primary).toBe('#117733');
    expect(m.theme.dark.background).toBe('#0a2a14');
    expect(m.auth.methods.map((x) => x.id)).toEqual(['google', 'email']);
    expect(m.modules).toEqual(['events', 'chat']);
    expect(apiBase(m)).toBe('https://radtreff.example.org');
  });

  it('füllt fehlende Farben und Logo mit Standardwerten', () => {
    const r = raw() as Record<string, unknown>;
    delete r.theme;
    (r.club as Record<string, unknown>).logo = null;
    delete (r.club as Record<string, unknown>).wordmark;
    delete (r.club as Record<string, unknown>).favicon; // ältere Server kennen das Feld nicht
    delete (r.club as Record<string, unknown>).short_name;
    const m = parseManifest(r, '0.1.0');
    expect(m.theme).toEqual({ ...DEFAULT_COLORS, font: 'fjalla-lato', customFont: null, scheme: 'choice', schemeDefault: 'system' });
    expect(m.club.logo).toBeNull();
    expect(m.club.favicon).toBeNull();
    expect(m.club.short_name).toBe('Radtreff Beispiel');
  });

  it('liest die Links unter legal und verwirft unsichere', () => {
    const r = raw() as Record<string, unknown>;
    expect(parseManifest(r, '0.1.0').legal).toEqual({ privacy: null, imprint: null, account_deletion: null });
    r.legal = { privacy: { de: 'https://radtreff.example.org/privacy' }, imprint: 'http://radtreff.example.org/impressum', account_deletion: 'https://radtreff.example.org/delete-account' };
    expect(parseManifest(r, '0.1.0').legal).toEqual({
      privacy: 'https://radtreff.example.org/privacy',
      imprint: null,
      account_deletion: 'https://radtreff.example.org/delete-account',
    });
  });

  it('liest Schrift und Farbschema der Marke, Unbekanntes fällt auf den Standard', () => {
    const r = raw() as Record<string, unknown> & { theme: Record<string, unknown> };
    r.theme.fonts = { set: 'bigshoulders-barlow', heading: 'Big Shoulders', body: 'Barlow Semi Condensed' };
    r.theme.scheme = 'dark';
    expect(parseManifest(r, '0.1.0').theme).toMatchObject({ font: 'bigshoulders-barlow', scheme: 'dark' });
    r.theme.fonts = { set: 'comic-sans' };
    r.theme.scheme = 'sepia';
    expect(parseManifest(r, '0.1.0').theme).toMatchObject({ font: 'fjalla-lato', scheme: 'choice' });
  });

  it('liest die Schrift der Instanz nur vollständig und vom Host der API', () => {
    const r = raw() as Record<string, unknown> & { theme: Record<string, unknown>; endpoints: { api: string } };
    const base = r.endpoints.api.replace(/\/api\/v1$/, '') + '/api/v1/branding/font';
    const face = (n: string) => ({ woff2: `${base}/${n}.woff2`, ttf: `${base}/${n}.ttf` });
    const files = { display: face('a'), regular: face('b'), bold: face('c') };
    r.theme.fonts = { set: 'custom', heading: 'Beispiel Sans', body: 'Beispiel Sans' };
    r.theme.custom_font = { name: 'Beispiel Sans', files, display_scale: 0.9, body_scale: 7 };
    const t = parseManifest(r, '0.1.0').theme;
    expect(t.font).toBe('custom');
    expect(t.customFont).toEqual({ name: 'Beispiel Sans', files, displayScale: 0.9, bodyScale: 1 });
    expect(fontNames(t.font, t.customFont)).toEqual({ heading: 'Beispiel Sans', body: 'Beispiel Sans' });
    // fremder Host oder fehlende Datei: keine Schrift der Instanz, Standardpaar
    for (const bad of [{ ...files, bold: { woff2: 'https://fonts.example.net/c.woff2', ttf: files.bold.ttf } }, { display: files.display, regular: files.regular }]) {
      r.theme.custom_font = { name: 'Beispiel Sans', files: bad };
      expect(parseManifest(r, '0.1.0').theme).toMatchObject({ font: 'fjalla-lato', customFont: null });
    }
    expect(fontNames('custom', null)).toEqual(FONT_SETS['fjalla-lato']);
  });

  it('entscheidet hell oder dunkel: Verein fest, sonst Person, sonst Start des Vereins, sonst Gerät', () => {
    const club = (scheme: ColorScheme, schemeDefault: SchemeDefault) => ({ scheme, schemeDefault });
    expect(resolveDark(club('dark', 'light'), 'light', false)).toBe(true);
    expect(resolveDark(club('light', 'dark'), 'dark', true)).toBe(false);
    expect(resolveDark(club('choice', 'dark'), 'club', false)).toBe(true);
    expect(resolveDark(club('choice', 'dark'), 'light', false)).toBe(false);
    expect(resolveDark(club('choice', 'system'), 'club', true)).toBe(true);
    expect(resolveDark(club('choice', 'light'), 'system', true)).toBe(true);
  });

  it('liest den Start des Farbschemas, ohne Angabe wie das Gerät (F-DAR-02 AK4)', () => {
    const r = raw() as Record<string, unknown> & { theme: Record<string, unknown> };
    expect(parseManifest(r, '0.1.0').theme.schemeDefault).toBe('system');
    r.theme.scheme_default = 'dark';
    expect(parseManifest(r, '0.1.0').theme.schemeDefault).toBe('dark');
    r.theme.scheme_default = 'sepia';
    expect(parseManifest(r, '0.1.0').theme.schemeDefault).toBe('system');
  });

  it('ergänzt einzelne fehlende Farben', () => {
    const r = raw();
    delete (r.theme.light as Record<string, unknown>).signal;
    expect(parseManifest(r, '0.1.0').theme.light.signal).toBe(DEFAULT_COLORS.light.signal);
  });

  it('verlangt mindestens ein Objekt mit Schema', () => {
    expect(code(() => parseManifest(null, '1.0.0'))).toBe('invalid_manifest');
    expect(code(() => parseManifest('x', '1.0.0'))).toBe('invalid_manifest');
    expect(code(() => parseManifest([], '1.0.0'))).toBe('invalid_manifest');
    expect(code(() => parseManifest({ ...raw(), schema: undefined }, '1.0.0'))).toBe('invalid_manifest');
  });

  it('erkennt ein neueres Schema', () => {
    expect(code(() => parseManifest({ ...raw(), schema: 2 }, '1.0.0'))).toBe('unsupported_schema');
  });

  it('verlangt die Pflichtfelder', () => {
    const noName = raw();
    (noName.club as Record<string, unknown>).name = '';
    expect(code(() => parseManifest(noName, '0.1.0'))).toBe('invalid_manifest');
    const noEndpoints = { ...raw(), endpoints: undefined };
    expect(code(() => parseManifest(noEndpoints, '0.1.0'))).toBe('invalid_manifest');
  });

  it('liest nur gültige Anmeldewege; ältere Manifeste ohne Wege bleiben lesbar', () => {
    const r = raw();
    r.auth.methods = [
      { id: 'google', type: 'oidc', label: 'Google', icon: 'google' },
      { id: 'Böse', type: 'oidc', label: 'x' },
      { id: 'saml', type: 'saml', label: 'SAML' },
      { id: 'ms', type: 'oidc', label: 'Microsoft', icon: 'unbekannt' },
      'kaputt',
    ];
    expect(parseManifest(r, '0.1.0').auth.methods).toEqual([
      { id: 'google', type: 'oidc', label: 'Google', icon: 'google' },
      { id: 'ms', type: 'oidc', label: 'Microsoft', icon: 'key' },
    ]);
    const old = raw() as Record<string, unknown>;
    old.auth = { issuer: 'https://login.radtreff.example.org', client_id_native: 'abc', redirect_uri_native: null };
    expect(parseManifest(old, '0.1.0').auth.methods).toEqual([]);
  });

  it('liest das Push-Gateway der Desktop-App, ohne den Verein an einem unsicheren Wert scheitern zu lassen', () => {
    expect(parseManifest(raw(), '0.1.0').endpoints.push_gateway).toBeNull();
    const withGw = raw();
    (withGw.endpoints as Record<string, unknown>).push_gateway = 'https://push.example.org';
    expect(parseManifest(withGw, '0.1.0').endpoints.push_gateway).toBe('https://push.example.org');
    (withGw.endpoints as Record<string, unknown>).push_gateway = 'http://push.example.org';
    expect(parseManifest(withGw, '0.1.0').endpoints.push_gateway).toBeNull();
  });

  it('liest die Transporte des Push-Gateways; ohne Angabe gibt es keine', () => {
    expect(parseManifest(raw(), '0.1.0').push_gateway_transports).toEqual([]);
    expect(parseManifest({ ...raw(), push_gateway_transports: ['apns', 7, 'fcm'] }, '0.1.0').push_gateway_transports).toEqual(['apns', 'fcm']);
    expect(parseManifest({ ...raw(), push_gateway_transports: 'apns' }, '0.1.0').push_gateway_transports).toEqual([]);
  });

  it('lehnt zu alte Apps ab', () => {
    expect(code(() => parseManifest({ ...raw(), min_app_version: '1.3.0' }, '1.2.9'))).toBe('app_too_old');
    try {
      parseManifest({ ...raw(), min_app_version: '1.3.0' }, '1.2.9');
    } catch (e) {
      expect((e as ClubError).detail).toBe('1.3.0');
    }
    expect(code(() => parseManifest({ ...raw(), min_app_version: '1.3.0' }, '1.3.0'))).toBeNull();
    expect(code(() => parseManifest({ ...raw(), min_app_version: 'neu' }, '1.3.0'))).toBe('invalid_manifest');
  });

  it('lehnt alles außer https ab', () => {
    for (const patch of [
      (r: ReturnType<typeof raw>) => (r.endpoints.api = 'http://radtreff.example.org/api/v1'),
      (r: ReturnType<typeof raw>) => (r.endpoints.sync = 'http://sync.radtreff.example.org'),
      (r: ReturnType<typeof raw>) => (r.club.logo = 'http://radtreff.example.org/logo.svg'),
      (r: ReturnType<typeof raw>) => (r.club.favicon = 'javascript:alert(1)'),
      (r: ReturnType<typeof raw>) => (r.club.wordmark.dark = 'javascript:alert(1)'),
    ]) {
      const r = raw();
      patch(r);
      expect(code(() => parseManifest(r, '0.1.0'))).toMatch(/insecure|invalid_manifest/);
      expect(code(() => parseManifest(r, '0.1.0'))).not.toBeNull();
    }
    const r = raw();
    r.endpoints.api = 'http://radtreff.example.org/api/v1';
    expect(code(() => parseManifest(r, '0.1.0'))).toBe('insecure');
  });

  it('lehnt eine fremde Rückleitung ab', () => {
    const r = raw();
    r.auth.redirect_uri_native = 'com.example.fremd:/oauth';
    expect(code(() => parseManifest(r, '0.1.0'))).toBe('invalid_manifest');
  });

  it('bindet API und Rückleitung an den eingegebenen Host', () => {
    expect(parseManifest(raw(), '0.1.0', 'radtreff.example.org').auth.redirect_uri_native).toBe('org.clubforge.app:/oauth/radtreff.example.org');
    // Fremdes Manifest mit Issuer, Client und Rückleitung von radtreff, die API zeigt auf sich selbst
    const evil = raw();
    evil.endpoints.api = 'https://evil.example.net/api/v1';
    expect(code(() => parseManifest(evil, '0.1.0', 'evil.example.net'))).toBeNull();
    expect(parseManifest(evil, '0.1.0', 'evil.example.net').auth.redirect_uri_native).toBe('org.clubforge.app:/oauth/evil.example.net');
    // API an einem anderen Host als dem eingegebenen
    expect(code(() => parseManifest(evil, '0.1.0', 'radtreff.example.org'))).toBe('invalid_manifest');
    const port = raw();
    port.endpoints.api = 'https://radtreff.example.org:8443/api/v1';
    expect(code(() => parseManifest(port, '0.1.0', 'radtreff.example.org'))).toBe('invalid_manifest');
    expect(parseManifest(port, '0.1.0', 'radtreff.example.org:8443').auth.redirect_uri_native).toBe('org.clubforge.app:/oauth/radtreff.example.org');
    // Eigene Rückleitung des Servers gilt mit Host nicht; die Form mit Host registriert jede Instanz
    const own = raw();
    own.auth.redirect_uri_native = 'org.clubforge.app:/oauth/andere.example.org';
    expect(parseManifest(own, '0.1.0', 'radtreff.example.org').auth.redirect_uri_native).toBe('org.clubforge.app:/oauth/radtreff.example.org');
    expect(parseManifest(own, '0.1.0').auth.redirect_uri_native).toBe('org.clubforge.app:/oauth/andere.example.org');
  });

  it('lehnt ungültige Farben ab', () => {
    const r = raw();
    r.theme.light.primary = 'rot';
    expect(code(() => parseManifest(r, '0.1.0'))).toBe('invalid_manifest');
    const s = raw();
    s.theme.dark.accent = 'url(x)';
    expect(code(() => parseManifest(s, '0.1.0'))).toBe('invalid_manifest');
  });

  it('gibt unbekannte Felder nicht weiter', () => {
    const m = parseManifest({ ...raw(), extra: 1, legal: { privacy: {}, extra: 'x' } }, '0.1.0');
    expect(Object.keys(m).sort()).toEqual(['attachments', 'auth', 'club', 'endpoints', 'face_check', 'group_images', 'legal', 'maps', 'member_office', 'min_app_version', 'modules',
      'push_gateway_transports', 'read_receipts', 'schema', 'semantic_search', 'server_version', 'terms', 'theme', 'unavailable']);
    expect(m.legal).toEqual({ privacy: null, imprint: null, account_deletion: null });
  });

  it('nimmt als Mitgliederverwaltung nur eine reine Mail-Adresse', () => {
    expect(parseManifest(raw(), '0.1.0').member_office).toBeNull();
    expect(parseManifest({ ...raw(), member_office: 'mitglieder@example.org' }, '0.1.0').member_office).toBe('mitglieder@example.org');
    expect(parseManifest({ ...raw(), member_office: 'a@example.org?bcc=b@example.org' }, '0.1.0').member_office).toBeNull();
  });

  it('meldet die semantische Suche nur bei true', () => {
    expect(parseManifest(raw(), '0.1.0').semantic_search).toBe(false);
    expect(parseManifest({ ...raw(), semantic_search: true }, '0.1.0').semantic_search).toBe(true);
    expect(parseManifest({ ...raw(), semantic_search: 'ja' }, '0.1.0').semantic_search).toBe(false);
  });

  it('meldet Gruppenbilder nur bei true; ältere Server nennen sie nicht', () => {
    expect(parseManifest(raw(), '0.1.0').group_images).toBe(false);
    expect(parseManifest({ ...raw(), group_images: true }, '0.1.0').group_images).toBe(true);
  });

  it('meldet die Gesichtsprüfung nur bei true', () => {
    expect(parseManifest(raw(), '0.1.0').face_check).toBe(false);
    expect(parseManifest({ ...raw(), face_check: true }, '0.1.0').face_check).toBe(true);
  });

  it('liest technisch nicht verfügbare Module (z. B. Anhänge ohne S3); fehlt die Angabe, keine', () => {
    expect(parseManifest(raw(), '0.1.0').unavailable).toEqual([]);
    expect(parseManifest({ ...raw(), unavailable: ['attachments', 3] }, '0.1.0').unavailable).toEqual(['attachments']);
  });

  it('liest den Schalter für Anhänge; fehlt er, gelten Anhänge als aus', () => {
    expect(parseManifest(raw(), '0.1.0').attachments).toBe(false);
    expect(parseManifest({ ...raw(), attachments: true }, '0.1.0').attachments).toBe(true);
    expect(parseManifest({ ...raw(), attachments: 'ja' }, '0.1.0').attachments).toBe(false);
  });

  it('liest die Karte; fehlt sie oder ist sie unvollständig oder unsicher, gibt es keine', () => {
    const maps = {
      pmtiles: 'https://bau.example.org/maps/basemap.pmtiles',
      glyphs: 'https://bau.example.org/maps/fonts/{fontstack}/{range}.pbf',
      sprite: 'https://bau.example.org/maps/sprites/v4/',
      attribution: '© OpenStreetMap-Mitwirkende',
      attribution_url: 'https://www.openstreetmap.org/copyright',
      build: '20261013',
    };
    expect(parseManifest(raw(), '0.1.0').maps).toBe(false);
    expect(parseManifest({ ...raw(), maps: false }, '0.1.0').maps).toBe(false);
    expect(parseManifest({ ...raw(), maps }, '0.1.0').maps).toEqual({ ...maps, sprite: 'https://bau.example.org/maps/sprites/v4' });
    expect(parseManifest({ ...raw(), maps: { ...maps, build: null, attribution_url: 'javascript:x' } }, '0.1.0').maps).toMatchObject({ build: null, attribution_url: null });
    expect(parseManifest({ ...raw(), maps: { ...maps, pmtiles: 'http://bau.example.org/x.pmtiles' } }, '0.1.0').maps).toBe(false);
    expect(parseManifest({ ...raw(), maps: { ...maps, glyphs: 'https://bau.example.org/fonts.pbf' } }, '0.1.0').maps).toBe(false);
    expect(parseManifest({ ...raw(), maps: { pmtiles: maps.pmtiles } }, '0.1.0').maps).toBe(false);
  });

  it('clubApiBase fällt ohne Manifest auf den Host zurück', () => {
    expect(clubApiBase({ host: 'bau.example.org:8443', manifest: null })).toBe('https://bau.example.org:8443');
    expect(clubApiBase({ host: 'radtreff.example.org', manifest: parseManifest(raw(), '0.1.0') })).toBe('https://radtreff.example.org');
  });

  it('apiBase entfernt /api/v1 und Schrägstriche', () => {
    const m = parseManifest(raw(), '0.1.0');
    expect(apiBase({ ...m, endpoints: { ...m.endpoints, api: 'https://app.example.org:8443/api/v1/' } })).toBe('https://app.example.org:8443');
  });
});

describe('term', () => {
  it('liest Begriffe des Vereins, sonst den Ersatz', () => {
    const m = parseManifest(raw(), '0.1.0');
    expect(term(m, 'group.one', 'Rudel')).toBe('Gruppe');
    expect(term(m, 'group.other', 'Rudel')).toBe('Gruppen');
    expect(term(m, 'group.one', 'Rudel', 'en')).toBe('Gruppe');
    expect(term(null, 'group.one', 'Rudel')).toBe('Rudel');
    expect(term({ ...m, terms: {} }, 'group.one', 'Rudel')).toBe('Rudel');
  });
});

describe('Vereinsliste', () => {
  const m = () => parseManifest(raw(), '0.1.0');

  it('legt Vereine an und aktiviert den neuen', () => {
    let l = addClub(emptyClubList(), { host: 'bau.example.org', manifest: null, member_id: 'm1' }, 100);
    expect(l.active).toBe('bau.example.org');
    l = addClub(l, { host: 'radtreff.example.org', manifest: m() }, 200);
    expect(l.clubs.map((c) => c.host)).toEqual(['bau.example.org', 'radtreff.example.org']);
    expect(l.active).toBe('radtreff.example.org');
    expect(l.clubs[1]).toMatchObject({ member_id: null, last_used: 200, unread: 0, legacy_db: false, push: null });
  });

  it('ein schon verbundener Verein wird nur aktiviert und behält seine Daten', () => {
    let l = addClub(emptyClubList(), { host: 'bau.example.org', manifest: null, member_id: 'm1' }, 100);
    l = addClub(l, { host: 'radtreff.example.org', manifest: m(), member_id: 'm2' }, 200);
    l = addClub(l, { host: 'bau.example.org', manifest: null }, 300);
    expect(l.clubs).toHaveLength(2);
    expect(l.active).toBe('bau.example.org');
    expect(l.clubs[0]).toMatchObject({ member_id: 'm1', last_used: 300 });
  });

  it('wechselt zwischen Vereinen und ignoriert unbekannte', () => {
    let l = addClub(emptyClubList(), { host: 'a.example.org', manifest: null }, 1);
    l = addClub(l, { host: 'b.example.org', manifest: null }, 2);
    const back = activateClub(l, 'a.example.org', 5);
    expect(back.active).toBe('a.example.org');
    expect(back.clubs.find((c) => c.host === 'a.example.org')?.last_used).toBe(5);
    expect(activateClub(l, 'x.example.org', 9)).toBe(l);
  });

  it('entfernt Vereine; der zuletzt genutzte übrige wird aktiv, zuletzt keiner', () => {
    let l = addClub(emptyClubList(), { host: 'a.example.org', manifest: null }, 1);
    l = addClub(l, { host: 'b.example.org', manifest: null }, 2);
    l = addClub(l, { host: 'c.example.org', manifest: null }, 3);
    l = activateClub(l, 'a.example.org', 10);
    l = removeClub(l, 'a.example.org');
    expect(l.clubs.map((c) => c.host)).toEqual(['b.example.org', 'c.example.org']);
    expect(l.active).toBe('c.example.org');
    expect(removeClub(l, 'b.example.org').active).toBe('c.example.org'); // inaktiver Verein: Auswahl bleibt
    l = removeClub(removeClub(l, 'c.example.org'), 'b.example.org');
    expect(l).toMatchObject({ clubs: [], active: null });
  });

  it('merkt sich Mitglied, Manifest und Push-Platz je Verein', () => {
    let l = addClub(emptyClubList(), { host: 'a.example.org', manifest: null }, 1);
    l = updateClub(l, 'a.example.org', { member_id: 'm9', manifest: m() });
    expect(l.clubs[0].member_id).toBe('m9');
    expect(l.clubs[0].manifest?.club.name).toBe('Radtreff Beispiel');
    l = updateClub(l, 'a.example.org', { unread: 4 });
    expect(addClub(l, { host: 'a.example.org', manifest: null }, 5).clubs[0].unread).toBe(4);
    l = updateClub(l, 'a.example.org', { unsent: 2 });
    expect(addClub(l, { host: 'a.example.org', manifest: null }, 5).clubs[0].unsent).toBe(2);
    expect(updateClub(l, 'a.example.org', { member_id: null }).clubs[0].unsent).toBe(0);
    l = updateClub(l, 'a.example.org', { push: { token: 't', registered_at: 1 } });
    expect(l.clubs[0].push).toEqual({ token: 't', registered_at: 1 });
  });

  it('ändert die Eingabe nicht', () => {
    const l = addClub(emptyClubList(), { host: 'a.example.org', manifest: null }, 1);
    const frozen = JSON.stringify(l);
    addClub(l, { host: 'b.example.org', manifest: null }, 2);
    removeClub(l, 'a.example.org');
    activateClub(l, 'a.example.org', 3);
    expect(JSON.stringify(l)).toBe(frozen);
  });
});

describe('Übernahme aus der Einzel-Installation', () => {
  it('übernimmt Verein und Anmeldung der festen API-Adresse samt alter Datenbank', () => {
    const l = seedFromBuild(emptyClubList(), { apiUrl: 'https://bau.example.org', hasLegacyToken: true }, 50);
    expect(l.active).toBe('bau.example.org');
    expect(l.seeded).toBe(true);
    expect(l.clubs).toHaveLength(1);
    expect(l.clubs[0]).toMatchObject({ host: 'bau.example.org', manifest: null, member_id: null, legacy_db: true, last_used: 50 });
    expect(clubDbFilename(l.clubs[0], ME)).toBe(`cf-${ME}.db`);
  });

  it('ohne gespeichertes Token: vorbelegt, aber mit neuem Datenbanknamen', () => {
    const l = seedFromBuild(emptyClubList(), { apiUrl: 'https://bau.example.org/', hasLegacyToken: false }, 50);
    expect(l.clubs[0].legacy_db).toBe(false);
    expect(clubDbFilename(l.clubs[0], ME)).toBe(`cf-bau.example.org-${ME}.db`);
  });

  it('läuft nur einmal: ein entfernter Verein kommt nicht zurück', () => {
    let l = seedFromBuild(emptyClubList(), { apiUrl: 'https://bau.example.org', hasLegacyToken: true }, 50);
    l = removeClub(l, 'bau.example.org');
    const again = seedFromBuild(l, { apiUrl: 'https://bau.example.org', hasLegacyToken: true }, 60);
    expect(again).toBe(l);
    expect(again.clubs).toEqual([]);
    expect(again.active).toBeNull();
  });

  it('ohne API-Adresse oder mit Adresse ohne https passiert nichts', () => {
    const e = emptyClubList();
    expect(seedFromBuild(e, { apiUrl: undefined, hasLegacyToken: true }, 1)).toBe(e);
    expect(seedFromBuild(e, { apiUrl: '', hasLegacyToken: true }, 1)).toBe(e);
    expect(seedFromBuild(e, { apiUrl: 'http://192.168.0.2:8000', hasLegacyToken: true }, 1)).toBe(e);
  });

  it('legt einen schon bekannten Verein nicht doppelt an', () => {
    const l0 = addClub(emptyClubList(), { host: 'bau.example.org', manifest: null, member_id: 'm1' }, 1);
    const l = seedFromBuild(l0, { apiUrl: 'https://bau.example.org', hasLegacyToken: true }, 9);
    expect(l.clubs).toHaveLength(1);
    expect(l.clubs[0].legacy_db).toBe(false);
    expect(l.seeded).toBe(true);
  });
});

describe('Dateinamen und Rückleitung', () => {
  it('trennt die Datenbanken nach Verein und Mitglied', () => {
    const a = { host: 'a.example.org', legacy_db: false };
    const b = { host: 'b.example.org:8443', legacy_db: false };
    expect(clubDbFilename(a, ME)).not.toBe(clubDbFilename(b, ME));
    expect(clubDbFilename(b, ME)).toBe(`cf-b.example.org_8443-${ME}.db`);
  });

  it('nimmt nur Kennungen, die kein Pfad sein können', () => {
    for (const bad of ['../x', '..', '', 'm1', `${ME}/../y`]) {
      expect(() => clubDbFilename({ host: 'a.example.org', legacy_db: false }, bad)).toThrow('invalid_manifest');
    }
  });

  it('nutzt die Rückleitung des Servers, sonst die Form mit Host', () => {
    const club = { host: 'radtreff.example.org', manifest: parseManifest(raw(), '0.1.0') };
    expect(nativeRedirectUri(club)).toBe('org.clubforge.app:/oauth/radtreff.example.org');
    expect(nativeRedirectUri({ host: 'bau.example.org:8443', manifest: null })).toBe('org.clubforge.app:/oauth/bau.example.org');
  });

  it('erkennt die Rückleitung auch mit den Schrägstrichen von Android', () => {
    const want = 'org.clubforge.app:/oauth/bau.example.org';
    expect(nativeRedirectMatches('org.clubforge.app:/oauth/bau.example.org?code=x&state=y', want)).toBe(true);
    expect(nativeRedirectMatches('org.clubforge.app://oauth/bau.example.org?code=x&state=y', want)).toBe(true);
    expect(nativeRedirectMatches('org.clubforge.app:///oauth/bau.example.org#z', want)).toBe(true);
    expect(nativeRedirectMatches('ORG.CLUBFORGE.APP://oauth/bau.example.org', want)).toBe(true);
    expect(nativeRedirectMatches('org.clubforge.app://oauth/andere.example.org?code=x', want)).toBe(false);
    expect(nativeRedirectMatches('org.clubforge.app://oauth/bau.example.org.evil?code=x', want)).toBe(false);
    expect(nativeRedirectMatches('org.clubforge.app://join?host=bau.example.org', want)).toBe(false);
    expect(nativeRedirectMatches('https://bau.example.org/oauth/bau.example.org', want)).toBe(false);
    expect(isNativeAuthCallback('org.clubforge.app://oauth/app.example.org?code=x&state=y')).toBe(true);
    expect(isNativeAuthCallback('org.clubforge.app://join?host=bau.example.org')).toBe(false);
    expect(nativeAuthRoute('org.clubforge.app://oauth/bau.example.org?code=x&state=y', false)).toBeNull();
    expect(nativeAuthRoute('org.clubforge.app://oauth/bau.example.org?code=x', true)).toBe('/');
    expect(nativeAuthRoute('org.clubforge.app://join?host=bau.example.org', false)).toBe(
      'org.clubforge.app://join?host=bau.example.org',
    );
  });
});
