import { describe, expect, it } from 'vitest';

import { translate } from './i18n';
import { type AdminPlugin, PLUGIN_GROUP_HINTS, type PluginManifest, type PluginScopeInfo, pluginChoice, pluginFacts, pluginGroupHints, type PluginSetting, pluginSettingInput, manifestText, pluginWidened, toggleScope } from './plugins-admin';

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
const plugin = {
  scopes: ['events:read', 'notify:send'], connect_hosts: ['api.example.org'], service_url: 'https://alt.example.org', group_ids: ['g'],
  roles: { kasse: { club_roles: ['r'], member_ids: [] }, weg: { club_roles: ['x'], member_ids: [] } },
} as unknown as AdminPlugin;

describe('Plugins verwalten', () => {
  it('jede Stelle einer Ausweitung ist ein Satz, deutsch und englisch', () => {
    // alle Formen aus server/clubforge/plugins/changes.py
    const codes = [
      'identity', 'package', 'service', 'scopes/events:read', 'webhooks/EventUpdated', 'egress_hosts/ziel.example.org', 'connect_hosts/api.example.org',
      'pages/karte', 'stats/club_admin', 'settings/region', 'collections/beleg', 'collections/beleg/owner', 'collections/beleg/sync',
      'collections/beleg/read/role:kasse', 'collections/beleg/write/plugin',
    ];
    for (const locale of ['de', 'en'] as const) {
      const lines = codes.map((c) => pluginWidened(c, manifest, scopes, locale));
      expect(lines.filter((l, i) => l === codes[i] || l.includes('admin.plugins') || l.includes('{'))).toEqual([]);
      expect(new Set(lines).size).toBe(codes.length);
    }
    expect(pluginWidened('collections/beleg/read/role:kasse', manifest, scopes, 'de')).toContain('Kasse');
    expect(pluginWidened('pages/karte', manifest, scopes, 'de')).toContain('karte.example.org');
    expect(pluginWidened('scopes/events:read', manifest, scopes, 'de')).toContain('Text events:read');
    expect(pluginWidened('neu/etwas', manifest, scopes, 'de')).toBe('neu/etwas');
  });

  it('nennt Daten, Dienst und fremde Seiten', () => {
    for (const locale of ['de', 'en'] as const) {
      const facts = pluginFacts(manifest, locale);
      expect(facts).toHaveLength(8);
      expect(facts.join()).not.toMatch(/admin\.plugins|\{/);
    }
    expect(pluginFacts({ ...manifest, identity: 'none' }, 'de')[0]).not.toBe(pluginFacts(manifest, 'de')[0]);
  });

  it('belegt nur vor, was schon erteilt war und noch passt', () => {
    expect(pluginChoice(plugin, manifest)).toEqual({
      scopes: ['events:read', 'notify:send'], connect_hosts: ['api.example.org'], roles: { kasse: { club_roles: ['r'], member_ids: [] } }, group_ids: ['g'], service_url: '',
    });
    expect(pluginChoice(plugin, { ...manifest, service: { mode: 'external' } }).service_url).toBe('https://alt.example.org');
    expect(pluginChoice(plugin, { ...manifest, service: { mode: 'external', url: 'https://neu.example.org' } }).service_url).toBe('https://neu.example.org');
  });

  it('sagt, was die Auswahl der Gruppen bewirkt', () => {
    const bound = [{ ...info('commitments:read'), groups: true }];
    const about = (owners: string[], group_ids: string[], picked: string[] = []) => pluginGroupHints(
      { ...manifest, collections: Object.fromEntries(owners.map((owner) => [owner, { owner, read: ['viewers'], write: ['author'] }])) } as PluginManifest,
      { ...pluginChoice(plugin, manifest), scopes: picked, group_ids }, bound);
    expect(about([], [])).toEqual({ hints: [], club: [] });
    expect(about([], [], ['commitments:read']).hints).toEqual(['scopes']);
    expect(about(['member'], []).hints).toEqual(['records', 'recordsAll']);
    expect(about(['rudel'], ['g']).hints).toEqual(['records']);
    expect(about(['event'], [], ['commitments:read']).hints).toEqual(['scopes', 'records', 'recordsNone']);
    expect(about(['club'], [])).toEqual({ hints: ['recordsAll', 'clubWarn'], club: ['club'] });
    expect(about(['club', 'member'], ['g']).hints).toEqual(['records', 'clubOff']);
    for (const locale of ['de', 'en'] as const) {
      const lines = PLUGIN_GROUP_HINTS.map((h) => translate(locale, `admin.plugins.groupsHelp.${h}`, { groups: 'Teams', events: 'Treffen', names: 'aushang' }));
      expect(lines.join()).not.toMatch(/admin\.plugins|\{/);
    }
    // ein Recht mit Freigabe beschränkt auch ohne Auswahl
    expect(about(['club'], [], ['commitments:read']).hints).toEqual(['scopes', 'clubOff']);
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
    for (const key of ['anonymous', 'publicLate', 'disableLate']) {
      expect(translate('de', `admin.plugins.${key}`)).toMatch(/bis zu zwei Stunden, auch nach einer App-Sperre, und lässt sich so lange weitergeben/);
      expect(translate('en', `admin.plugins.${key}`)).toMatch(/up to two hours, even after an app block, and can be passed on/);
    }
  });

  it('nimmt Englisch nur, wenn es da ist', () => {
    expect(manifestText(manifest.name, 'en')).toBe('Example');
    expect(manifestText(manifest.description, 'en')).toBe('Text');
  });
});
