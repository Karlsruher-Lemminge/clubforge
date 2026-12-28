import { describe, expect, it } from 'vitest';

import { translate } from './i18n';
import { type AdminPlugin, pluginUpdate, PLUGIN_ACCESS_HINTS, PLUGIN_GROUP_HINTS, pluginAccessHints, formHasReviewer, publicFormUrl, type PluginManifest, type PluginScopeInfo, pluginChoice, pluginFacts, pluginGroupHints, pluginNotices, type PluginEventInfo, pluginServiceChoice, pluginServiceMove, type PluginSetting, pluginSettingInput, manifestText, pageRecognizes, pluginWidened, toggleScope } from './plugins-admin';

const manifest: PluginManifest = {
  id: 'beispiel', version: '1.0.0', name: { de: 'Beispiel', en: 'Example' }, description: { de: 'Text' }, publisher: { name: 'Beispielverein' },
  identity: 'required', scopes: ['events:read'], optional_scopes: ['commitments:read', 'notify:send'],
  settings: [{ key: 'region', type: 'text', label: { de: 'Region' } }], roles: [{ id: 'kasse', label: { de: 'Kasse' } }],
  collections: { beleg: { owner: 'member', read: ['author', 'role:kasse'], write: ['author', 'plugin'] } },
  pages: [{ id: 'start', title: { de: 'Start' }, kind: 'app' }, { id: 'karte', title: { de: 'Karte' }, kind: 'external_app', url: 'https://karte.example.org/x' }],
  stats: { visible_to: ['club_admin'] }, connect_hosts: ['api.example.org', 'neu.example.org'],
  service: { mode: 'proxied', egress_hosts: ['ziel.example.org'] }, webhooks: ['EventUpdated'],
};
const info = (scope: string, requires: string[] = []): PluginScopeInfo => ({ scope, label: `Text ${scope}`, allows: '', warning: null, requires, groups: false });
const scopes = [info('events:read'), info('commitments:read', ['events:read', 'notify:send']), info('notify:send')];
const events: PluginEventInfo[] = [{ type: 'EventUpdated', label: 'Termin geändert', always: false }, { type: 'MemberAnonymized', label: 'Mitglied gelöscht', always: true }];
const texts = { scopes, events };
const plugin = {
  version: '1.0.0',
  scopes: ['events:read', 'notify:send'], connect_hosts: ['api.example.org'], service_url: 'https://alt.example.org', group_ids: ['g'], groups_bound: true, manifest: { ...manifest, service: { mode: 'external' } },
  roles: { kasse: { club_roles: ['r'], member_ids: [] }, weg: { club_roles: ['x'], member_ids: [] } },
} as unknown as AdminPlugin;

