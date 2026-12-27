import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { firstSections, letterOf, memberName, memberSections } from './member-list';
import { Q_CLUB_COUNTS, Q_RUDEL_NEXT, Q_RUDEL_NEXT_EVENT } from './queries';
import { AppSchema } from './schema';

const m = (id: string, display_name: string, first_name: string, last_name: string) => ({ id, display_name, first_name, last_name });

describe('Mitgliederliste', () => {
  it('voller Name, der Anzeigename nur dahinter, wenn er etwas Neues sagt', () => {
    expect(memberName(m('1', 'Tom', 'Tom', 'Trainer'))).toEqual({ full: 'Tom Trainer', nick: null });
    expect(memberName(m('1', 'Anna', 'Anna Maria', 'Beispiel'))).toEqual({ full: 'Anna Maria Beispiel', nick: null });
    expect(memberName(m('1', 'Tom Trainer', 'Tom', 'Trainer'))).toEqual({ full: 'Tom Trainer', nick: null });
    expect(memberName(m('1', 'Speedy', 'Tom', 'Trainer'))).toEqual({ full: 'Tom Trainer', nick: 'Speedy' });
    expect(memberName(m('1', 'Mia', '', ''))).toEqual({ full: 'Mia', nick: null });
  });

  it('Umlaute stehen bei ihrem Grundbuchstaben, Unbekanntes am Ende', () => {
    const rows = [m('1', 'a', 'A', 'Zander'), m('2', 'b', 'B', 'Özer'), m('3', 'c', 'C', 'Ott'), m('4', 'd', 'D', '7er'), m('5', 'e', 'E', 'ärmel')];
    expect(memberSections(rows).map((s) => [s.letter, s.rows.map((r) => r.id).join('')])).toEqual([['A', '5'], ['O', '32'], ['Z', '1'], ['#', '4']]);
    expect(letterOf(m('1', 'Émile', '', ''))).toBe('E');
  });

  it('der erste Schwung endet nie mitten in einem Buchstaben', () => {
    const all = [{ letter: 'A', rows: [1, 2] }, { letter: 'B', rows: [3, 4] }, { letter: 'C', rows: [5] }];
    expect(firstSections(all, 3).map((s) => s.letter)).toEqual(['A', 'B']);
    expect(firstSections(all, 99)).toEqual(all);
  });
});

describe('Seite „Verein“', () => {
  const sql = new DatabaseSync(':memory:');
  for (const t of AppSchema.tables) sql.exec(`CREATE TABLE "${t.name}" (id TEXT PRIMARY KEY, ${t.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
  const put = (table: string, row: Record<string, string | number | null>) =>
    sql.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));

  it('nächster Termin je Gruppe: öffentlich, privat, vereinsweit; ohne Abgesagtes und Vergangenes', () => {
    for (const [id, kind] of [['g1', 'normal'], ['geheim', 'normal'], ['alle', 'all_members']]) put('rudel', { id, kind });
    put('event', { id: 'e1', rudel_ids: '["g1"]', visibility: 'rudel' });
    put('event', { id: 'e2', rudel_ids: '[]', visibility: 'rudel' });
    put('event_rudel', { id: 'x', event_id: 'e2', rudel_id: 'geheim' });
    put('event', { id: 'e3', rudel_ids: '[]', visibility: 'club' });
    for (const [id, event_id, start_at, cancelled_at] of [
      ['1', 'e1', '2026-06-01T10:00:00.000Z', null],
      ['2', 'e1', '2026-06-11T10:00:00.000Z', '2026-06-01T10:00:00.000Z'],
      ['3', 'e1', '2026-06-12T10:00:00.000Z', null],
      ['4', 'e2', '2026-06-13T10:00:00.000Z', null],
      ['5', 'e3', '2026-06-20T10:00:00.000Z', null],
    ] as const)
      put('occurrence', { id, event_id, start_at, cancelled_at });
    const next = Object.fromEntries(sql.prepare(Q_RUDEL_NEXT).all('2026-06-10T00:00:00.000Z').map((x) => [x.rudel_id, String(x.start_at).slice(8, 10)]));
    expect(next).toEqual({ g1: '12', geheim: '13', alle: '20' });
    const one = (id: string) => sql.prepare(Q_RUDEL_NEXT_EVENT).get(id, '2026-06-10T00:00:00.000Z')?.id;
    expect(['g1', 'geheim', 'alle', 'fremd'].map(one)).toEqual(['3', '4', '5', undefined]);
  });

  it('fremde Gruppen: nächster Termin aus der Vorschau', () => {
    put('event_preview', { id: 'p1', rudel_id: 'offen', start_at: '2026-06-14T10:00:00.000Z', all_day: 0, cancelled_at: '2026-06-01T10:00:00.000Z' });
    put('event_preview', { id: 'p2', rudel_id: 'offen', start_at: '2026-06-15T10:00:00.000Z', all_day: 1 });
    const row = sql.prepare(Q_RUDEL_NEXT).all('2026-06-10T00:00:00.000Z').find((x) => x.rudel_id === 'offen');
    expect(row).toMatchObject({ start_at: '2026-06-15T10:00:00.000Z', all_day: 1 });
  });

  it('ungelesen ist eine Neuigkeit, solange ihr Eintrag in der Glocke offen ist', () => {
    put('sync_member_public', { id: 'a' });
    put('news_post', { id: 'n1', published: 1, published_at: '2026-06-01T10:00:00.000Z' });
    put('news_post', { id: 'n2', published: 1, published_at: '2026-06-02T10:00:00.000Z' });
    put('notification', { id: 'b1', target_url: '/neuigkeiten/n1', read_at: null });
    put('notification', { id: 'b2', target_url: '/neuigkeiten/n2', read_at: '2026-06-02T11:00:00.000Z' });
    expect({ ...sql.prepare(Q_CLUB_COUNTS).get() }).toEqual({ members: 1, unread_news: 1, last_news: '2026-06-02T10:00:00.000Z' });
  });
});
