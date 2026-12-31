import { describe, expect, it } from 'vitest';

import { translate } from './i18n';
import { DEFAULT_GROUP, forAll } from './terms';
import {
  type ClubConfig,
  keepUnchanged,
  officeEmail,
  officeUrl,
  splitAtWord,
  assistants,
  allTermsOf,
  cleanLegal,
  configUpdatedAt,
  eventDefaultsOf,
  isColor,
  isHttpsUrl,
  isTermWord,
  legalOf,
  legalUrlsValid,
  matrixWithDefaults,
  mcpOn,
  parseHost,
  MODULE_TOPICS,
  MODULES,
  modulesOf,
  nameIsFixed,
  parseClubConfig,
  readReceiptsOn,
  parsePersonGb,
  parseWithin,
  PENDING_CONFIG_MS,
  type PendingConfig,
  personGb,
  profileFieldsOf,
  sameJson,
  settlePending,
  slugify,
  VIDEO_SECONDS,
  videoParallel,
  videoSeconds,
  withPending,
} from './club-config';
import type { ClubManifest } from './clubs';
import { NOTIFICATION_MATRIX } from './notification-matrix';
import { DEFAULT_PROFILE_FIELDS, PROFILE_FIELDS } from './profile';

const manifest = (terms: Record<string, string>, modules: string[], attachments = modules.includes('attachments'), unavailable: string[] = []): ClubManifest =>
  ({ terms: { de: terms }, modules, attachments, unavailable }) as unknown as ClubManifest;

describe('Begriffe', () => {
  it('alle Begriffe mit neutralem Standard, auch Gruppe', () => {
    const t = allTermsOf(null);
    expect(t.group.one).toBe('Gruppe');
    expect(t.group.the.nom).toBe('die Gruppe');
    expect(t.group.compound).toBe('Gruppen');
    expect(t.event.the.nom).toBe('der Termin');
    expect(t.member.other).toBe('Mitglieder');
    expect(t.department.this.dat).toBe('dieser Abteilung');
    expect(t.channel.a.acc).toBe('einen Kanal');
    expect(t.topic.none.nom).toBe('kein Thema');
  });

  it('Manifest vor Standard, Konfiguration vor Manifest', () => {
    const m = manifest({ 'group.one': 'Riege', 'group.other': 'Riegen', 'group.gender': 'f', 'event.one': 'Training', 'event.gender': 'n' }, []);
    const fromManifest = allTermsOf(m);
    expect(fromManifest.group.compound).toBe('Riegen');
    expect(fromManifest.event.the.nom).toBe('das Training');
    expect(fromManifest.event.other).toBe('Training'); // ohne Mehrzahl gilt die Einzahl
    const t = allTermsOf(m, { terms: { group: { one: 'Team', other: 'Teams', gender: 'n' } } });
    expect(t.group.the.dat).toBe('dem Team');
    expect(t.event.one).toBe('Training');
  });

  it('eigener Begriff ohne Geschlecht ist sächlich, nicht weiblich wie der Standard', () => {
    const t = allTermsOf(manifest({ 'group.one': 'Team' }, []));
    expect([t.group.one, t.group.other, t.group.the.nom]).toEqual(['Team', 'Team', 'das Team']);
  });

  it('Englisch nimmt Standardbegriffe und lässt deutsche Manifest-Nomen aus', () => {
    const t = allTermsOf(null, {}, DEFAULT_GROUP, 'en');
    expect(t.group.one).toBe('group');
    expect(t.group.the.nom).toBe('the group');
    expect(t.group.a.nom).toBe('a group');
    expect(t.event.the.nom).toBe('the event');
    expect(t.event.a.nom).toBe('an event');
    expect(t.department.one).toBe('department');
    expect(forAll(t.group)).toBe('For all groups');
    expect(allTermsOf(manifest({ 'group.one': 'Rudel', 'group.other': 'Rudel', 'group.gender': 'n' }, []), {}, DEFAULT_GROUP, 'en').group.one).toBe('group');
    expect(allTermsOf(null, {}, { one: 'Rudel', other: 'Rudel', gender: 'n' }, 'en').group.one).toBe('Rudel');
    expect(allTermsOf(null, { terms: { group: { one: 'Rudel', other: 'Rudel', gender: 'n' } } }, DEFAULT_GROUP, 'en').group.the.nom).toBe('the Rudel');
  });
});

