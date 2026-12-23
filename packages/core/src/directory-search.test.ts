import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { Q_DIRECTORY } from './queries';
import { AppSchema } from './schema';

const sql = new DatabaseSync(':memory:');
for (const t of AppSchema.tables) sql.exec(`CREATE TABLE "${t.name}" (id TEXT PRIMARY KEY, ${t.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
const add = (id: string, display: string, first: string, last: string) =>
  sql.prepare('INSERT INTO sync_member_public (id, display_name, first_name, last_name) VALUES (?, ?, ?, ?)').run(id, display, first, last);
add('tom', 'Tom', 'Tom', 'Trainer');
add('tim', 'Tim', 'Tim', 'Trainer');
const find = (q: string) => sql.prepare(Q_DIRECTORY).all(q, '', '', '').map((r) => r.id);

describe('Suche im Verzeichnis', () => {
  it('Vor- und Nachname zusammen, in beiden Reihenfolgen, auch wenn der Anzeigename nur der Vorname ist', () => {
    expect(find('Tom Trainer')).toEqual(['tom']);
    expect(find('tom tr')).toEqual(['tom']);
    expect(find('Trainer Tom')).toEqual(['tom']);
  });

  it('einzelne Namensteile wie bisher', () => {
    expect(find('train')).toEqual(['tim', 'tom']);
    expect(find('')).toEqual(['tim', 'tom']);
    expect(find('Tomate')).toEqual([]);
  });
});
