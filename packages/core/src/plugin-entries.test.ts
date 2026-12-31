import { describe, expect, it } from 'vitest';

import { blockOwner, PLUGINS_ANSWER, PLUGIN_ICONS, hasPluginEntries, pluginEntries, Q_PLUGIN_ENTRIES, readPluginEntries, storePluginEntries } from './plugin-entries';
import { storePluginsOff } from './extensions';
import type { PluginManifest } from './plugins-admin';
import { testDb } from './test-db';

const plugin = (more: Record<string, unknown> = {}) => ({
  slug: 'auslagen',
  name: { de: 'Auslagen', en: 'Expenses' },
  identity: 'required',
  pages: [
    { id: 'start', kind: 'app', path: 'index.html', title: { de: 'Auslagen' } },
    { id: 'pruefen', kind: 'app', path: 'p.html', title: { de: 'Prüfen' } },
    { id: 'hilfe', kind: 'link', url: 'https://example.org/hilfe', title: { de: 'Hilfe' } },
    { id: 'liste', kind: 'blocks', blocks: ['tabelle'], title: { de: 'Liste' } },
  ],
  blocks: [
    { id: 'karte', type: 'ui.card', title: { de: 'Beleg da?' }, text: { de: '**Nicht** fett' }, link: { label: { de: 'Einreichen' }, page: 'start' } },
    { id: 'extern', type: 'ui.section', title: { de: 'Mehr' }, link: { label: { de: 'Lesen' }, url: 'https://example.org/' } },
    { id: 'tabelle', type: 'ui.table', title: { de: 'Tabelle' } },
    { id: 'gesperrt', type: 'ui.card', title: { de: 'Ohne Link' }, link: { label: { de: 'Weg' }, page: 'geheim' } },
  ],
  slots: [
    { slot: 'nav.more', page: 'start', icon: 'receipt' },
    { slot: 'nav.sidebar', page: 'start' },
    { slot: 'admin.page', page: 'pruefen', icon: 'unbekannt' },
    { slot: 'nav.more', page: 'hilfe' },
    { slot: 'nav.more', page: 'liste' },
    { slot: 'home.card', block: 'karte' },
    { slot: 'home.card', block: 'tabelle' },
    { slot: 'home.card', block: 'gesperrt' },
    { slot: 'event.section', block: 'extern' },
    { slot: 'group.section', block: 'extern' },
  ],
  group_ids: null,
  ...more,
});