describe('Mitgliederverwaltung', () => {
  it('Adresse nur, wenn sie gültig ist', () => {
    expect(officeEmail({})).toBe('');
    expect(officeEmail({ member_office: { email: 'mitglieder@example.org' } })).toBe('mitglieder@example.org');
    expect(officeEmail({ member_office: { email: 'a@example.org?cc=b@example.org' } })).toBe('');
  });

  it('Selbstbedienung nur über https', () => {
    expect(officeUrl({ member_office: { url: 'https://portal.example.org/ich' } })).toBe('https://portal.example.org/ich');
    expect(officeUrl({ member_office: { url: 'http://portal.example.org' } })).toBe('');
    expect(officeUrl({ member_office: { email: 'mitglieder@example.org' } })).toBe('');
  });

  it.each(['de', 'en'] as const)('jeder Hinweis nennt das Wort, das zum Link wird (%s)', (l) => {
    const word = translate(l, 'common.memberOffice');
    for (const key of ['profile.edit.sourceHint', 'profile.edit.sourceSelf', 'profile.edit.nameFixed', 'profile.edit.birthdayFixed', 'profile.edit.phoneFixed', 'profile.edit.addressFixed',
      'profile.identities.fromSource', 'onboarding.hello.nameFixed'])
      expect(splitAtWord(translate(l, key), word), key).not.toBeNull();
  });
});

describe('Klarnamen', () => {
  const on: ClubConfig = { real_names: { enabled: true } };
  it('fest nur mit Einstellung, Vor- und Nachname', () => {
    expect(nameIsFixed({}, { first_name: 'Paula', last_name: 'Beispiel' })).toBe(false);
    expect(nameIsFixed(on, { first_name: 'Paula', last_name: 'Beispiel' })).toBe(true);
    expect(nameIsFixed(on, { first_name: 'Paula', last_name: ' ' })).toBe(false);
    expect(nameIsFixed(on, undefined)).toBe(false);
  });

  it('jeder Schlüssel des Servers kommt in der App an, auch die Lesebestätigung', () => {
    const rows = ['read_receipts', 'real_names'].map((key) => ({ key, value: '{"enabled":false}' }));
    expect(readReceiptsOn(parseClubConfig(rows))).toBe(false);
    expect(parseClubConfig(rows).real_names).toEqual({ enabled: false });
  });
});

