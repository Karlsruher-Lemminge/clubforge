import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { extDelete, extSubmit, savePluginDraft } from './commands';
import { Q_PLUGIN_OWNER, Q_PLUGIN_RECORDS } from './queries';
import {
  formRecord,
  loadPluginDraft,
  pluginRecordsUrl,
  pluginRecordUrl,
  parsePluginBlock,
  pluginCell,
  type PluginCollection,
  pluginColumns,
  type PluginFormBlock,
  pluginRows,
  type PluginTableBlock,
  sortPluginRows,
} from './plugin-blocks';
import { testDb } from './test-db';

const manifest = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../server/tests/plugin_manifests/${name}.json`, import.meta.url), 'utf8')) as {
    blocks: Record<string, unknown>[];
    collections: Record<string, PluginCollection>;
  };
const owners = JSON.parse(readFileSync(new URL('../../../server/tests/plugin_records/owners.json', import.meta.url), 'utf8')) as {
  groups: Record<string, string>;
  archived: string[];
  events: Record<string, { visibility: string; groups: string[] }>;
  cases: {
    type: string;
    owner: string | null;
    approved: string[] | null;
    member_of: string[];
    write_by_role: boolean;
    write_needs_edit: boolean;
    can_edit: boolean;
    create: boolean;
    read: boolean;
  }[];
};
const helper = manifest('helferbogen');
const bogen = helper.collections.bogen;
const form = parsePluginBlock(helper.blocks[0], helper.collections) as PluginFormBlock;
const table = parsePluginBlock(helper.blocks[1], helper.collections) as PluginTableBlock;
const PERSON = '0192f0c1-0000-7000-8000-00000000000a';
const FULL = {
  aufgabe: ' Kuchen backen ',
  bemerkung: 'Ohne Nüsse\n',
  stunden: '2,5',
  personen: '2',
  tag: '2027-07-03',
  schicht: 'spaet',
  stufe: '2',
  auto: 'false',
  begleitung: PERSON,
  nachweis: 'https://example.org/kurs',
};

describe('parsePluginBlock', () => {
  it('liest alle Blöcke der Beispiel-Manifeste, die 1b betreffen', () => {
    const shirt = manifest('trikotgroesse');
    expect(shirt.blocks.map((b) => parsePluginBlock(b, shirt.collections)?.type ?? null)).toEqual(['ui.form', 'ui.table', 'ui.form', null]);
    expect(form.fields.map((f) => f.kind)).toEqual(['text', 'date', 'select', 'boolean', 'number', 'number', 'select', 'member', 'text', 'multiline']);
    expect(table.columns).toHaveLength(6);
  });

  it('nimmt leere Angaben des Servers (null) wie fehlende', () => {
    const raw = { ...helper.blocks[0], text: null, submit: null, fields: [{ field: 'aufgabe', label: { de: 'A', en: null }, kind: 'text', help: null, options: null }] };
    const got = parsePluginBlock(raw, { bogen: { ...bogen, schema: { ...bogen.schema, required: ['aufgabe'] } } }) as PluginFormBlock;
    expect(got.fields).toEqual([{ field: 'aufgabe', label: { de: 'A' }, kind: 'text' }]);
    expect(got).not.toHaveProperty('text');
  });

  it('blendet aus, was diese App nicht vollständig zeigen kann', () => {
    const fields = helper.blocks[0].fields as object[];
    const bad: unknown[] = [
      null,
      { ...helper.blocks[0], type: 'ui.neu' },
      { ...helper.blocks[0], collection: 'weg' },
      { ...helper.blocks[0], title: {} },
      { ...helper.blocks[0], fields: [] },
      // Feldart einer neueren Fassung: ein Formular ohne dieses Feld gäbe etwas anderes ab, als die Person glaubt
      { ...helper.blocks[0], fields: [...fields, { field: 'nachweis', label: { de: 'x' }, kind: 'signature' }] },
      { ...helper.blocks[0], fields: fields.slice(1) }, // Pflichtfeld fehlt
      { ...helper.blocks[0], fields: [...fields, { field: 'constructor', label: { de: 'x' }, kind: 'text' }] },
      { ...helper.blocks[1], columns: [{ field: 'weg', label: { de: 'x' } }] },
    ];
    for (const b of bad) expect(parsePluginBlock(b, helper.collections)).toBeNull();
  });
});

describe('formRecord', () => {
  const run = (v: Record<string, string>, locale: 'de' | 'en' = 'de') => formRecord(form, bogen, v, locale);

  it('übersetzt Eingaben in den Datensatz', () => {
    expect(run(FULL)).toEqual({
      ok: true,
      data: {
        aufgabe: 'Kuchen backen', bemerkung: 'Ohne Nüsse', stunden: 2.5, personen: 2, tag: '2027-07-03',
        schicht: 'spaet', stufe: 2, auto: false, begleitung: PERSON, nachweis: 'https://example.org/kurs',
      },
    });
  });

  it('lässt leere Angaben weg und schickt null, wo das Feld Pflicht, aber leer erlaubt ist', () => {
    const { aufgabe, tag, schicht, auto } = FULL;
    expect(run({ aufgabe, tag, schicht, auto, stunden: '  ' })).toEqual({ ok: true, data: { aufgabe: 'Kuchen backen', bemerkung: null, tag, schicht, auto: false } });
  });

  it('nennt jedes fehlende Pflichtfeld in der Reihenfolge des Formulars', () => {
    const r = run({});
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.entries(r.errors)).toEqual([
      ['aufgabe', { key: 'pluginBlocks.error.fill' }],
      ['tag', { key: 'pluginBlocks.error.choose' }],
      ['schicht', { key: 'pluginBlocks.error.choose' }],
      ['auto', { key: 'pluginBlocks.error.choose' }],
    ]);
    expect(r.general).toBeNull();
  });

  const error = (field: string, value: string, locale: 'de' | 'en' = 'de') => {
    const r = run({ ...FULL, [field]: value }, locale);
    return r.ok ? null : r.errors[field];
  };
  it('sagt, was am Wert nicht passt', () => {
    expect(error('aufgabe', 'ab')).toEqual({ key: 'pluginBlocks.error.short', vars: { count: 3 } });
    expect(error('aufgabe', '😀'.repeat(60))).toBeNull();
    expect(error('aufgabe', 'x'.repeat(61))).toEqual({ key: 'pluginBlocks.error.long', vars: { count: 60, now: 61 } });
    expect(error('stunden', '0,4')).toEqual({ key: 'pluginBlocks.error.between', vars: { min: '0,5', max: '12' } });
    expect(error('stunden', '13', 'en')).toEqual({ key: 'pluginBlocks.error.between', vars: { min: '0.5', max: '12' } });
    expect(error('personen', '0')).toEqual({ key: 'pluginBlocks.error.min', vars: { min: '1' } });
    expect(error('personen', '99999999999999999999')).toEqual({ key: 'pluginBlocks.error.invalid' });
    expect(error('personen', '1,5')).toEqual({ key: 'pluginBlocks.error.integer' });
    expect(error('tag', '2027-02-30')).toEqual({ key: 'pluginBlocks.error.date' });
    expect(error('nachweis', 'http://example.org')).toEqual({ key: 'pluginBlocks.error.uri' });
    expect(error('schicht', 'nachts')).toEqual({ key: 'pluginBlocks.error.option' });
  });

  it('rät bei Zahlen nicht: ein Tausenderpunkt ist kein Komma', () => {
    for (const [v, locale] of [['1.000', 'de'], ['1,000', 'en'], ['1.000,5', 'de'], ['12a', 'de'], ['1e3', 'de'], ['--1', 'de']] as const)
      expect(error('stunden', v, locale), v).toEqual({ key: 'pluginBlocks.error.number' });
    for (const [v, locale] of [['1.5', 'de'], ['1,5', 'en'], ['+2', 'de'], ['2,125', 'de'], ['2.125', 'en'], ['1.25', 'de']] as const) expect(error('stunden', v, locale), v).toBeNull();
    const signed: PluginCollection = { ...bogen, schema: { type: 'object', properties: { n: { type: 'number' } } } };
    const block: PluginFormBlock = { ...form, fields: [{ field: 'n', label: { de: 'n' }, kind: 'number' }] };
    expect(formRecord(block, signed, { n: '−3,5' }, 'de')).toEqual({ ok: true, data: { n: -3.5 } });
    expect(formRecord(block, signed, { n: '0.125' }, 'de')).toEqual({ ok: true, data: { n: 0.125 } });
  });

  it('prüft die Größe nach dem Weg der Sammlung', () => {
    const schema = { type: 'object' as const, properties: { a: { type: 'string' as const }, b: { type: 'string' as const } } };
    const block: PluginFormBlock = { ...form, fields: ['a', 'b'].map((field) => ({ field, label: { de: field }, kind: 'multiline' })) };
    const v = { a: 'x'.repeat(9000), b: 'x'.repeat(9000) };
    expect(formRecord(block, { ...bogen, schema, sync: false }, v, 'de').ok).toBe(true);
    expect(formRecord(block, { ...bogen, schema, sync: true }, v, 'de')).toEqual({ ok: false, errors: {}, general: { key: 'pluginBlocks.error.tooLarge' } });
  });
});

describe('Tabelle', () => {
  const columns = pluginColumns(table, bogen, [form, table]);
  const names = new Map([[PERSON, 'Mila Beispiel']]);
  const cell = (field: string, value: unknown, locale: 'de' | 'en' = 'de') => pluginCell(columns.find((c) => c.field === field)!, value, { locale, names }).text;

  it('zeigt Werte lesbar', () => {
    expect(cell('aufgabe', 'Kuchen')).toBe('Kuchen');
    expect(cell('tag', '2027-07-03')).toMatch(/3\. Juli 2027/);
    expect(cell('schicht', 'spaet')).toBe('Spät');
    expect(cell('schicht', 'spaet', 'en')).toBe('Late');
    expect(cell('stunden', 2.5)).toBe('2,5');
    expect(cell('stunden', 2026)).toBe('2026');
    expect(cell('auto', false)).toBe('Nein');
    expect(cell('begleitung', PERSON)).toBe('Mila Beispiel');
    expect(cell('begleitung', '0192f0c1-0000-7000-8000-00000000000b')).toBe('Unbekannte Person');
    for (const empty of [null, undefined, '']) expect(cell('aufgabe', empty)).toBe('');
  });

  it('kommt mit Werten zurecht, die nicht zum Schema passen', () => {
    expect(cell('tag', 'bald')).toBe('bald');
    expect(cell('auto', 'x')).toBe('x');
    expect(cell('aufgabe', ['a', 1])).toBe('a, 1');
    expect(cell('aufgabe', { a: 1 })).toBe('{"a":1}');
  });

  it('sortiert nach Wert statt nach Text, Leeres steht immer am Ende', () => {
    const rows = [{ stunden: 10 }, {}, { stunden: 9 }, { stunden: 2.5 }].map((data, i) => ({ id: String(i), mine: false, data }));
    const ids = (dir: 'asc' | 'desc') => sortPluginRows(rows, columns, { field: 'stunden', dir }, { locale: 'de', names }).map((r) => r.id);
    expect(ids('asc')).toEqual(['3', '2', '0', '1']);
    expect(ids('desc')).toEqual(['0', '2', '3', '1']);
    expect(sortPluginRows(rows, columns, null, { locale: 'de', names })).toBe(rows);
  });

  it('sortiert eine Auswahl in ihrer Reihenfolge und Namen mit Umlaut richtig', () => {
    const by = (field: string, values: unknown[], n = names) =>
      sortPluginRows(values.map((v, i) => ({ id: String(i), mine: false, data: { [field]: v } })), columns, { field, dir: 'asc' }, { locale: 'de', names: n }).map((r) => r.data[field]);
    expect(by('schicht', ['spaet', 'frueh'])).toEqual(['frueh', 'spaet']);
    expect(by('aufgabe', ['Zelt', 'Äpfel', 'aufbau', 'Aufbau 10', 'Aufbau 9'])).toEqual(['Äpfel', 'aufbau', 'Aufbau 9', 'Aufbau 10', 'Zelt']);
    expect(by('auto', [true, false])).toEqual([false, true]);
  });

  it('liest Zeilen aus dem Sync und lässt Unlesbares weg', () => {
    expect(pluginRows([{ id: '1', data: '{"a":1}' }, { id: '2', data: 'kaputt' }, { id: '3', data: '[]' }, { id: '4', data: { b: 2 }, mine: true }])).toEqual([
      { id: '1', data: { a: 1 }, mine: false },
      { id: '4', data: { b: 2 }, mine: true },
    ]);
  });
});

describe('Absenden und Entwurf', () => {
  const input = { plugin: 'helferbogen', collection: 'bogen', id: PERSON, owner_type: 'club' as const, owner_id: null, data: { aufgabe: 'Kuchen' } };

  it('legt Zeile, Command und Merker in einer Transaktion an', async () => {
    const { db, all } = testDb();
    const cmd = await extSubmit(db, input);
    expect(all('SELECT id, name, payload FROM command_queue')).toEqual([{ id: cmd, name: 'ext.submit', payload: JSON.stringify(input) }]);
    expect(all('SELECT id, target_id FROM pending_command')).toEqual([{ id: cmd, target_id: PERSON }]);
    expect(all('SELECT id, namespace, type, key, owner_type, owner_id, data FROM extension_record')).toEqual([
      { id: PERSON, namespace: 'helferbogen', type: 'bogen', key: PERSON, owner_type: 'club', owner_id: null, data: '{"aufgabe":"Kuchen"}' },
    ]);
  });

  it('Entwurf kommt zurück, unbekannte Felder und Auswahlen nicht', async () => {
    const { db } = testDb();
    await savePluginDraft(db, 'd', { aufgabe: 'Kuchen', schicht: 'nachts', alt: 'x' });
    expect(await loadPluginDraft(db, 'd', form)).toEqual({ values: { aufgabe: 'Kuchen' }, rejected: null });
    await savePluginDraft(db, 'd', {});
    expect(await loadPluginDraft(db, 'd', form)).toBeNull();
  });

  it('nach dem Absenden bleibt der Entwurf nur, wenn der Server ablehnt', async () => {
    const { db, all, insert } = testDb();
    const send = (id = PERSON) => extSubmit(db, { ...input, id }, { id: 'd', values: { aufgabe: 'Kuchen' } });
    const cmd = await send();
    expect(await loadPluginDraft(db, 'd', form)).toBeNull(); // unterwegs
    expect(all('SELECT id FROM draft')).toHaveLength(1);
    await db.execute('DELETE FROM pending_command WHERE id = ?', [cmd]);
    insert('command_result', { id: cmd, ok: 0, code: 'invalid_record', detail: 'Nein' });
    expect(await loadPluginDraft(db, 'd', form)).toEqual({ values: { aufgabe: 'Kuchen' }, rejected: { code: 'invalid_record', detail: 'Nein' } });

    const second = await send('0192f0c1-0000-7000-8000-00000000000b');
    await db.execute('DELETE FROM pending_command WHERE id = ?', [second]);
    insert('command_result', { id: second, ok: 1 });
    expect(await loadPluginDraft(db, 'd', form)).toBeNull();
    expect(all('SELECT id FROM draft')).toHaveLength(0);
  });

  it('der nächste Eintrag und eine unbeantwortete Einsendung verdrängen einander nicht', async () => {
    const { db, all, insert } = testDb();
    const send = (id: string, aufgabe: string) => extSubmit(db, { ...input, id }, { id: 'd', values: { aufgabe } });
    const answer = async (cmd: string, ok: number) => {
      await db.execute('DELETE FROM pending_command WHERE id = ?', [cmd]);
      insert('command_result', { id: cmd, ok, code: ok ? null : 'invalid_record', detail: ok ? null : 'Nein' });
    };
    const first = await send(PERSON, 'Kuchen');
    const second = await send('0192f0c1-0000-7000-8000-00000000000b', 'Aufbau');
    await savePluginDraft(db, 'd', { aufgabe: 'Abbau' });
    await answer(first, 0);
    await answer(second, 1);
    const next = { values: { aufgabe: 'Abbau' }, rejected: null };
    expect(await loadPluginDraft(db, 'd', form)).toEqual(next);
    expect(await loadPluginDraft(db, 'd', form)).toEqual(next);
    await savePluginDraft(db, 'd', {});
    expect(await loadPluginDraft(db, 'd', form)).toEqual({ values: { aufgabe: 'Kuchen' }, rejected: { code: 'invalid_record', detail: 'Nein' } });
    await savePluginDraft(db, 'd', {});
    expect(await loadPluginDraft(db, 'd', form)).toBeNull();
    expect(all('SELECT id FROM draft')).toHaveLength(0);
  });

  it('eigene Einträge sind sofort als solche erkennbar und lassen sich löschen', async () => {
    const { db, all, insert } = testDb();
    insert('extension_record', { id: 'fremd', namespace: 'helferbogen', type: 'bogen', owner_type: 'club', data: '{}', created_at: '2026-01-01' });
    await extSubmit(db, input);
    const rows = () => all<{ id: string; mine: number }>(Q_PLUGIN_RECORDS, ['helferbogen', 'bogen', null, null]).map((r) => [r.id, r.mine]);
    expect(rows()).toEqual([[PERSON, 1], ['fremd', 0]]);
    const cmd = await extDelete(db, { plugin: 'helferbogen', collection: 'bogen', id: PERSON });
    expect(rows()).toEqual([['fremd', 0]]);
    expect(all('SELECT id FROM extension_record_own')).toEqual([]);
    // Reihenfolge der Queue: erst anlegen, dann löschen
    expect(all<{ name: string }>('SELECT name FROM command_queue ORDER BY rowid').map((c) => c.name)).toEqual(['ext.submit', 'ext.delete']);
    expect(all('SELECT payload FROM command_queue WHERE id = ?', [cmd])).toEqual([{ payload: JSON.stringify({ plugin: 'helferbogen', collection: 'bogen', id: PERSON }) }]);
  });

  it('gelöscht, bevor der Server die Einsendung ablehnt: kommt nicht ins Formular zurück, andere schon', async () => {
    const { db, insert } = testDb();
    const other = '0192f0c1-0000-7000-8000-00000000000b';
    const first = await extSubmit(db, input, { id: 'd', values: { aufgabe: 'Kuchen' } });
    const second = await extSubmit(db, { ...input, id: other }, { id: 'd', values: { aufgabe: 'Aufbau' } });
    await savePluginDraft(db, 'd', { aufgabe: 'Abbau' });
    await extDelete(db, { plugin: 'helferbogen', collection: 'bogen', id: PERSON });
    expect(await loadPluginDraft(db, 'd', form)).toEqual({ values: { aufgabe: 'Abbau' }, rejected: null });
    await savePluginDraft(db, 'd', {});
    for (const id of [first, second]) {
      await db.execute('DELETE FROM pending_command WHERE id = ?', [id]);
      insert('command_result', { id, ok: 0, code: 'forbidden', detail: 'Nein' });
    }
    expect(await loadPluginDraft(db, 'd', form)).toMatchObject({ values: { aufgabe: 'Aufbau' } });
    await savePluginDraft(db, 'd', {});
    expect(await loadPluginDraft(db, 'd', form)).toBeNull();
  });

  it('übersteht einen unlesbaren Entwurf', async () => {
    const { db, insert } = testDb();
    insert('draft', { id: 'd', body: 'kein json' });
    expect(await loadPluginDraft(db, 'd', form)).toBeNull();
  });
});

describe('Besitzer und Adressen', () => {
  type Answer = { can_read: number; approved: number; can_create: number };
  /** Gerät einer Person „ich“ mit den Gruppen und Terminen der Falldatei */
  function device(memberOf: string[] = []) {
    const d = testDb();
    d.insert('member', { id: 'ich', is_club_admin: 0 });
    for (const [id, visibility] of Object.entries(owners.groups)) d.insert('rudel', { id, visibility, archived_at: owners.archived.includes(id) ? '2026-01-01' : null });
    for (const [id, e] of Object.entries(owners.events)) {
      // Wie im Sync: private Ziele stehen nur in `event_rudel`
      d.insert('event', { id, visibility: e.visibility, rudel_ids: JSON.stringify(e.groups.filter((g) => owners.groups[g] !== 'private')) });
      d.insert('occurrence', { id: `o-${id}`, event_id: id });
      for (const g of e.groups) d.insert('event_rudel', { id: `${id}/${g}`, event_id: id, rudel_id: g });
    }
    for (const g of memberOf) d.insert('rudel_membership', { id: g, rudel_id: g, member_id: 'ich', role: 'member' });
    const ask = (type: string, owner: string | null, approved: string[] | null = null, byRole = false, needsEdit = false) =>
      d.all<Answer>(Q_PLUGIN_OWNER, [type, owner, approved && JSON.stringify(approved), 'ich', Number(byRole), Number(needsEdit)])[0];
    return { ...d, ask };
  }

  it('gemeinsame Fälle mit dem Server: Formular und Tabelle je Besitzer', () => {
    for (const c of owners.cases) {
      const { db, ask } = device(c.member_of);
      const id = c.type === 'occurrence' ? `o-${c.owner}` : c.owner;
      if (c.can_edit) {
        if (c.type === 'rudel') void db.execute("UPDATE rudel_membership SET role = 'admin' WHERE rudel_id = ?", [id]);
        else void db.execute(`UPDATE ${c.type} SET responsible_ids = '["ich"]' WHERE id = ?`, [id]);
      }
      const r = ask(c.type, id, c.approved, c.write_by_role, c.write_needs_edit);
      expect({ create: !!r?.can_create, read: !!r?.can_read }, JSON.stringify(c)).toEqual({ create: c.create, read: c.read });
    }
  });

  it('Unbekanntes, fremde Personen und Archiviertes', () => {
    const { db, ask } = device(['offen']);
    expect([ask('rudel', 'fehlt'), ask('occurrence', 'fehlt'), ask('member', 'andere')]).toEqual([undefined, undefined, undefined]);
    void db.execute("UPDATE rudel SET archived_at = '2026-01-01' WHERE id = 'offen'");
    expect(ask('rudel', 'offen')).toMatchObject({ can_read: 1, can_create: 0 });
  });

  it('bearbeiten dürfen auch Vereins-Admins, Anlegende und Admins einer Zielgruppe', () => {
    const may = (d: ReturnType<typeof device>, type = 'event', id = 'gruppe') => !!d.ask(type, id, null, false, true)?.can_create;
    const d = device(['offen']);
    expect(may(d)).toBe(false);
    void d.db.execute("UPDATE event SET created_by = 'ich' WHERE id = 'gruppe'");
    expect(may(d)).toBe(true);
    const g = device(['offen', 'geheim']);
    void g.db.execute("UPDATE rudel_membership SET role = 'admin' WHERE rudel_id = 'geheim'");
    expect([may(g), may(g, 'occurrence', 'o-gemischt')]).toEqual([false, true]);
    const a = device();
    void a.db.execute("UPDATE member SET is_club_admin = 1 WHERE id = 'ich'");
    expect([may(a), may(a, 'rudel', 'offen')]).toEqual([true, true]);
  });

  it('fragt immer mit Mitglieds-IDs', () => {
    expect(pluginRecordUrl('p', 'c', PERSON)).toBe(`/api/v1/plugins/p/records/c/${PERSON}?ids=member`);
    expect(pluginRecordsUrl('p', 'c')).toBe('/api/v1/plugins/p/records/c?ids=member');
    expect(pluginRecordsUrl('p', 'c', { limit: 200, owner: { type: 'member', id: PERSON } })).toBe('/api/v1/plugins/p/records/c?ids=member&limit=200&owner_type=member');
    expect(pluginRecordsUrl('p', 'c', { limit: 200, owner: { type: 'rudel', id: 'r' }, cursor: 'a+b' })).toBe('/api/v1/plugins/p/records/c?ids=member&limit=200&owner_type=rudel&owner_id=r&cursor=a%2Bb');
  });
});
