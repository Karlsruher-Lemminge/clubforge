import { DatabaseSync } from 'node:sqlite';

import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { describe, expect, it } from 'vitest';

import { arrangeBell, BELL_BUNDLES, BELL_DECISIONS, type BellItem } from './bell';
import { markNotificationsRead } from './commands';
import { NOTIFICATION_MATRIX } from './notification-matrix';
import { Q_NOTIFICATIONS } from './queries';

const NOW = Date.parse('2026-12-25T17:00:00.000Z');
let seq = 0;
const item = (type: string, p: Partial<BellItem> = {}): BellItem => {
  seq += 1;
  return { id: `n${seq}`, type, title: type, body: null, target_url: `/ziel/${seq}`, read_at: null, created_at: new Date(NOW - seq * 1000).toISOString(), ...p };
};
const read = { read_at: '2026-12-25T16:59:00.000Z' };
const view = (items: BellItem[], clubAdmin = false) => arrangeBell(items, { clubAdmin, now: NOW });
const all = (v: ReturnType<typeof view>) => [...v.waiting, ...v.days.flatMap((d) => d.bundles)];

describe('Glocke anordnen', () => {
  it('kennt nur Regeln der Matrix', () => {
    const keys = new Set(NOTIFICATION_MATRIX.map((r) => r.key));
    for (const k of [...Object.keys(BELL_BUNDLES), ...Object.keys(BELL_DECISIONS)]) expect(keys.has(k), k).toBe(true);
  });

  it('verliert keinen Eintrag und zeigt keinen doppelt', () => {
    const types = [...NOTIFICATION_MATRIX.map((r) => r.key), 'aus_der_zukunft', 'constructor'];
    const items = types.flatMap((t) => [item(t), item(t, read), item(t, { target_url: null }), item(t, { target_url: '/gleich' }), item(t, { created_at: '2026-12-01T10:00:00.000Z' })]);
    const ids = all(view(items)).flatMap((b) => b.items.map((n) => n.id));
    expect(ids).toHaveLength(items.length);
    expect(new Set(ids).size).toBe(items.length);
  });

  it('bündelt neue Termine eines Tages mit Anzahl, Neuestem und Ungelesenen', () => {
    const items = [item('event_created', read), item('news_new'), item('event_created'), item('event_created', read)];
    const [a, b] = view(items).days[0]!.bundles;
    expect(a).toMatchObject({ type: 'event_created', unread: 1, target: null, title: { key: 'notify.bundle.event_created', vars: { count: 3 } } });
    expect(a!.latest.id).toBe(items[0]!.id);
    expect(b).toMatchObject({ type: 'news_new', title: null, target: items[1]!.target_url });
  });

  it('trennt Tage nach der Vereinszeit', () => {
    // 23:30 UTC ist in Berlin schon der nächste Tag
    const v = view([item('event_created', { created_at: '2026-12-24T23:30:00.000Z' }), item('event_created', { created_at: '2026-12-24T22:30:00.000Z' })]);
    expect(v.days.map((d) => [d.day, d.bundles.length])).toEqual([['2026-12-25', 1], ['2026-12-24', 1]]);
  });

  it('nach Ziel gebündelt wird nur derselbe Termin; Antippen öffnet ihn', () => {
    const bundles = all(view([item('occurrence_changed', { target_url: '/events/a' }), item('occurrence_changed', { target_url: '/events/b' }), item('occurrence_changed', { target_url: '/events/a' })]));
    expect(bundles.map((b) => [b.target, b.items.length])).toEqual([['/events/a', 2], ['/events/b', 1]]);
  });

  it('Persönliches und Unbekanntes bleibt einzeln', () => {
    for (const type of ['occurrence_cancelled', 'waitlist_promoted', 'commitment_rejected', 'mention', 'moderation_action', 'news_important', 'carpool_cancelled', 'identity_changed', 'plugin_message', 'aus_der_zukunft'])
      expect(all(view([item(type, { target_url: '/x' }), item(type, { target_url: '/x' })])), type).toHaveLength(2);
  });

  it('was eine Entscheidung braucht, steht oben, auch über Tage hinweg, und nie in einem Tag', () => {
    const v = view([item('event_created'), item('report_new'), item('report_new', { created_at: '2026-12-20T10:00:00.000Z' }), item('rudel_join_request')]);
    expect(v.waiting.map((b) => [b.type, b.items.length])).toEqual([['report_new', 2], ['rudel_join_request', 1]]);
    expect(v.days.flatMap((d) => d.bundles.map((b) => b.type))).toEqual(['event_created']);
  });

  it('eine Meldung steht wartend nur einmal da, auch wenn sie seit 24 Stunden offen ist', () => {
    const [a, b] = [item('report_new', { target_url: '/reports/a' }), item('report_new', { target_url: '/reports/b' })];
    const late = item('report_escalated', { target_url: '/reports/a' });
    const v = view([a, b, late], true);
    expect(v.waiting).toHaveLength(1);
    expect(v.waiting[0]).toMatchObject({ type: 'report_new', count: 2, overdue: 1, unread: 3, target: '/admin/reports', title: { key: 'notify.task.report_new' } });
    expect(view([a, late]).waiting[0]).toMatchObject({ count: 1, overdue: 1, target: '/reports/a' });
    expect(view([late]).waiting[0]).toMatchObject({ type: 'report_new', count: 1, title: null });
  });

  it('Entschiedenes wartet nicht mehr, und Vereins-Admins sehen die Zahl der Verwaltung', () => {
    const items = [item('report_new', { target_url: '/reports/a' }), item('report_escalated', { target_url: '/reports/a' }), item('report_new', { target_url: '/reports/weg' })];
    // b ist offen, sein Eintrag aber schon gelesen
    const open = { reports: [{ id: 'a', escalated: true }, { id: 'b', escalated: false }] };
    const admin = arrangeBell(items, { clubAdmin: true, now: NOW, open });
    expect(admin.waiting[0]).toMatchObject({ count: 2, overdue: 1, target: '/admin/reports', title: { key: 'notify.task.report_new', vars: { count: 2 } } });
    expect(admin.days.flatMap((d) => d.bundles.flatMap((b) => b.items.map((n) => n.target_url)))).toEqual(['/reports/weg']);
    expect(arrangeBell(items, { clubAdmin: false, now: NOW, open }).waiting[0]).toMatchObject({ count: 1, overdue: 1, target: '/reports/a' });
    expect(arrangeBell(items, { clubAdmin: true, now: NOW, open: { reports: [] } }).waiting).toHaveLength(0);
  });

  it('freigegebene Bilder warten nicht mehr, je Gruppe', () => {
    const items = [item('image_pending', { target_url: '/groups/a' }), item('image_pending', { target_url: '/groups/a' }), item('image_pending', { target_url: '/groups/b' })];
    const at = (images: { rudel_id: string | null }[], clubAdmin = false) => arrangeBell(items, { clubAdmin, now: NOW, open: { images } }).waiting;
    expect(at([{ rudel_id: 'a' }])[0]).toMatchObject({ count: 1, target: '/groups/a' });
    expect(at([{ rudel_id: 'a' }, { rudel_id: 'c' }, { rudel_id: null }], true)[0]).toMatchObject({ count: 3, target: '/admin/reports' });
    expect(at([{ rudel_id: 'c' }])).toHaveLength(0);
    expect(at([])).toHaveLength(0);
  });

  it('gelesen rückt es an seinen Tag', () => {
    const v = view([item('report_new', read)]);
    expect([v.waiting.length, v.days[0]!.bundles.length]).toEqual([0, 1]);
  });

  it('die Mindestteilnehmerzahl wartet nur bis zum Termin', () => {
    const at = (h: number) => ({ created_at: new Date(NOW - h * 3_600_000).toISOString() });
    expect(view([item('min_participants', at(23))]).waiting).toHaveLength(1);
    expect(view([item('min_participants', at(25))]).waiting).toHaveLength(0);
  });

  it('mehrere Meldungen: Vereins-Admins zur Übersicht, Gruppen-Admins öffnen das Bündel', () => {
    const reports = [item('report_new'), item('report_new')];
    expect(view(reports, true).waiting[0]!.target).toBe('/admin/reports');
    expect(view(reports, false).waiting[0]!.target).toBeNull();
    expect(view([reports[0]!], true).waiting[0]!.target).toBe(reports[0]!.target_url);
  });

  it('der Schlüssel eines Bündels bleibt, wenn ein Eintrag dazukommt', () => {
    const old = [item('event_created'), item('event_created')];
    const more = item('event_created', { created_at: new Date(NOW).toISOString() });
    expect(all(view([more, ...old]))[0]!.key).toBe(all(view(old))[0]!.key);
  });
});

