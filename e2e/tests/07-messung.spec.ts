import { expect, test } from '@playwright/test';

import { authFile, stats, writeMeasurement } from './helpers';

test.describe.configure({ timeout: 240_000 });

test('Messung: erste Synchronisation, Speicher und Warmstart', async ({ browser }) => {
  const ctx = await browser.newContext({
    storageState: authFile('mia'),
    baseURL: process.env.CF_BASE_URL,
    ignoreHTTPSErrors: true,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    viewport: { width: 390, height: 844 },
  });
  const page = await ctx.newPage();
  const card = page.locator('[data-testid^="occ-"]').first();
  const t0 = Date.now();
  await page.goto('/calendar');
  await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
  const tCalendar = Date.now() - t0;
  await expect(card).toBeVisible({ timeout: 120_000 });
  const tFirstCard = Date.now() - t0;
  await expect(page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 120_000 });
  const tSynced = Date.now() - t0;

  const storage = await page.evaluate(async () => {
    const e = await navigator.storage.estimate();
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  });

  // Warmstart: lokale Datenbank vorhanden, neue Seite im selben Kontext
  const warm: number[] = [];
  await page.close();
  for (let i = 0; i < 3; i++) {
    const p = await ctx.newPage();
    const s = Date.now();
    await p.goto('/calendar');
    await expect(p.locator('[data-testid^="occ-"]').first()).toBeVisible({ timeout: 60_000 });
    warm.push(Date.now() - s);
    await p.close();
  }
  const result = {
    erste_sync: { kalender_sichtbar_ms: tCalendar, erste_karte_ms: tFirstCard, aktuell_ms: tSynced },
    speicher_mb: Math.round((storage.usage / 1024 / 1024) * 10) / 10,
    speicher_bytes: storage.usage,
    warmstart_ms: stats(warm),
  };
  writeMeasurement('start_und_speicher', result);
  console.log('Messung', JSON.stringify(result));
  expect(storage.usage).toBeGreaterThan(0);
  await ctx.close();
});