describe('Module', () => {
  it('ältere Server ohne Modulliste: alles an außer DEFAULT_OFF (Anhänge nur mit S3)', () => {
    const all = modulesOf(manifest({}, ['events', 'chat'], true));
    expect(MODULES.filter((m) => !all[m.key]).map((m) => m.key)).toEqual(['integrations', 'gcal', 'attendance', 'videos', 'personal_api', 'apps', 'live_location', 'drive']);
    expect(modulesOf(null).rides).toBe(true);
  });

  it('Assistenten sind an, bis der Verein sie abschaltet', () => {
    const cfg = (value: string) => parseClubConfig([{ key: 'personal_api', value }]);
    expect([mcpOn({}), mcpOn(cfg('{"mcp":true}')), mcpOn(cfg('{"mcp":false}'))]).toEqual([true, true, false]);
  });

  it('Vorgeschlagen ist nur Claude; eine leere Liste lässt niemanden zu', () => {
    const cfg = (value: string) => parseClubConfig([{ key: 'personal_api', value }]);
    expect([assistants({}), assistants(cfg('{"mcp":true}')), assistants(cfg('{"assistants":[]}'))]).toEqual([['claude.ai'], ['claude.ai'], []]);
    expect([' Claude.AI ', 'xn--bcher-kva.example'].map(parseHost)).toEqual(['claude.ai', 'xn--bcher-kva.example']);
    for (const bad of ['', 'localhost', '127.0.0.1', 'https://claude.ai', 'claude.ai/x', 'claude.ai:443', '*.claude.ai', 'a..b', 'claude.ai.']) expect(parseHost(bad)).toBeNull();
  });

  it('Manifest, dann der synchronisierte Schalter', () => {
    const m = manifest({}, ['rides', 'polls', 'news', 'guests', 'direct_messages', 'directory', 'ical']);
    expect(modulesOf(m).attachments).toBe(false);
    expect(modulesOf(m).rides).toBe(true);
    const off = modulesOf(m, { modules: { rides: false, polls: true } });
    expect(off.rides).toBe(false);
    expect(off.polls).toBe(true);
    // wieder einschalten wirkt sofort, auch wenn das Manifest noch den alten Stand hat
    expect(modulesOf(manifest({}, ['polls']), { modules: { rides: true } }).rides).toBe(true);
  });

  it('Anhänge brauchen den Server (S3), der Schalter allein reicht nicht', () => {
    const m = manifest({}, ['rides'], false, ['attachments']);
    expect(modulesOf(m, { modules: { attachments: true } }).attachments).toBe(false);
    expect(modulesOf(manifest({}, ['attachments']), { modules: { attachments: true } }).attachments).toBe(true);
  });

  it('Videos: standardmäßig aus, brauchen den Dienst und die Anhänge', () => {
    const on = { modules: { videos: true } };
    expect(modulesOf(manifest({}, ['rides', 'attachments'])).videos).toBe(false);
    expect(modulesOf(manifest({}, ['rides', 'attachments']), on).videos).toBe(true);
    expect(modulesOf(manifest({}, ['rides', 'attachments'], true, ['videos']), on).videos).toBe(false);
    expect(modulesOf(manifest({}, ['rides', 'attachments']), { modules: { videos: true, attachments: false } }).videos).toBe(false);
    expect([videoSeconds({}), videoParallel({})]).toEqual([30, 1]);
    const cfg = parseClubConfig([{ key: 'videos', value: '{"max_seconds":60,"parallel":2}' }]);
    expect([videoSeconds(cfg), videoParallel(cfg)]).toEqual([60, 2]);
    expect(['9', '10', '300', '301', '', '1.5', 'x'].map((v) => parseWithin(v, VIDEO_SECONDS))).toEqual([null, 10, 300, null, null, null, null]);
  });

  it('Integrationen sind standardmäßig aus, auch bei Servern, die die Module noch nicht kennen', () => {
    expect(modulesOf(null).integrations).toBe(false);
    expect(modulesOf(manifest({}, ['events', 'chat'])).integrations).toBe(false);
    expect(modulesOf(manifest({}, ['events', 'chat'])).rides).toBe(true);
    expect(modulesOf(manifest({}, ['rides'])).integrations).toBe(false);
    expect(modulesOf(manifest({}, ['rides', 'integrations'])).integrations).toBe(true);
    expect(modulesOf(manifest({}, ['rides']), { modules: { integrations: true } }).integrations).toBe(true);
    expect(MODULES.some((m) => m.key === 'integrations')).toBe(true);
    // in der Verwaltung steht jedes Modul unter genau einem Thema
    expect(MODULE_TOPICS.flatMap((x) => x.modules).sort()).toEqual(MODULES.map((m) => m.key).sort());
  });

  it('Google-Kalender ist standardmäßig aus, auch bei Servern, die die Module noch nicht kennen', () => {
    expect(modulesOf(null).gcal).toBe(false);
    expect(modulesOf(manifest({}, ['events', 'chat'])).gcal).toBe(false);
    expect(modulesOf(manifest({}, ['rides'])).gcal).toBe(false);
    expect(modulesOf(manifest({}, ['rides', 'gcal'])).gcal).toBe(true);
    expect(modulesOf(manifest({}, ['rides']), { modules: { gcal: true } }).gcal).toBe(true);
    expect(MODULES.some((m) => m.key === 'gcal')).toBe(true);
  });

  it('Anwesenheit ist standardmäßig aus, auch bei Servern, die das Modul noch nicht kennen', () => {
    expect(modulesOf(null).attendance).toBe(false);
    expect(modulesOf(manifest({}, ['rides'])).attendance).toBe(false);
    expect(modulesOf(manifest({}, ['rides', 'attendance'])).attendance).toBe(true);
    expect(modulesOf(manifest({}, ['rides']), { modules: { attendance: true } }).attendance).toBe(true);
  });

  it('ausgeschaltete Anhänge lassen sich sofort wieder einschalten (Manifest noch ohne „attachments“ in modules)', () => {
    const stale = manifest({}, ['rides'], true);
    expect(modulesOf(stale, { modules: { attachments: false } }).attachments).toBe(false);
    expect(modulesOf(stale, { modules: { attachments: true } }).attachments).toBe(true);
  });
});

