import { expect, test } from '@playwright/test';

import { answer, fixtureId, openApp, openOccurrence } from './helpers';

test('Zusage: wird gesendet, dann bestätigt; bleibt nach Reload und auf frischem Gerät', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const id = await fixtureId(page, 'Vereinsabend');
  await openOccurrence(page, id);
  await answer(page, 'declined');
  await expect(page.getByTestId('my-status')).toHaveText('Nicht dabei');

  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="pending"]')) (window as any).__sawPending = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  await page.getByTestId('rsvp-going').click();
  await expect(page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });
  await expect(page.getByTestId('pending')).toHaveCount(0);
  expect(await page.evaluate('window.__sawPending')).toBe(true);

  await page.reload();
  await expect(page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });

  // Frisches Gerät: lokale Datenbank leer, Stand kommt vom Server
  const fresh = await openApp(browser, 'mia');
  await openOccurrence(fresh.page, id);
  await expect(fresh.page.getByTestId('my-status')).toHaveText('Dabei');
  await fresh.ctx.close();
  await ctx.close();
});
