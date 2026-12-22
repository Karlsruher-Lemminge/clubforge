import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { consentText, type MyPlugin, offerable, PLUGIN_CONSENT_SCOPES } from './plugins';

const TERMS = { groups: 'Teams', events: 'Trainings', event: 'Training' };
const plugin = (over: Partial<MyPlugin> = {}): MyPlugin => ({
  slug: 'fahrten',
  name: { de: 'Fahrten' },
  enabled: true,
  identity: 'required',
  possible: ['identity', 'commitments:read', 'act:news.create'],
  grants: [],
  ...over,
});

describe('Zustimmung zu Plugins', () => {
  it('jedes Recht hat in beiden Sprachen einen Text ohne offene Platzhalter', () => {
    for (const locale of ['de', 'en'] as const)
      for (const scope of PLUGIN_CONSENT_SCOPES) {
        const s = consentText(scope, locale, TERMS);
        expect(s, scope).not.toMatch(/[{}]|plugins\.scope/);
        expect(s).not.toBe(scope);
      }
  });

  it('kennt alles, wozu der Server fragt', () => {
    const src = readFileSync(new URL('../../../server/clubforge/plugins/scopes.py', import.meta.url), 'utf8');
    const acts = [...src.matchAll(/^ {4}"([a-z]+\.[a-z_]+)": \(/gm)].map((m) => `act:${m[1]}`);
    expect(acts).toHaveLength(8);
    const consent = readFileSync(new URL('../../../server/clubforge/plugins/consent.py', import.meta.url), 'utf8');
    const disclosing = [...(/DISCLOSING = \(([^)]*)\)/.exec(consent)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(disclosing.length).toBeGreaterThan(2);
    expect([...acts, ...disclosing].filter((s) => !PLUGIN_CONSENT_SCOPES.includes(s))).toEqual([]);
  });

  it('zeigt ein unbekanntes Recht mit seinem Schlüssel', () => {
    expect(consentText('neu:recht', 'de', TERMS)).toBe('neu:recht');
    expect(consentText('constructor', 'de', TERMS)).toBe('constructor');
  });

  it('bietet Zu- und Absagen an, auch wenn das Plugin keine Seite hat, und nur bis zur Zustimmung', () => {
    expect(offerable(plugin())).toEqual(['commitments:read']);
    const g = { kind: 'identity' as const, scope: 'commitments:read', background: true, granted_at: '', expires_at: null };
    expect(offerable(plugin({ grants: [g] }))).toEqual([]);
    expect(offerable(plugin({ enabled: false, possible: [] }))).toEqual([]);
  });
});
