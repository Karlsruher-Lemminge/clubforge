import { describe, expect, it } from 'vitest';

import { APP_ROLE_KEY, appInput, NEW_APP, uriLines } from './apps';

describe('Apps', () => {
  it('Adressen je Zeile, ohne Leeres und Doppeltes', () => {
    expect(uriLines(' https://a.example.org/x\n\nhttps://b.example.org/ \nhttps://a.example.org/x')).toEqual(['https://a.example.org/x', 'https://b.example.org/']);
    expect(uriLines(' \n')).toEqual([]);
  });

  it('gespeichert wird nur, was der Server annimmt', () => {
    const shown = { ...NEW_APP, name: 'Kasse', id: '1', client_id: 'app-1', people: 3, roles: [] };
    expect(appInput(shown)).toEqual({ ...NEW_APP, name: 'Kasse' });
  });

  it('Rollen wie auf dem Server', () => {
    expect(['kasse', 'kasse_2', 'a-b'].every((k) => APP_ROLE_KEY.test(k))).toBe(true);
    expect(['', 'Kasse', 'k asse', 'ä', 'x'.repeat(41)].some((k) => APP_ROLE_KEY.test(k))).toBe(false);
  });
});
