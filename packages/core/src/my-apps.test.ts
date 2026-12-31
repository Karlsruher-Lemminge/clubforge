import { describe, expect, it } from 'vitest';

import { Q_MY_APPS, readMyApps, storeMyApps } from './apps';
import { testDb } from './test-db';

describe('Apps mit Vereinskonto', () => {
  it('merkt nur die Namen; eine unverständliche Antwort lässt den letzten Stand stehen', async () => {
    const { db } = await testDb();
    const names = async () => readMyApps((await db.getOptional<{ body: string }>(Q_MY_APPS))?.body);
    expect(await names()).toEqual([]);
    await storeMyApps(db, [{ id: '1', name: 'Vereinskasse', start_url: 'https://kasse.example.org' }, null]);
    expect(await names()).toEqual(['Vereinskasse']);
    await storeMyApps(db, { detail: 'kaputt' });
    expect(await names()).toEqual(['Vereinskasse']);
    await storeMyApps(db, []);
    expect(await names()).toEqual([]);
    expect(readMyApps('{')).toEqual([]);
  });
});
