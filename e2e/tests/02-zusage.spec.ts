import { expect, test } from '@playwright/test';

import { answer, fixtureId, openApp, openOccurrence } from './helpers';

test('Zusage: wird gesendet, dann bestätigt; bleibt nach Reload und auf frischem Gerät', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const id = await fixtureId(page, 'Vereinsabend');
  await openOccurrence(page, id);
  await answer(page, 'declined');
  await expect(page.getByTestId('my-status')).toHaveText('Nicht dabei');

  // Der Server bestätigt oft, bevor die App den Zwischenstand zeichnet: Command festhalten, bis er zu sehen ist
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/v1/commands/commitment.set', async (route) => {
    await held;
    await route.continue();
  });
  await page.getByTestId('rsvp-going').click();
  await expect(page.getByTestId('pending')).toBeVisible();
  release();
  await expect(page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });
  await expect(page.getByTestId('pending')).toHaveCount(0);
  await page.unroute('**/api/v1/commands/commitment.set');

  await page.reload();
  await expect(page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });

  // Frisches Gerät: lokale Datenbank leer, Stand kommt vom Server
  const fresh = await openApp(browser, 'mia');
  await openOccurrence(fresh.page, id);
  await expect(fresh.page.getByTestId('my-status')).toHaveText('Dabei');
  await fresh.ctx.close();
  await ctx.close();
});
