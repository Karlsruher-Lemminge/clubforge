import { describe, expect, it } from 'vitest';

import { extBlocks, extCardsNow, extHttpsUrl, extMenus, extRecordId, parseExtBlock, parseExtMenu, Q_MANAGES_PLUGINS, storePluginsOff, type ExtRecordRow } from './extensions';
import { Q_EXT_HOME_CARDS, Q_EXT_MENU, Q_EXT_SECTIONS } from './queries';
import { testDb } from './test-db';

const row = (type: string, data: unknown, id = type + JSON.stringify(data)): ExtRecordRow => ({
  id,
  namespace: 'halle',
  type,
  key: id,
  owner_type: 'club',
  owner_id: null,
  data: typeof data === 'string' ? data : JSON.stringify(data),
});

describe('Anzeige-Bausteine', () => {
  it('liest eine vollständige Karte', () => {
    const b = parseExtBlock({
      v: 1,
      title: 'Hallenbelegung',
      text: '**Halle 1** frei',
      metrics: [{ label: 'Frei', value: '3' }],
      items: [{ label: 'Mo 18 Uhr', value: 'Schwimmen' }, { label: 'Di' }],
      link: { label: 'Plan', url: 'https://halle.example.org/plan' },
      button: { label: 'Ich komme', action: 'join' },
      order: 10,
    });
    expect(b).toEqual({
      v: 1,
      title: 'Hallenbelegung',
      text: '**Halle 1** frei',
      metrics: [{ label: 'Frei', value: '3' }],
      items: [{ label: 'Mo 18 Uhr', value: 'Schwimmen' }, { label: 'Di' }],
      link: { label: 'Plan', url: 'https://halle.example.org/plan' },
      button: { label: 'Ich komme', action: 'join' },
      order: 10,
    });
  });

  it('„Heute“ bekommt nur Karten mit einer Aktion oder an die Person selbst', () => {
    const card = (title: string, extra: object = {}, owner_type = 'club') => ({ ...row('ui.card', { v: 1, title, ...extra }), owner_type });
    const cards = [card('Belegung'), card('Fragen', { button: { label: 'Ich komme', action: 'join' } }), card('Merkzettel', {}, 'member'), card('Gruppe', {}, 'rudel')];
    expect(extCardsNow(cards).map((b) => b.title)).toEqual(['Fragen', 'Merkzettel']);
  });

  it('blendet fremde Versionen und Kaputtes aus', () => {
    expect(parseExtBlock({ v: 2, title: 'Neu' })).toBeNull();
    expect(parseExtBlock({ title: 'ohne Version' })).toBeNull();
    expect(parseExtBlock({ v: 1, title: '' })).toBeNull();
    expect(parseExtBlock({ v: 1, title: 'x'.repeat(81) })).toBeNull();
    expect(parseExtBlock('kein json')).toBeNull();
    expect(parseExtBlock('[1, 2]')).toBeNull();
    expect(parseExtBlock(null)).toBeNull();
  });

  it('lässt ungültige Teile weg', () => {
    const b = parseExtBlock({
      v: 1,
      title: 'Teile',
      metrics: [{ label: 'a', value: '1' }, { label: 'b' }, 'c', { label: 'd', value: '4' }, { label: 'e', value: '5' }, { label: 'f', value: '6' }],
      items: Array.from({ length: 12 }, (_, i) => ({ label: `P${i}` })),
      link: { label: 'Unsicher', url: 'http://example.org' },
      button: { label: 'Los', action: 'Böse Aktion' },
      order: 5000,
    });
    expect(b?.metrics.map((m) => m.label)).toEqual(['a', 'd']); // höchstens 4 Einträge, ungültige fallen weg
    expect(b?.items).toHaveLength(10);
    expect(b?.link).toBeUndefined();
    expect(b?.button).toBeUndefined();
    expect(b?.order).toBe(100);
  });

  it('erlaubt nur https-Links ohne Zugangsdaten', () => {
    expect(extHttpsUrl('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
    expect(extHttpsUrl('https://example.org:8443/x')).toBe('https://example.org:8443/x');
    for (const bad of ['http://example.org', 'javascript:alert(1)', 'https://user:pw@example.org', 'https://', 'https:///x', 'https://' + 'a'.repeat(500), 42])
      expect(extHttpsUrl(bad), String(bad)).toBeNull();
  });

  it('liest Menüeinträge', () => {
    expect(parseExtMenu({ v: 1, title: 'Hallenplan', url: 'https://halle.example.org' })).toEqual({ v: 1, title: 'Hallenplan', url: 'https://halle.example.org', order: 100 });
    expect(parseExtMenu({ v: 1, title: 'Hallenplan', url: 'mailto:x@example.org' })).toBeNull();
    expect(parseExtMenu({ v: 1, title: 'x'.repeat(41), url: 'https://example.org' })).toBeNull();
  });

  it('sortiert nach Reihenfolge und Titel, filtert nach Typ', () => {
    const rows = [
      row('ui.card', { v: 1, title: 'B', order: 1 }),
      row('ui.card', { v: 1, title: 'A', order: 1 }),
      row('ui.card', { v: 1, title: 'Zuerst', order: 0 }),
      row('ui.card', { v: 9, title: 'Zukunft' }),
      row('ui.section', { v: 1, title: 'Abschnitt' }),
      row('ui.menu', { v: 1, title: 'Plan', url: 'https://example.org' }),
      row('ui.unbekannt', { v: 1, title: 'Neu' }),
      row('halle.stand', { frei: 3 }),
    ];
    expect(extBlocks(rows, 'ui.card').map((b) => b.title)).toEqual(['Zuerst', 'A', 'B']);
    expect(extBlocks(rows, 'ui.section').map((b) => b.title)).toEqual(['Abschnitt']);
    expect(extMenus(rows).map((m) => m.title)).toEqual(['Plan']);
  });

  it('nennt als Herkunft den Namen des Dienstkontos, ohne ihn den Namespace', () => {
    const named = { ...row('ui.card', { v: 1, title: 'Belegung' }), source_name: 'Hallenbelegung (fiktiv)' };
    const menu = { ...row('ui.menu', { v: 1, title: 'Plan', url: 'https://example.org' }), source_name: 'Hallenplan' };
    expect(extBlocks([named, row('ui.card', { v: 1, title: 'Alt' })], 'ui.card').map((b) => b.source)).toEqual(['halle', 'Hallenbelegung (fiktiv)']);
    expect(extMenus([menu])[0].source).toBe('Hallenplan');
    expect(extMenus([{ ...menu, source_name: null }])[0].source).toBe('halle');
  });

  it('sagt nur bei Plugins mit Identität, dass ein Knopf die Person nennt', () => {
    const { all, insert } = testDb();
    const data = JSON.stringify({ v: 1, title: 'Karte', button: { label: 'Los', action: 'los' } });
    for (const [id, names_sender] of [['plugin', 1], ['dienst', 0], ['alt', null]] as const)
      insert('extension_record', { id, namespace: id, type: 'ui.card', key: id, owner_type: 'club', data, names_sender });
    const cards = extBlocks(all<ExtRecordRow>(Q_EXT_HOME_CARDS, ['ich']), 'ui.card');
    expect(Object.fromEntries(cards.map((b) => [b.id, b.namesSender]))).toEqual({ plugin: true, dienst: false, alt: false });
  });

  it('blendet Bausteine abgeschalteter Plugins aus und merkt sich die Liste', async () => {
    const { db, all, insert } = testDb();
    insert('occurrence', { id: 'o', event_id: 'e' });
    for (const ns of ['aus', 'an', 'dienst'])
      for (const type of ['ui.card', 'ui.section', 'ui.menu'])
        insert('extension_record', { id: ns + type, namespace: ns, type, key: ns, owner_type: type === 'ui.section' ? 'occurrence' : 'club', owner_id: type === 'ui.section' ? 'o' : null, data: '{}' });
    const shown = () => [[Q_EXT_HOME_CARDS, 'ich'], [Q_EXT_SECTIONS, 'o'], [Q_EXT_MENU, 'ich']].map(([q, p]) => all<ExtRecordRow>(q, [p]).map((r) => r.namespace).sort());
    const every = ['an', 'aus', 'dienst'];
    expect(shown()).toEqual([every, every, every]); // älterer Server: keine Antwort
    await storePluginsOff(db, { slugs: ['aus'] });
    expect(shown()).toEqual([['an', 'dienst'], ['an', 'dienst'], ['an', 'dienst']]);
    for (const broken of [null, {}, { slugs: 'aus' }, { slugs: [1] }]) await storePluginsOff(db, broken);
    expect(shown()[0]).toEqual(['an', 'dienst']);
    await storePluginsOff(db, { slugs: [] });
    expect(all(Q_MANAGES_PLUGINS, [])).toHaveLength(0);
    await storePluginsOff(db, { slugs: [], manages: true });
    expect(all(Q_MANAGES_PLUGINS, [])).toHaveLength(1);
    await storePluginsOff(db, null); // unverständlich: der letzte Stand bleibt
    expect(all(Q_MANAGES_PLUGINS, [])).toHaveLength(1);
    await storePluginsOff(db, { slugs: [], manages: false });
    expect(all(Q_MANAGES_PLUGINS, [])).toHaveLength(0);
    expect(shown()).toEqual([every, every, every]);
  });

  it('rechnet die Zeilen-ID wie der Server', () => {
    // python: stable("extension_record", "halle", "ui.card", "verein")
    expect(extRecordId('halle', 'ui.card', 'verein')).toBe('2202cf7d-876d-54bd-b67f-facefff041d2');
  });
});
