import { describe, expect, it } from 'vitest';
import scopes from '../../../docs/plugins/schema/scopes.v1.json';
import { ACT_COMMANDS, METHODS } from './protocol.ts';

// Quelle der Rechte ist der Server (clubforge/plugins/scopes.py); die Datei wird daraus erzeugt
describe('Rechte der Brücke gleichen der Rechteliste', () => {
  const known = new Map(scopes.scopes.map((x) => [x.key, x]));

  it('dieselben Commands im Namen der Person', () => {
    expect([...ACT_COMMANDS]).toEqual(scopes.act_commands);
  });

  it.each(Object.entries(METHODS))('%s', (_, m) => {
    const keys = typeof m.scope === 'function' ? ACT_COMMANDS.map((command) => (m.scope as (p: unknown) => string)({ command })) : m.scope === null ? [] : [m.scope];
    for (const key of keys) {
      const scope = known.get(key);
      expect(scope, key).toBeDefined();
      // Was nur ein Dienst darf, bietet die Brücke nicht an; was Identität braucht, geht nie anonym
      expect(scope!.service, key).toBe(false);
      if (m.anonymous) expect(scope!.identity, key).toBe(false);
    }
  });
});
