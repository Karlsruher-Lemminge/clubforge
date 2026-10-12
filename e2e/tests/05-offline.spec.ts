import { expect, test } from '@playwright/test';

import { answer, fixtureId, openApp, openOccurrence, synced } from './helpers';

test('Offline: Zusage wartet in der Queue und geht nach Wiederverbinden durch', async ({ browser }) => {
  const { ctx, page, setOffline } = await openApp(browser, 'mia', undefined, true);
  const id = await fixtureId(page, 'E2E Latenz');
  await openOccurrence(page, id);
  await answer(page, 'declined');
  await expect(page.getByTestId('my-status')).toHaveText('Nicht dabei');

  await setOffline!(true);
  await expect(page.getByTestId('sync-status')).toContainText('offline', { timeout: 30_000 });
  await expect(page.getByTestId('offline-banner')).toBeVisible();
  await page.getByTestId('rsvp-going').click();
  await expect(page.getByTestId('pending')).toBeVisible();
  await expect(page.getByTestId('sync-status')).toContainText('offline');

  await setOffline!(false);
  await expect(page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 60_000 });
  await expect(page.getByTestId('pending')).toHaveCount(0);
  await synced(page);
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);

  const fresh = await openApp(browser, 'mia');
  await openOccurrence(fresh.page, id);
  await expect(fresh.page.getByTestId('my-status')).toHaveText('Dabei');
  await fresh.ctx.close();
  await answer(page, 'declined');
  await ctx.close();
});
