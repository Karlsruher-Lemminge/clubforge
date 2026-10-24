import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { effectiveChannel, HM, isCustom, type MatrixGroup, NOTIFICATION_MATRIX, REMINDER_OPTIONS } from './notification-matrix';

/** Abschnitt auf dem Server (`Rule.group`, mit Platzhaltern) → Abschnitt der Einstellungsseite */
const SERVER_GROUP: Record<string, MatrixGroup> = {
  '{event.other}': 'events',
  Zusagen: 'commitments',
  Verantwortliche: 'responsible',
  Unterhaltungen: 'chats',
  Mitfahrt: 'rides',
  '{one}': 'group',
  Verein: 'club',
  Umfragen: 'polls',
  Moderation: 'moderation',
  Neuigkeiten: 'news',
};

interface ServerRule {
  group: string;
  push: boolean;
  mail: boolean;
  bell: boolean;
  forced: boolean;
}

/**
 * Zeilen von `RULES` aus server/clubforge/notify_rules.py: Schlüssel, Abschnitt, Standardkanäle, erzwungene Mail. Der
 * Test-Container des Servers sieht packages/ nicht, deshalb vergleicht diese Seite (das Repo liegt hier ganz vor).
 */
function serverRules(): Map<string, ServerRule> {
  const src = readFileSync(fileURLToPath(new URL('../../../server/clubforge/notify_rules.py', import.meta.url)), 'utf8');
  const block = (src.split('RULES: list[Rule] = [')[1] ?? '').split('\n]\n')[0] ?? '';
  const code = block
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');
  const out = new Map<string, ServerRule>();
  for (const chunk of code.split(/\bRule\(/).slice(1)) {
    const [key, , group] = [...chunk.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? '');
    const flag = (name: string) => new RegExp(`\\b${name}=True\\b`).test(chunk);
    out.set(key ?? '', { group: group ?? '', push: flag('push'), mail: flag('mail'), bell: flag('bell'), forced: flag('mail_forced') });
  }
  return out;
}

describe('notification matrix', () => {
  it('has unique keys', () => {
    const keys = NOTIFICATION_MATRIX.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('mirrors the server matrix (notify_rules.py)', () => {
    const server = serverRules();
    expect(server.size).toBeGreaterThan(30);
    expect(new Set(NOTIFICATION_MATRIX.map((r) => r.key))).toEqual(new Set(server.keys()));
    for (const r of NOTIFICATION_MATRIX) {
      const s = server.get(r.key)!;
      expect({ key: r.key, group: r.group, push: r.push, mail: r.mail, bell: r.bell, forced: r.forced === 'mail' }).toEqual({
        key: r.key,
        group: SERVER_GROUP[s.group],
        push: s.push,
        mail: s.mail,
        bell: s.bell,
        forced: s.forced,
      });
    }
  });

  it('reports own commitments that did not go through', () => {
    const r = NOTIFICATION_MATRIX.find((x) => x.key === 'commitment_rejected')!;
    expect([r.group, r.push, r.mail, r.bell, r.hint]).toEqual(['commitments', true, true, true, true]);
  });

  it('uses own choice over default', () => {
    const r = NOTIFICATION_MATRIX.find((x) => x.key === 'event_created')!;
    expect(effectiveChannel(r, undefined, 'bell')).toBe(true);
    expect(effectiveChannel(r, { event_type: r.key, push: null, mail: null, bell: 0 }, 'bell')).toBe(false);
    expect(effectiveChannel(r, { event_type: r.key, push: 1, mail: null, bell: null }, 'push')).toBe(true);
    expect(isCustom({ event_type: r.key, push: 1, mail: null, bell: null }, 'mail')).toBe(false);
  });

  it('keeps a forced channel on', () => {
    const r = NOTIFICATION_MATRIX.find((x) => x.key === 'news_important')!;
    expect(r.forced).toBe('mail');
    expect(effectiveChannel(r, { event_type: r.key, push: null, mail: 0, bell: null }, 'mail')).toBe(true);
    expect(effectiveChannel(r, { event_type: r.key, push: 0, mail: null, bell: null }, 'push')).toBe(false);
  });

  it('accepts HH:MM only', () => {
    expect(HM.test('22:00')).toBe(true);
    expect(HM.test('24:00')).toBe(false);
    expect(REMINDER_OPTIONS.some((o) => o.min === 120)).toBe(true);
  });
});
