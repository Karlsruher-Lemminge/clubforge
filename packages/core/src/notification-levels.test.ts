import { DatabaseSync } from 'node:sqlite';

import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { describe, expect, it } from 'vitest';

import { matrixWithDefaults } from './club-config';
import { setNotificationLevel, toggleNotificationChannel } from './commands';
import { availableLevels, detectLevel, hasClubDefaults, levelChannels, levelChanges, NOTIFICATION_LEVELS, type NotificationLevel } from './notification-levels';
import { effectiveChannel, type MatrixRow, NOTIFICATION_MATRIX as M, type PrefRow } from './notification-matrix';

const rule = (key: string, matrix = M): MatrixRow => matrix.find((r) => r.key === key)!;
const pref = (event_type: string, p: Partial<PrefRow> = {}): PrefRow => ({ event_type, push: null, mail: null, bell: null, ...p });
const num = (v: boolean | null) => (v === null ? null : v ? 1 : 0);
/** Abweichungen nach einem Wechsel, wie sie danach gespeichert sind */
function after(matrix: MatrixRow[], prefs: PrefRow[], level: NotificationLevel): PrefRow[] {
  const by = new Map(prefs.map((p) => [p.event_type, p]));
  for (const c of levelChanges(matrix, prefs, level)) {
    if (c.pref.push === null && c.pref.mail === null && c.pref.bell === null) by.delete(c.key);
    else by.set(c.key, pref(c.key, { push: num(c.pref.push), mail: num(c.pref.mail), bell: num(c.pref.bell) }));
  }
  return [...by.values()];
}

describe('Stufen der Benachrichtigungen', () => {
  it('ein neues Mitglied ohne Abweichung sieht „Das Wichtigste“, auch mit eigenen Standardkanälen des Vereins', () => {
    expect(detectLevel(M, [])).toBe('default');
    const club = matrixWithDefaults(M, { notify_defaults: { rules: { event_created: { push: true }, news_new: { push: false } } } });
    expect(detectLevel(club, [])).toBe('default');
    expect([hasClubDefaults(M), hasClubDefaults(club)]).toEqual([false, true]);
  });

  it('jeder Wechsel zwischen den Stufen landet bei der gewählten und ist danach ohne Wirkung', () => {
    for (const from of NOTIFICATION_LEVELS)
      for (const to of NOTIFICATION_LEVELS) {
        const prefs = after(M, after(M, [], from), to);
        expect(detectLevel(M, prefs), `${from} → ${to}`).toBe(to);
        expect(levelChanges(M, prefs, to)).toEqual([]);
      }
    expect(after(M, after(M, [], 'bell'), 'default')).toEqual([]);
  });

  it('speichert nur Abweichungen vom Standard', () => {
    for (const level of NOTIFICATION_LEVELS)
      for (const { key, pref: p } of levelChanges(M, [], level)) {
        const r = rule(key);
        for (const c of ['push', 'mail', 'bell'] as const) if (p[c] !== null) expect(p[c], `${level} ${key} ${c}`).toBe(!r[c]);
      }
  });

  it('„Das Wichtigste“ heißt, was der Text sagt: neue Termine und Reaktionen nur in der Glocke', () => {
    for (const key of ['event_created', 'reaction']) expect(levelChannels(rule(key), 'default')).toEqual({ push: false, mail: false, bell: true });
    for (const key of ['occurrence_cancelled', 'occurrence_changed', 'direct_message', 'mention', 'news_new']) expect(levelChannels(rule(key), 'default').push).toBe(true);
  });

  it('„Alles“ schickt jede Regel als Push', () => {
    expect(M.every((r) => levelChannels(r, 'all').push)).toBe(true);
    const off = matrixWithDefaults(M, { notify_defaults: { rules: { event_created: { bell: false } } } });
    expect(levelChannels(rule('event_created', off), 'all')).toEqual({ push: true, mail: false, bell: true });
  });

  it('„Nur Glocke“: kein Push, keine Mail außer den Pflichtmails, nichts fällt weg', () => {
    const prefs = new Map(after(M, [], 'bell').map((p) => [p.event_type, p]));
    for (const r of M) {
      expect(effectiveChannel(r, prefs.get(r.key), 'push'), r.key).toBe(false);
      expect(effectiveChannel(r, prefs.get(r.key), 'mail'), r.key).toBe(r.forced === 'mail');
      // Nachrichten zählen bei „Chats“, alles andere steht in der Glocke
      expect(effectiveChannel(r, prefs.get(r.key), 'bell'), r.key).toBe(!['chat_message', 'direct_message'].includes(r.key));
    }
    expect(prefs.get('reminder')).toMatchObject({ push: 0, bell: 1 });
    expect(prefs.get('news_important')).toMatchObject({ push: 0, mail: null });
  });

  it('eine einzelne Abweichung ist „Eigene Auswahl“; der Weg zurück führt zur Stufe', () => {
    expect(detectLevel(M, [pref('event_created', { bell: 0 })])).toBeNull();
    const bell = after(M, [], 'bell');
    expect(detectLevel(M, bell.map((p) => (p.event_type === 'mention' ? { ...p, push: 1 } : p)))).toBeNull();
    expect(after(M, [pref('event_created', { bell: 0 })], 'default')).toEqual([]);
  });

  it('gespeicherte Werte ohne Wirkung zählen nicht: gleich dem Standard, Pflichtmail, unbekannte Regel', () => {
    expect(detectLevel(M, [pref('event_created', { bell: 1 }), pref('news_important', { mail: 0 }), pref('aus_der_zukunft', { push: 0 })])).toBe('default');
    expect(levelChanges(M, [pref('aus_der_zukunft', { push: 0 })], 'all').some((c) => c.key === 'aus_der_zukunft')).toBe(false);
  });

  it('fallen zwei Stufen beim Verein zusammen, bleibt „Das Wichtigste“', () => {
    expect(availableLevels(M)).toEqual(['default', 'all', 'bell']);
    const loud = M.map((r) => ({ ...r, push: true }));
    expect(availableLevels(loud)).toEqual(['default', 'bell']);
    expect(detectLevel(loud, [])).toBe('default');
  });
});