describe('Konfiguration lesen', () => {
  it('JSON je Schlüssel, Unbekanntes und Kaputtes fällt weg', () => {
    const cfg = parseClubConfig([
      { key: 'modules', value: '{"rides": false}' },
      { key: 'terms', value: '{kaputt' },
      { key: 'geheim', value: '{"x": 1}' },
      { key: 'search', value: '[1, 2]' },
    ]);
    expect(cfg).toEqual({ modules: { rides: false } });
  });

  it('Profilfelder: ohne Sportarten keine Disziplinen', () => {
    expect(profileFieldsOf({}, PROFILE_FIELDS)).not.toContain('disciplines');
    const cfg = { profile: { disciplines: [{ id: 'rad', label: 'Radsport' }] } };
    expect(profileFieldsOf(cfg, PROFILE_FIELDS)).toEqual([...DEFAULT_PROFILE_FIELDS]); // die Adresse nur auf ausdrücklichen Wunsch
    expect(profileFieldsOf({ profile: { fields: ['city', 'address'] } }, PROFILE_FIELDS)).toEqual(['city', 'address']);
    expect(profileFieldsOf({ profile: { ...cfg.profile, fields: ['about', 'disciplines'] } }, PROFILE_FIELDS)).toEqual(['about', 'disciplines']);
  });

  it('Standardwerte für neue Termine', () => {
    expect(eventDefaultsOf({})).toEqual({ rsvp_deadline_min: null, waitlist: true, allow_guests: false, reminder_min: 120 });
    expect(eventDefaultsOf({ event_defaults: { allow_guests: true, reminder_min: 60 } })).toMatchObject({ allow_guests: true, reminder_min: 60, waitlist: true });
  });

  it('Datenschutz: leer ohne Eintrag, gespeicherte Werte gehen in das Formular', () => {
    expect(parseClubConfig([{ key: 'legal', value: '{"contact": "datenschutz@example.org"}' }])).toEqual({ legal: { contact: 'datenschutz@example.org' } });
    expect(legalOf({})).toEqual({ address: '', contact: '', hosting: '', privacy_url: '', imprint_url: '', account_deletion_url: '', privacy_text: { de: '', en: '' } });
    expect(legalOf({ legal: { address: 'Beispielweg 1', privacy_text: { en: 'Notes' } } })).toMatchObject({ address: 'Beispielweg 1', privacy_text: { de: '', en: 'Notes' } });
  });

  it('Datenschutz speichern: Leeres fällt weg (Startwert), Zeilen ohne Ränder, nur https', () => {
    const form = legalOf({});
    expect(cleanLegal(form)).toEqual({});
    const filled = {
      ...form,
      address: ' Beispielverein e. V. \n\n Beispielweg 1 \r\n12345 Beispielstadt ',
      contact: ' datenschutz@example.org\n',
      privacy_url: ' https://verein.example.org/privacy ',
      privacy_text: { de: '  **Fotos** bei Terminen  ', en: ' ' },
    };
    expect(cleanLegal(filled)).toEqual({
      address: 'Beispielverein e. V.\nBeispielweg 1\n12345 Beispielstadt',
      contact: 'datenschutz@example.org',
      privacy_url: 'https://verein.example.org/privacy',
      privacy_text: { de: '**Fotos** bei Terminen' },
    });
    expect(legalUrlsValid(cleanLegal(filled))).toBe(true);
    expect(legalUrlsValid({ imprint_url: 'http://verein.example.org/impressum' })).toBe(false);
  });

  it('Standardkanäle des Vereins in der Matrix', () => {
    const rows = matrixWithDefaults(NOTIFICATION_MATRIX, { notify_defaults: { rules: { event_created: { bell: false, push: true } } } });
    const r = rows.find((x) => x.key === 'event_created')!;
    expect([r.push, r.mail, r.bell]).toEqual([true, false, false]);
    expect(rows.find((x) => x.key === 'mention')).toEqual(NOTIFICATION_MATRIX.find((x) => x.key === 'mention'));
  });
});

describe('Unverändertes behält sein Objekt', () => {
  const rows = (links: string, terms: string) => [{ key: 'menu_links', value: links }, { key: 'terms', value: terms }];
  const LINK = '{"links":[{"title":"Satzung","url":"https://example.org/s"}]}';
  const before = parseClubConfig(rows(LINK, '{}'));

  it('auch wenn eine andere Einstellung ankommt oder die Schlüssel anders geordnet sind', () => {
    const now = keepUnchanged(before, parseClubConfig(rows('{"links":[{"url":"https://example.org/s","title":"Satzung"}]}', '{"x":1}')));
    expect(now.menu_links).toBe(before.menu_links);
    expect(now.terms).toEqual({ x: 1 });
  });

  it('Geändertes, Kürzeres und Entferntes kommt an', () => {
    expect(keepUnchanged(before, parseClubConfig(rows('{"links":[]}', '{}'))).menu_links).toEqual({ links: [] });
    expect(keepUnchanged(before, parseClubConfig(rows(LINK.replace('Satzung', 'Neu'), '{}'))).menu_links?.links?.[0]?.title).toBe('Neu');
    expect(keepUnchanged(before, {})).toEqual({});
  });
});

