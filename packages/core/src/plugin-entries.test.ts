import { describe, expect, it } from 'vitest';

import { PLUGINS_ANSWER, PLUGIN_ICONS, hasPluginEntries, pluginEntries, Q_PLUGIN_ENTRIES, readPluginEntries, storePluginEntries } from './plugin-entries';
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
    ]);
  });

  it('Karten: nur feste, der Link nur auf eine Seite, die die Person sieht', () => {
    const { cards } = pluginEntries([plugin({ group_ids: ['g1'], identity: 'none' })]);
    expect(cards.map((c) => [c.slot, c.block, c.link?.page ?? null, c.link?.url ?? null])).toEqual([
      ['home.card', 'karte', 'start', null],
      ['home.card', 'gesperrt', null, null],
      ['event.section', 'extern', null, 'https://example.org/'],
    ]);
    expect(cards[0]).toMatchObject({ groupIds: ['g1'], anonymous: true });
  });

  it('Unverständliches fällt weg', () => {
    for (const bad of [null, {}, 'x', [null, 1, { slug: '../x' }, { ...plugin(), name: 'Text' }, { slug: 'leer', name: { de: 'Leer' } }]]) expect(pluginEntries(bad)).toEqual({ entries: [], cards: [] });
    const evil = pluginEntries([plugin({ pages: [{ id: 'start', kind: 'link', url: 'javascript:alert(1)', title: { de: 'X' } }] })]);
    expect(evil.entries).toEqual([]);
  });

  it('gemerkt für offline; ein Entzug wirkt mit der nächsten Antwort', async () => {
    const { db, all } = testDb();
    const read = () => readPluginEntries(all<{ id: string; body: string }>(Q_PLUGIN_ENTRIES, []));
    expect(read()).toEqual({ entries: [], cards: [] });
    await storePluginEntries(db, [plugin()]);
    expect(read()).toEqual(pluginEntries([plugin()]));
    await storePluginEntries(db, { code: 'fehler' });
    expect(read().entries).toHaveLength(3);
    await storePluginsOff(db, { slugs: ['auslagen'] });
    expect(read()).toEqual({ entries: [], cards: [] });
    await storePluginsOff(db, { slugs: [] });
    expect(read().entries).toHaveLength(3);
    await storePluginEntries(db, []);
    expect(read()).toEqual({ entries: [], cards: [] });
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
    expect(hasPluginEntries(m([{ slot: 'home.card', block: 'tabelle' }, { slot: 'nav.more', page: 'liste' }]))).toBe(false);
    expect(new Set(PLUGIN_ICONS).size).toBe(PLUGIN_ICONS.length);
  });
});