describe('Einträge eines Plugins', () => {
  it('Menü: jede Seite einmal, nur was die App öffnen kann', () => {
    expect(pluginEntries([plugin()]).entries.map((e) => [e.page, e.icon, e.url])).toEqual([
      ['start', 'receipt', null],
      ['pruefen', null, null],
      ['hilfe', null, 'https://example.org/hilfe'],
      ['liste', null, null],
    ]);
  });

  it('Untertitel und Rollen kommen mit, Unverständliches fällt weg', () => {
    const slots = [{ slot: 'nav.more', page: 'start', hint: { de: 'Belege einreichen' }, for_roles: [{ de: 'Kasse' }, 'x'] }, { slot: 'nav.more', page: 'hilfe', hint: 'roh' }];
    expect(pluginEntries([plugin({ slots })]).entries.map((e) => [e.hint, e.forRoles])).toEqual([[{ de: 'Belege einreichen' }, [{ de: 'Kasse' }]], [null, []]]);
  });

  it('Karten: nur feste, der Link nur auf eine Seite, die die Person sieht', () => {
    const { cards } = pluginEntries([plugin({ group_ids: ['g1'], identity: 'none' })]);
    expect(cards.map((c) => [c.slot, c.block, c.link?.page ?? null, c.link?.url ?? null])).toEqual([
      ['home.card', 'karte', 'start', null],
      ['home.card', 'gesperrt', null, null],
      ['event.section', 'extern', null, 'https://example.org/'],
      ['group.section', 'extern', null, 'https://example.org/'],
    ]);
    expect(cards[0]).toMatchObject({ groupIds: ['g1'], anonymous: true });
  });

  it('Formulare und Tabellen: mit ihrer Sammlung, an ihrer Stelle und auf ihrer Seite', () => {
    const collections = {
      runden: { owner: 'occurrence', sync: true, write: true, schema: { type: 'object', required: ['anzahl'], properties: { anzahl: { type: 'integer' } } } },
      fremd: { owner: 'club', schema: { type: 'object', properties: {} } },
    };
    const label = { de: 'Runden' };
    const blocks = [
      { id: 'form', type: 'ui.form', title: label, collection: 'runden', fields: [{ field: 'anzahl', label, kind: 'number' }] },
      { id: 'liste', type: 'ui.table', title: label, collection: 'runden', columns: [{ field: 'anzahl', label }] },
      { id: 'zu', type: 'ui.table', title: label, collection: 'geheim', columns: [{ field: 'x', label }] },
      { id: 'info', type: 'ui.card', title: label },
    ];
    const answer = plugin({
      collections, blocks,
      pages: [{ id: 'alle', kind: 'blocks', title: label, blocks: ['info', 'liste', 'zu'] }],
      slots: [{ slot: 'event.form', block: 'form' }, { slot: 'event.section', block: 'zu' }, { slot: 'irgendwo', block: 'form' }],
    });
    const { plugins } = pluginEntries([answer]);
    expect(plugins).toHaveLength(1);
    // „zu“ nennt eine Sammlung, die der Server der Person nicht nennt
    expect(plugins[0].blocks.map((b) => b.id)).toEqual(['form', 'liste']);
    expect(plugins[0].slots).toEqual([{ slot: 'event.form', block: 'form' }]);
    expect(plugins[0].pages.map((x) => [x.id, x.blocks, x.cards.map((c) => c.block)])).toEqual([['alle', ['info', 'liste', 'zu'], ['info']]]);
    expect(Object.keys(plugins[0].collections)).toEqual(['runden']);
    expect(pluginEntries([{ ...answer, identity: 'none' }]).plugins).toEqual([]);
  });

  it('Besitzer: Verein und ich immer, Gruppe und Termin nur, wo es sie gibt', () => {
    const c = (owner: 'club' | 'member' | 'rudel' | 'event' | 'occurrence') => ({ owner, schema: { type: 'object' as const } });
    expect(blockOwner(c('club'), { me: 'ich' })).toEqual({ type: 'club', id: null });
    expect(blockOwner(c('member'), { me: 'ich', target: 'x' })).toEqual({ type: 'member', id: 'ich' });
    expect(blockOwner(c('event'), { me: 'ich', occurrence: 'o', event: 'e' })).toEqual({ type: 'event', id: 'e' });
    expect(blockOwner(c('rudel'), { me: 'ich', occurrence: 'o' })).toBeNull();
    expect(blockOwner(c('occurrence'), { me: 'ich', target: 't' })).toEqual({ type: 'occurrence', id: 't' });
  });

  it('Unverständliches fällt weg', () => {
    for (const bad of [null, {}, 'x', [null, 1, { slug: '../x' }, { ...plugin(), name: 'Text' }, { slug: 'leer', name: { de: 'Leer' } }]]) expect(pluginEntries(bad)).toEqual({ apps: [], entries: [], cards: [], plugins: [] });
    const evil = pluginEntries([plugin({ pages: [{ id: 'start', kind: 'link', url: 'javascript:alert(1)', title: { de: 'X' } }] })]);
    expect(evil.entries).toEqual([]);
  });

  it('gemerkt für offline; ein Entzug wirkt mit der nächsten Antwort', async () => {
    const { db, all } = testDb();
    const read = () => readPluginEntries(all<{ id: string; body: string }>(Q_PLUGIN_ENTRIES, []));
    expect(read()).toEqual({ apps: null, entries: [], cards: [], plugins: [] });
    await storePluginEntries(db, [plugin()]);
    expect(read()).toEqual(pluginEntries([plugin()]));
    await storePluginEntries(db, { code: 'fehler' });
    expect(read().entries).toHaveLength(4);
    await storePluginsOff(db, { slugs: ['auslagen'] });
    expect(read()).toEqual({ apps: [], entries: [], cards: [], plugins: [] });
    await storePluginsOff(db, { slugs: [] });
    expect(read().entries).toHaveLength(4);
    await storePluginEntries(db, []);
    expect(read()).toEqual({ apps: [], entries: [], cards: [], plugins: [] });
    expect(all(`SELECT id FROM server_answer WHERE id = '${PLUGINS_ANSWER}'`, [])).toHaveLength(1);
  });

  it('Einsendungen: ein Eintrag im Menü, solange welche warten', () => {
    const sent = (submissions: unknown) => pluginEntries([plugin({ slots: [], submissions })]).entries;
    expect(sent(2)).toEqual([{ slug: 'auslagen', name: { de: 'Auslagen', en: 'Expenses' }, page: '', title: { de: 'Einsendungen prüfen', en: expect.any(String) }, icon: 'mail', url: null, submissions: true }]);
    for (const none of [0, null, undefined, '3']) expect(sent(none)).toEqual([]);
  });
  it('Verwaltung: auszublenden gibt es nur, was die App zeigt', () => {
    const m = (slots: unknown[]) => ({ ...plugin(), id: 'auslagen', slots }) as unknown as PluginManifest;
    expect(hasPluginEntries(m([{ slot: 'nav.more', page: 'start' }]))).toBe(true);
    expect(hasPluginEntries(m([{ slot: 'home.card', block: 'karte' }]))).toBe(true);
    expect(hasPluginEntries(m([{ slot: 'nav.more', page: 'liste' }]))).toBe(true);
    expect(hasPluginEntries(m([{ slot: 'home.card', block: 'tabelle' }, { slot: 'nav.more', page: 'fehlt' }]))).toBe(false);
    expect(new Set(PLUGIN_ICONS).size).toBe(PLUGIN_ICONS.length);
  });
});