describe('Glocke in der lokalen Datenbank', () => {
  const open = () => {
    const sql = new DatabaseSync(':memory:');
    sql.exec(`CREATE TABLE notification (id TEXT, type TEXT, read_at TEXT, created_at TEXT);
              CREATE TABLE command_queue (id TEXT, name TEXT, payload TEXT, created_at TEXT);
              CREATE TABLE pending_command (id TEXT, name TEXT, target_id TEXT, created_at TEXT)`);
    const add = (id: string, type: string, created: string, readAt: string | null = null) => sql.prepare('INSERT INTO notification VALUES (?, ?, ?, ?)').run(id, type, readAt, created);
    return { sql, add };
  };

  it('zeigt Älteres jenseits der 100 nur, wenn es noch wartet', () => {
    const { sql, add } = open();
    for (let i = 0; i < 100; i++) add(`neu${i}`, 'event_created', `2026-12-25T10:00:00.${String(i).padStart(3, '0')}Z`);
    add('wartet', 'report_new', '2026-12-01T10:00:00.000Z');
    add('erledigt', 'report_new', '2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z');
    add('alt', 'event_created', '2026-12-01T10:00:00.000Z');
    const ids = (sql.prepare(Q_NOTIFICATIONS).all() as { id: string }[]).map((r) => r.id);
    expect(ids).toHaveLength(101);
    expect(ids.at(-1)).toBe('wartet');
  });

  it('markiert ein Bündel in einer Transaktion, ein Command je ungelesenem Eintrag', async () => {
    const { sql, add } = open();
    add('a', 'event_created', '2026-12-25T10:00:00.000Z');
    add('b', 'event_created', '2026-12-25T10:00:00.000Z', '2026-12-25T11:00:00.000Z');
    add('c', 'event_created', '2026-12-25T10:00:00.000Z');
    let transactions = 0;
    const tx = {
      execute: async (q: string, p: string[]) => void sql.prepare(q).run(...p),
      getOptional: async (q: string, p: string[]) => sql.prepare(q).get(...p) ?? null,
    };
    const db = { writeTransaction: async (fn: (t: typeof tx) => unknown) => ((transactions += 1), fn(tx)) } as unknown as AbstractPowerSyncDatabase;
    expect(await markNotificationsRead(db, ['a', 'b', 'c'])).toBe(2);
    expect(transactions).toBe(1);
    const sent = sql.prepare('SELECT name, payload FROM command_queue').all() as { name: string; payload: string }[];
    expect(sent.map((c) => [c.name, JSON.parse(c.payload).notification_id])).toEqual([['notification.mark_read', 'a'], ['notification.mark_read', 'c']]);
    expect(await markNotificationsRead(db, ['a', 'b', 'c'])).toBe(0);
  });
});
