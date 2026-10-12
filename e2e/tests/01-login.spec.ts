import { expect, test } from '@playwright/test';

import { fixtureId, openApp, openOccurrence } from './helpers';

test('Login: Kalender zeigt Termine, Detail öffnet', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible();
  await expect(page.getByText('Schwimmtraining').first()).toBeVisible();
  const id = await fixtureId(page, 'E2E Latenz');
  await openOccurrence(page, id);
  await expect(page.getByRole('heading').or(page.getByText('E2E Latenz').first()).first()).toBeVisible();
  await expect(page.getByTestId('capacity')).toBeVisible();
  await expect(page.getByTestId('rsvp-going')).toBeVisible();
  await ctx.close();
});
