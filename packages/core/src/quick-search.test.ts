import { describe, expect, it } from 'vitest';

import { currentKey, foldedHit, isApple, isQuickKey, matchEntries, moveKey, QUICK_LIMIT, QUICK_PAGES, type QuickRow, quickSections } from './quick-search';

const key = (over: Partial<Parameters<typeof isQuickKey>[0]> = {}) => ({ key: 'k', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });

describe('Kürzel', () => {
  it('am Mac nur ⌘K, Strg+K löscht dort in Textfeldern die Zeile', () => {
    expect(isQuickKey(key({ metaKey: true }), true)).toBe(true);
    expect(isQuickKey(key({ metaKey: true, key: 'K' }), true)).toBe(true);
    expect(isQuickKey(key({ ctrlKey: true }), true)).toBe(false);
    expect(isQuickKey(key({ metaKey: true, ctrlKey: true }), true)).toBe(false);
  });

  it('sonst nur Strg+K, nie mit AltGr oder Umschalt', () => {
    expect(isQuickKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(isQuickKey(key({ metaKey: true }), false)).toBe(false);
    expect(isQuickKey(key({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(isQuickKey(key({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isQuickKey(key(), false)).toBe(false);
    expect(isQuickKey(key({ ctrlKey: true, key: 't' }), false)).toBe(false);
  });

  it('erkennt Apple-Geräte', () => {
    expect(['MacIntel', 'macOS', 'iPad', 'iPhone'].map(isApple)).toEqual([true, true, true, true]);
    expect(['Win32', 'Linux x86_64', 'Windows', ''].map(isApple)).toEqual([false, false, false, false]);
  });
});

describe('feste Einträge', () => {
  const entries = [
    { title: 'Kalender' },
    { title: 'Google-Kalender', words: 'Termine senden' },
    { title: 'Löschanfragen', words: 'Konto löschen' },
    { title: 'Über die App', words: 'Version und Lizenzen' },
    { title: 'Darstellung', words: 'hell, dunkel, Kalender' },
  ];
  const find = (q: string, limit = 9) => matchEntries(q, entries, limit).map((e) => e.title);

  it('Titel am Anfang, dann am Wortanfang, dann im Hinweis', () => {
    expect(find('kal')).toEqual(['Kalender', 'Google-Kalender', 'Darstellung']);
    expect(find('kal', 2)).toEqual(['Kalender', 'Google-Kalender']);
  });

  it('alle Wörter müssen vorkommen', () => {
    expect(find('google term')).toEqual(['Google-Kalender']);
    expect(find('google dunkel')).toEqual([]);
  });

  it('ohne Umlaut getippt und mitten im Wort ab drei Buchstaben', () => {
    expect(find('uber')).toEqual(['Über die App']);
    expect(find('anfrage')).toEqual(['Löschanfragen']);
    expect(find('fr')).toEqual([]);
  });

  it('ohne Begriff nichts', () => {
    expect(find('')).toEqual([]);
    expect(find(' – ')).toEqual([]);
  });

  it('Seiten: eindeutig, jede mit Beschriftung', () => {
    expect(new Set(QUICK_PAGES.map((p) => p.id)).size).toBe(QUICK_PAGES.length);
    expect(new Set(QUICK_PAGES.map((p) => p.href)).size).toBe(QUICK_PAGES.length);
    for (const p of QUICK_PAGES) expect(!!p.label !== !!p.term, p.id).toBe(true);
  });

  it('„Plugins“ hängt am Modul der Integrationen', () => {
    expect(QUICK_PAGES.find((p) => p.href === '/profile/plugins')).toMatchObject({ label: 'plugins.title', module: 'integrations' });
  });
});

describe('Abschnitte', () => {
  const row = (kind: QuickRow['kind'], id: string): QuickRow => ({ key: `${kind}-${id}`, kind, title: id, href: `/${id}` });

  it('feste Reihenfolge und Grenze je Art', () => {
    const many = Array.from({ length: 20 }, (_, i) => row('event', `e${i}`));
    const s = quickSections([row('admin', 'a'), ...many, row('person', 'p'), row('page', 's')], []);
    expect(s.map((x) => x.kind)).toEqual(['page', 'person', 'event', 'admin']);
    expect(s[2].rows).toHaveLength(QUICK_LIMIT.event);
  });

  it('Treffer vom Server stehen zuletzt, ohne Dubletten, und verschieben nichts', () => {
    const local = [row('event', 'e1'), row('message', 'm1')];
    const before = quickSections(local, []);
    const after = quickSections(local, [row('event', 'e1'), row('file', 'f1')]);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[after.length - 1]).toEqual({ kind: 'server', rows: [row('file', 'f1')] });
  });

  it('was wegen der Grenze nicht dasteht, kommt nicht als Treffer vom Server wieder', () => {
    const many = Array.from({ length: 20 }, (_, i) => row('event', `e${i}`));
    expect(quickSections(many, [row('event', 'e19')]).map((x) => x.kind)).toEqual(['event']);
  });
});

describe('Auswahl', () => {
  it('folgt der gewählten Zeile, sonst die erste', () => {
    expect(currentKey(['a', 'b'], 'b')).toBe('b');
    expect(currentKey(['a', 'b'], 'weg')).toBe('a');
    expect(currentKey(['a', 'b'], null)).toBe('a');
    expect(currentKey([], 'a')).toBeNull();
  });

  it('läuft an den Enden um', () => {
    expect(moveKey(['a', 'b', 'c'], 'a', 1)).toBe('b');
    expect(moveKey(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(moveKey(['a', 'b', 'c'], 'a', -1)).toBe('c');
    expect(moveKey(['a', 'b', 'c'], null, 1)).toBe('a');
    expect(moveKey([], null, 1)).toBeNull();
  });
});

describe('zugeklappte Treffer', () => {
  const hidden = { blocked: new Set(['X']), reported: new Set(['m1']) };
  const file = (owner_type: string, created_by: string, owner_id = 'm9') => ({ owner_type, owner_id, created_by });

  it('blockierte Personen: Nachricht, Neuigkeit und Datei daraus; Termine und andere Personen bleiben', () => {
    expect(foldedHit({ type: 'message', id: 'm2', author_id: 'X' }, undefined, hidden)).toBe('content.blockedMessage');
    expect(foldedHit({ type: 'news', id: 'n1', author_id: 'X' }, undefined, hidden)).toBe('content.news.blocked');
    expect(foldedHit({ type: 'file', id: 'f1' }, file('message', 'X'), hidden)).toBe('content.blockedFile');
    expect(foldedHit({ type: 'file', id: 'f1' }, file('event', 'X'), hidden)).toBeNull();
    expect(foldedHit({ type: 'event', id: 'e1', author_id: 'X' }, undefined, hidden)).toBeNull();
    expect(foldedHit({ type: 'message', id: 'm2', author_id: 'Y' }, undefined, hidden)).toBeNull();
  });

  it('selbst gemeldet: die Nachricht und ihre Dateien', () => {
    expect(foldedHit({ type: 'message', id: 'm1', author_id: 'Y' }, undefined, hidden)).toBe('content.reportedMessage');
    expect(foldedHit({ type: 'file', id: 'f1' }, file('message', 'Y', 'm1'), hidden)).toBe('content.reportedFile');
    expect(foldedHit({ type: 'file', id: 'f1' }, undefined, hidden)).toBeNull();
  });
});