describe('Stufe schreiben', () => {
  function open() {
    const sql = new DatabaseSync(':memory:');
    sql.exec(`CREATE TABLE notification_pref (id TEXT, member_id TEXT, event_type TEXT, push INT, mail INT, bell INT, updated_at TEXT);
              CREATE TABLE command_queue (id TEXT, name TEXT, payload TEXT, created_at TEXT);
              CREATE TABLE pending_command (id TEXT, name TEXT, target_id TEXT, created_at TEXT)`);
    let transactions = 0;
    const tx = {
      execute: async (q: string, p: (string | number | null)[] = []) => void sql.prepare(q).run(...p),
      getOptional: async (q: string, p: (string | number | null)[] = []) => sql.prepare(q).get(...p) ?? null,
    };
    const db = { writeTransaction: async (fn: (t: typeof tx) => unknown) => ((transactions += 1), fn(tx)) } as unknown as AbstractPowerSyncDatabase;
    return {
      db,
      prefs: () => sql.prepare('SELECT event_type, push, mail, bell FROM notification_pref').all() as unknown as PrefRow[],
      commands: () => (sql.prepare('SELECT name, payload FROM command_queue').all() as { name: string; payload: string }[]).map((c) => ({ name: c.name, ...JSON.parse(c.payload) })),
      transactions: () => transactions,
    };
  }

  it('eine Transaktion, ein vorhandener Command je geänderter Regel, ohne Pflichtmail', async () => {
    const d = open();
    const n = await setNotificationLevel(d.db, 'ich', M, 'bell');
    expect(d.transactions()).toBe(1);
    expect(d.commands()).toHaveLength(n);
    expect(new Set(d.commands().map((c) => c.event_type)).size).toBe(n);
    expect(d.commands().every((c) => c.name === 'notification_pref.set')).toBe(true);
    expect(d.commands().find((c) => c.event_type === 'news_important')).toMatchObject({ push: false, mail: null, bell: null });
    expect(detectLevel(M, d.prefs())).toBe('bell');
  });

  it('dieselbe Stufe noch einmal schreibt nichts; zurück auf Standard löscht alle Zeilen', async () => {
    const d = open();
    await setNotificationLevel(d.db, 'ich', M, 'all');
    expect(await setNotificationLevel(d.db, 'ich', M, 'all')).toBe(0);
    await toggleNotificationChannel(d.db, 'ich', rule('mention'), 'push');
    expect(detectLevel(M, d.prefs())).toBeNull();
    await setNotificationLevel(d.db, 'ich', M, 'default');
    expect(d.prefs()).toEqual([]);
  });
});