describe('Plugins verwalten', () => {
  it('der Hinweis auf erkennbare Personen gilt eigenen Seiten, die für die Person lesen', () => {
    expect(pageRecognizes(manifest)).toBe(true);
    expect(pageRecognizes({ ...manifest, identity: 'none' })).toBe(false);
    expect(pageRecognizes({ ...manifest, pages: manifest.pages.filter((p) => p.kind !== 'app') })).toBe(false);
  });

  it('jede Stelle einer Ausweitung ist ein Satz, deutsch und englisch', () => {
    // alle Formen aus server/clubforge/plugins/changes.py
    const codes = [
      'identity', 'name', 'publisher', 'package', 'service', 'service/removed', 'scopes/events:read', 'webhooks/EventUpdated', 'egress_hosts/ziel.example.org', 'connect_hosts/api.example.org',
      'pages/karte', 'stats/club_admin', 'settings/region', 'collections/beleg', 'collections/beleg/owner', 'collections/beleg/sync',
      'collections/beleg/read/role:kasse', 'collections/beleg/write/plugin',
    ];
    for (const locale of ['de', 'en'] as const) {
      const lines = codes.map((c) => pluginWidened(c, manifest, texts, locale));
      expect(lines.filter((l, i) => l === codes[i] || l.includes('admin.plugins') || l.includes('{'))).toEqual([]);
      expect(new Set(lines).size).toBe(codes.length);
    }
    expect(pluginWidened('collections/beleg/read/role:kasse', manifest, texts, 'de')).toContain('Kasse');
    expect(pluginWidened('pages/karte', manifest, texts, 'de')).toContain('karte.example.org');
    expect(pluginWidened('scopes/events:read', manifest, texts, 'de')).toContain('Text events:read');
    const notices = [{ id: 'neu', to: 'role:fehlt', title: { de: 'Neuer Beleg', en: 'New receipt' }, body: { de: 'Bitte prüfen' } }, { id: 'ich', to: 'self', title: { de: 'Erledigt' } }];
    expect(pluginNotices({ ...manifest, notices }, 'de')).toEqual([{ id: 'neu', to: 'An die Rolle „fehlt“', text: 'Neuer Beleg: Bitte prüfen' }, { id: 'ich', to: 'An die Person selbst', text: 'Erledigt' }]);
    expect(pluginNotices(manifest, 'de')).toEqual([]);
    expect(pluginWidened('neu/etwas', manifest, texts, 'de')).toBe('neu/etwas');
    expect(pluginWidened('webhooks/EventUpdated', manifest, texts, 'de')).toContain('Termin geändert');
  });

  it('nennt Bedingungen zu Alter und Geschlecht im Klartext', () => {
    const m = { ...manifest, checks: [{ id: 'frauen', label: { de: 'Frauenliga' }, gender: 'w' as const, min_age: null }, { id: 'masters', label: { de: 'Masters' }, min_age: 40, max_age: 99 }] };
    expect(pluginFacts(m, events, 'de').join()).toContain('Frauenliga (nur Frauen); Masters (ab 40 Jahren, bis 99 Jahre)');
    expect(pluginWidened('checks/masters', m, texts, 'de')).toContain('Masters (ab 40 Jahren');
    expect(pluginWidened('checks/frauen', m, texts, 'en')).toContain('women only');
  });

  it('nennt Daten, Dienst und fremde Seiten', () => {
    for (const locale of ['de', 'en'] as const) {
      const facts = pluginFacts(manifest, events, locale);
      expect(facts).toHaveLength(9);
      expect(facts.join()).toMatch(/Termin geändert.*Mitglied gelöscht/);
      expect(facts.join()).not.toMatch(/EventUpdated|MemberAnonymized/);
      expect(facts.join()).not.toMatch(/admin\.plugins|\{/);
    }
    const first = (m: Partial<PluginManifest>) => pluginFacts({ ...manifest, ...m }, events, 'de')[0];
    expect(first({ identity: 'none' })).not.toBe(first({}));
    // „nicht am Namen“ stimmt nicht, wenn ein Recht Namen nennt, auch ein freiwilliges
    expect(first({})).toContain('nicht am Namen');
    for (const m of [{ scopes: ['members:read'] }, { optional_scopes: ['identity:name'] }]) expect(first(m)).toContain('auch ihre Namen');
  });

  it('belegt nur vor, was schon erteilt war und noch passt', () => {
    expect(pluginChoice(plugin, manifest)).toEqual({
      scopes: ['events:read', 'notify:send'], connect_hosts: ['api.example.org'], roles: { kasse: { club_roles: ['r'], member_ids: [] } }, group_ids: ['g'], groups_bound: true, service_url: '',
    });
    expect(pluginChoice(plugin, { ...manifest, service: { mode: 'external' } }).service_url).toBe('https://alt.example.org');
    expect(pluginChoice({ ...plugin, manifest: null, service_url: null }, { ...manifest, service: { mode: 'external', url: 'https://neu.example.org' } }).service_url).toBe('https://neu.example.org');
  });

  it('behält die Adresse des Dienstes und fragt nur, wenn das Manifest eine neue nennt', () => {
    const at = (url?: string) => ({ ...manifest, service: { mode: 'external' as const, url } });
    const own = { ...plugin, manifest: at('https://a.example.org/') };
    expect([pluginServiceChoice(own, at('https://a.example.org')), pluginChoice(own, at('https://a.example.org')).service_url]).toEqual([null, 'https://alt.example.org']);
    expect(pluginServiceChoice(own, at('https://neu.example.org/'))).toEqual({ current: 'https://alt.example.org', suggested: 'https://neu.example.org' });
    expect(pluginChoice(own, at('https://neu.example.org')).service_url).toBe('');
    expect(pluginServiceChoice(own, at('https://alt.example.org'))).toBeNull();
    // die Adresse eines Containers taugt nicht für einen äußeren Dienst
    const inside = { ...plugin, manifest, service_url: 'http://plugin-beispiel:8080' };
    expect(pluginChoice(inside, at('https://neu.example.org')).service_url).toBe('https://neu.example.org');
  });

  it('meldet jede geänderte Adresse des Dienstes und ob der Host gleich bleibt', () => {
    const outside = { ...manifest, service: { mode: 'external' as const } };
    for (const [url, want] of [
      ['https://neu.example.org', 'host'], ['https://alt.example.org.neu.example', 'host'], ['https://alt.example.org/pfad', 'path'], ['https://alt.example.org:443/pfad/', 'path'],
      [' https://ALT.example.org ', null], ['https://alt.example.org:443/', null], ['', null], ['https://', null], ['alt', null],
    ] as const) expect([url, pluginServiceMove(plugin, outside, url)]).toEqual([url, want]);
    const deep = { ...plugin, service_url: 'https://alt.example.org/a' };
    expect(['/a/', '/A', '/b', ''].map((x) => pluginServiceMove(deep, outside, `https://alt.example.org${x}`))).toEqual([null, 'path', 'path', 'path']);
    // erste Freigabe; Wechsel zwischen äußerem Dienst und Container; Fassung ohne Dienst
    const inside = { ...plugin, manifest, service_url: 'http://plugin-beispiel:8080' };
    expect(pluginServiceMove({ ...plugin, service_url: null }, outside, 'https://neu.example.org')).toBeNull();
    expect(pluginServiceMove(plugin, manifest, '')).toBe('host');
    expect(pluginServiceMove(inside, manifest, '')).toBeNull();
    expect(pluginServiceMove(inside, outside, 'https://neu.example.org')).toBe('host');
    expect(pluginServiceMove(plugin, { ...manifest, service: undefined }, '')).toBeNull();
  });

  it('nennt beim Umzug auf demselben Host die Knöpfe beim Namen', () => {
    for (const locale of ['de', 'en'] as const) {
      const [token, secret] = [translate(locale, 'admin.plugins.tokenRevoke'), translate(locale, 'admin.plugins.webhookNew')];
      const text = translate(locale, 'admin.plugins.serviceMovedToken', { token, secret });
      expect(text).toContain(token);
      expect(text).toContain(secret);
      expect(text).not.toContain('{');
    }
  });

  it('sagt, was die Auswahl der Gruppen bewirkt', () => {
    const bound = [{ ...info('commitments:read'), groups: true }];
    const about = (owners: string[], group_ids: string[], groups_bound: boolean | null, picked: string[] = []) => pluginGroupHints(
      { ...manifest, service: undefined, collections: Object.fromEntries(owners.map((owner) => [owner, { owner, read: ['viewers'], write: ['author'] }])) } as PluginManifest,
      { ...pluginChoice(plugin, manifest), scopes: picked, group_ids, groups_bound }, bound);
    expect(about([], [], true)).toEqual({ hints: [], club: [], fixed: false, bound: true, open: false });
    expect(about([], [], false, ['commitments:read'])).toEqual({ hints: ['scopes'], club: [], fixed: true, bound: true, open: false });
    expect(about(['member'], [], false).hints).toEqual(['recordsAll']);
    expect(about(['member'], [], true).hints).toEqual(['records', 'recordsNone']);
    expect(about(['rudel'], ['g'], true).hints).toEqual(['records']);
    expect(about(['event'], [], false, ['commitments:read']).hints).toEqual(['scopes', 'records', 'recordsNone']);
    expect(about(['club'], [], false)).toMatchObject({ hints: ['recordsAll', 'clubWarn'], club: ['club'] });
    expect(about(['club', 'member'], ['g'], true).hints).toEqual(['records', 'clubOff']);
    expect(about(['club'], [], true).hints).toEqual(['clubOff']);
    // erste Freigabe: nichts vorgewählt, und ohne Wahl geht es nicht weiter
    expect(pluginChoice({ ...plugin, version: null, manifest: null }, manifest).groups_bound).toBeNull();
    expect(about(['rudel'], [], null)).toMatchObject({ hints: ['choose'], bound: null, open: true });
    expect(about(['club'], [], null, ['events:read']).hints).toEqual(['choose', 'clubWarn', 'readAll']);
    expect(about(['rudel'], ['g'], null)).toMatchObject({ bound: true, open: false });
    expect(about(['rudel'], [], null, ['commitments:read'])).toMatchObject({ bound: true, open: false });
    expect(about([], [], null)).toMatchObject({ hints: [], open: false });
    // nur Karten: Der Dienst schreibt sie immer, also gehört die Wahl auch hier dazu
    const cards = (groups_bound: boolean | null) => pluginGroupHints({ ...manifest, collections: {}, service: { mode: 'external' } }, { ...pluginChoice(plugin, manifest), scopes: [], group_ids: [], groups_bound }, bound);
    expect(cards(null)).toMatchObject({ hints: ['choose'], open: true });
    expect([cards(true).hints, cards(false).hints]).toEqual([['cards'], ['cardsAll']]);
    // eine Auswahl begrenzt das Lesen nicht, das soll niemand annehmen
    expect(about(['rudel'], ['g'], true, ['events:read']).hints).toEqual(['records', 'readAll']);
    for (const locale of ['de', 'en'] as const) {
      const lines = PLUGIN_GROUP_HINTS.map((h) => translate(locale, `admin.plugins.groupsHelp.${h}`, { groups: 'Teams', events: 'Treffen', names: 'aushang' }));
      expect(lines.join()).not.toMatch(/admin\.plugins|\{/);
    }
  });

  it('sagt, was die Freigabe nicht leistet', () => {
    const everyone = { everyone: true, club_admins: false, club_roles: [], rudel_ids: [], member_ids: [] };
    const some = { ...everyone, everyone: false, club_admins: true };
    const bare = { ...manifest, service: undefined };
    const synced = { ...bare, collections: { ort: { owner: 'club', read: ['viewers'], write: ['author'], sync: true } } };
    // ohne Dienst und ohne `sync: true` liegt nichts auf den Geräten; für alle gibt es niemanden ohne Freigabe
    expect([manifest, synced, bare].map((m) => pluginAccessHints(m, some, 3))).toEqual([['sync'], ['sync'], []]);
    expect(pluginAccessHints(synced, everyone, 3)).toEqual([]);
    const anonymous = { ...bare, collections: {}, identity: 'none' as const };
    expect([null, 0, 9, 10].map((n) => pluginAccessHints(anonymous, some, n))).toEqual([[], ['few'], ['few'], []]);
    expect(pluginAccessHints(anonymous, everyone, 9)).toEqual(['few']);
    for (const locale of ['de', 'en'] as const)
      expect(PLUGIN_ACCESS_HINTS.map((h) => translate(locale, `admin.plugins.accessHelp.${h}`, { count: 9 })).join()).not.toMatch(/admin\.plugins|\{/);
  });

  it('schaltet abhängige Rechte mit, Pflichtrechte nie', () => {
    expect(toggleScope(['events:read'], 'commitments:read', manifest, scopes)).toEqual(['events:read', 'commitments:read', 'notify:send']);
    expect(toggleScope(['events:read', 'commitments:read', 'notify:send'], 'notify:send', manifest, scopes)).toEqual(['events:read']);
    expect(toggleScope(['events:read'], 'events:read', manifest, scopes)).toEqual(['events:read']);
  });

  it('schickt nur geänderte Einstellungen', () => {
    const s = (type: PluginSetting['type'], value: PluginSetting['value'], set = value !== null): PluginSetting => ({ key: 'k', type, label: { de: 'K' }, set, value });
    expect(pluginSettingInput(s('secret', null, true), '')).toBeUndefined();
    expect(pluginSettingInput(s('secret', null, true), 'neu')).toBe('neu');
    expect(pluginSettingInput(s('text', 'a'), 'a')).toBeUndefined();
    expect(pluginSettingInput(s('text', 'a'), ' ')).toBeNull();
    expect(pluginSettingInput(s('text', null), '')).toBeUndefined();
    expect(pluginSettingInput(s('number', 5), '5')).toBeUndefined();
    expect(pluginSettingInput(s('number', 5), '2,5')).toBe(2.5);
    expect(pluginSettingInput(s('number', 5), 'viel')).toBe('viel');
    expect(pluginSettingInput(s('boolean', null), false)).toBe(false);
    expect(pluginSettingInput(s('boolean', true), undefined)).toBeUndefined();
  });

  it('warnt an allen drei Stellen, wie lange ein ausgegebener Zugang noch gilt', () => {
    // „Öffentlich“ geht nur mit der Freigabe für alle, und Abschalten entzieht sie allen: Den Entzug nennt nur der erste
    for (const [key, de, en] of [['anonymous', ' oder wenn du die Freigabe entziehst', ' or when you withdraw access'], ['publicLate', '', ''], ['disableLate', '', '']]) {
      expect(translate('de', `admin.plugins.${key}`)).toMatch(new RegExp(`bis zu zwei Stunden, auch nach einer App-Sperre${de}, und lässt sich so lange weitergeben`));
      expect(translate('en', `admin.plugins.${key}`)).toMatch(new RegExp(`up to two hours, even after an app block${en}, and can be passed on`));
    }
  });

  it('öffentliche Formulare: Link und ob jemand prüft', () => {
    expect(publicFormUrl('https://verein.example.org/', 'probe', 'anfrage')).toBe('https://verein.example.org/form/probe/anfrage');
    expect(formHasReviewer(plugin, ['kasse'])).toBe(true);
    expect(formHasReviewer(plugin, ['fehlt'])).toBe(false);
    expect(formHasReviewer(plugin, ['fehlt', 'club_admin'])).toBe(true);
  });
  it('nimmt Englisch nur, wenn es da ist', () => {
    expect(manifestText(manifest.name, 'en')).toBe('Example');
    expect(manifestText(manifest.description, 'en')).toBe('Text');
  });
});

describe('pluginUpdate', () => {
  const found = { version: '1.1.0', usable: true };
  const updates = { check: true, checked_at: null, error: null, found };
  it('zeigt eine gefundene Fassung nur, solange sie weder läuft noch wartet', () => {
    expect(pluginUpdate({ ...plugin, updates } as AdminPlugin)).toEqual(found);
    expect(pluginUpdate({ ...plugin, version: '1.1.0', updates } as AdminPlugin)).toBeNull();
    expect(pluginUpdate({ ...plugin, pending: { version: '1.1.0' }, updates } as AdminPlugin)).toBeNull();
    expect(pluginUpdate({ ...plugin, updates: undefined } as AdminPlugin)).toBeNull();
  });
});