describe('Speicher pro Person', () => {
  it('Standard 2 GB, sonst der Wert des Vereins', () => {
    expect(personGb({})).toBe(2);
    expect(personGb(parseClubConfig([{ key: 'files', value: '{"person_gb":10}' }]))).toBe(10);
  });
  it('nimmt nur ganze Zahlen von 1 bis 1000', () => {
    expect(['1', ' 25 ', '1000'].map(parsePersonGb)).toEqual([1, 25, 1000]);
    expect(['', '0', '1001', '2,5', '1.5', '-3', '1e2', 'zwei'].map(parsePersonGb)).toEqual(Array(8).fill(null));
  });
});

describe('Prüfung', () => {
  it('Farben, Begriffe, Links, IDs', () => {
    expect(isColor('#117733')).toBe(true);
    expect(isColor('blau')).toBe(false);
    expect(isTermWord('Gruppe')).toBe(true);
    expect(isTermWord('<b>')).toBe(false);
    expect(isHttpsUrl('https://example.org/satzung')).toBe(true);
    expect(isHttpsUrl('http://example.org')).toBe(false);
    expect(slugify('Über den Verein!')).toBe('ueber-den-verein');
  });

  it('Schalter: gesendete Werte gelten, bis der Sync den Stand erreicht (aus, an, aus schnell hintereinander)', () => {
    const t0 = 1_000_000;
    const iso = (s: number) => `2026-10-15T12:00:0${s}.000Z`;
    const row = (value: string, s: number) => [{ key: 'modules', value, updated_at: iso(s) }];
    let rows = row('{"rides": true, "polls": true}', 0);
    let pending: PendingConfig = {};
    let server = 0;
    const view = () => modulesOf(null, withPending(parseClubConfig(rows), pending));
    const settle = (now: number) => (pending = settlePending(parseClubConfig(rows), configUpdatedAt(rows), pending, now));
    const tap = (k: 'rides' | 'polls', now: number) => {
      // wie admin/module.tsx: neuer Wert aus dem wirksamen Stand, gesendet als ganzer Schlüssel; Antwort mit updated_at
      const cfg = withPending(parseClubConfig(rows), pending);
      const v = !modulesOf(null, cfg)[k];
      pending = { ...pending, modules: { value: { ...cfg.modules, [k]: v }, updatedAt: iso(++server), at: now } };
      return v;
    };
    expect(tap('rides', t0)).toBe(false);
    settle(t0 + 100);
    expect(view().rides).toBe(false);
    // noch nicht synchronisiert: das zweite Tippen schaltet wieder ein, statt noch einmal „aus“ zu senden
    expect(tap('rides', t0 + 200)).toBe(true);
    expect(tap('rides', t0 + 300)).toBe(false);
    // ein anderes Modul direkt danach nimmt den gesendeten Stand mit, nicht den alten aus dem Sync
    expect(tap('polls', t0 + 400)).toBe(false);
    expect(pending.modules?.value).toEqual({ rides: false, polls: false });
    // der Sync liefert erst Zwischenstände, auch einen mit gleichem Wert für rides: der gesendete Stand bleibt
    rows = row('{"rides": false, "polls": true}', 1);
    settle(t0 + 1000);
    rows = row('{"rides": true, "polls": true}', 2);
    settle(t0 + 1100);
    expect(view()).toMatchObject({ rides: false, polls: false });
    // dann den letzten Stand (andere Reihenfolge der Schlüssel): erledigt, es gilt wieder nur der Sync
    rows = row('{"polls": false, "rides": false}', 4);
    settle(t0 + 2000);
    expect(pending).toEqual({});
    expect(view()).toMatchObject({ rides: false, polls: false });
  });

  it('Schalter: Zurücksetzen und Frist', () => {
    const synced = parseClubConfig([{ key: 'terms', value: '{"group": {"one": "Gruppe"}}' }]);
    const at = { terms: '2026-10-15T12:00:00.000Z' };
    const unset: PendingConfig = { terms: { value: undefined, at: 0 } };
    expect(withPending(synced, unset).terms).toBeUndefined();
    expect(settlePending(synced, at, unset, 10)).toBe(unset);
    expect(settlePending({}, {}, unset, 10)).toEqual({});
    // bleibt der Sync zurück (oder hängt), gewinnt er nach der Frist
    const stale: PendingConfig = { terms: { value: { group: { one: 'Team' } }, updatedAt: '2026-10-15T12:00:05.000Z', at: 0 } };
    expect(settlePending(synced, at, stale, PENDING_CONFIG_MS - 1)).toBe(stale);
    expect(settlePending(synced, at, stale, PENDING_CONFIG_MS)).toEqual({});
    expect(sameJson({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameJson([1, 2], [2, 1])).toBe(false);
  });
});
