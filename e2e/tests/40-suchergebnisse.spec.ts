import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Suchergebnisse (SPEC-v2 § 6, Entwurf „Suchergebnisse“): oben der nächste passende Termin mit Antwortleiste, Nachrichten
 * mit Person und Unterhaltung vom Gerät, Ausschnitt mit markiertem Wort, unter „Alle“ je Art drei, „Alle N“ öffnet die Art.
 */
test('Suche: bester Treffer, Nachrichten mit Person und Kanal, „Alle N“', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await page.getByTestId('nav-suche').click();
  await page.getByTestId('search-input').fill('schwimmtraining');
  const best = page.getByTestId('search-best');
  await expect(best).toBeVisible({ timeout: 30_000 });
  await expect(best.getByTestId('search-hit')).toContainText('Schwimmtraining');
  await expect(best.getByRole('radiogroup')).toBeVisible();
  // Der beste Treffer steht nicht noch einmal in der Liste darunter
  await expect(page.getByTestId('search-group-event').getByTestId('search-best')).toHaveCount(1);
  // Jeder Treffer führt irgendwohin (bis 0.2.4 waren Termine und Nachrichten nicht antippbar)
  const rows = page.locator('[data-testid^="search-hit"]');
  for (let i = 0; i < (await rows.count()); i++) await expect(rows.nth(i)).toHaveAttribute('role', 'button');

  await page.getByTestId('search-input').fill('kontrollwort');
  const messages = page.getByTestId('search-group-message');
  const first = messages.getByTestId('search-hit').first();
  await expect(first).toContainText(/kontrollwort/i, { timeout: 30_000 });
  // Name der Person und „in <Kanal>“ kommen vom Gerät, nicht mehr „Nachricht“
  await expect(first).toContainText(/ in /);
  await expect(messages.getByTestId('search-hit')).toHaveCount(3);
  await messages.getByTestId('search-more-message').click();
  await expect(page.getByTestId('search-group-message').getByTestId('search-hit')).not.toHaveCount(3);
  await expect(page.getByTestId('search-group-event')).toHaveCount(0);
  await ctx.close();
});
