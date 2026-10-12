import { expect, test } from '@playwright/test';

import { answer, fixtureId, openApp, openOccurrence, synced } from './helpers';

test('Offline-Ablehnung: Hinweis, Rücknahme, Queue läuft weiter', async ({ browser }) => {
  const a = await openApp(browser, 'mia', undefined, true);
  const b = await openApp(browser, 'ole');
  const id = await fixtureId(a.page, 'E2E Ablehnung');
  for (const s of [a, b]) await openOccurrence(s.page, id);
  await answer(a.page, 'declined');
  await answer(b.page, 'declined');
  await expect(a.page.getByTestId('capacity')).toContainText('0 von 1 dabei');

  await a.setOffline!(true);
  await expect(a.page.getByTestId('sync-status')).toContainText('offline', { timeout: 30_000 });
  await answer(b.page, 'going'); // letzter Platz geht an Ole
  await a.page.getByTestId('rsvp-going').click();
  await expect(a.page.getByTestId('pending')).toBeVisible();

  await a.setOffline!(false);
  await expect(a.page.getByTestId('toast')).toContainText('voll', { timeout: 60_000 });
  await expect(a.page.getByTestId('pending')).toHaveCount(0);
  await synced(a.page);
  // Zusage zurückgenommen: Mia steht wieder auf „Nicht dabei“, Ole hat den Platz
  await expect(a.page.getByTestId('my-status')).toHaveText('Nicht dabei', { timeout: 30_000 });
  await expect(a.page.getByTestId('capacity')).toContainText('1 von 1 dabei');

  // Die Queue blockiert nicht: der nächste Command geht durch
  await answer(a.page, 'declined');
  await expect(a.page.getByTestId('my-status')).toHaveText('Nicht dabei');

  await answer(b.page, 'declined');
  await a.ctx.close();
  await b.ctx.close();
});
