import { expect, test } from '@playwright/test';

import { openApp, ownerSql } from './helpers';

// Formulare der Verwaltung laden ihren Entwurf aus der Vereinskonfiguration. Früher verwarf jede ankommende Einstellung
// alles Ungespeicherte, und kurz nach dem Öffnen ging ein neuer Link verloren.
test('Info-Seiten und Links: Ungespeichertes übersteht eine andere Einstellung und das Laden', async ({ browser }) => {
  const [before] = await ownerSql<{ value: { pages: { title: string }[] } }>("SELECT value FROM club_setting WHERE key = 'info_pages'");
  const title = `E2E Seite ${Date.now()}`;
  const { ctx, page } = await openApp(browser, 'ada');
  try {
    await page.goto('/admin/content');
    // So früh wie möglich: Der Knopf steht erst da, wenn die gespeicherten Links gelesen sind
    await page.getByTestId('link-add').click();
    const row = page.locator('[data-testid^="menu-link-"]').last();
    await row.locator('[data-testid^="link-title-"]').fill('Entwurf im Test');

    const pages = before.value.pages.map((p, i) => (i ? p : { ...p, title }));
    await ownerSql("UPDATE club_setting SET value = $1::jsonb, updated_at = now() WHERE key = 'info_pages'", [JSON.stringify({ ...before.value, pages })]);
    await expect(page.getByTestId('info-title-0')).toHaveValue(title);
    await expect(row.locator('[data-testid^="link-title-"]')).toHaveValue('Entwurf im Test');
  } finally {
    await ownerSql("UPDATE club_setting SET value = $1::jsonb, updated_at = now() WHERE key = 'info_pages'", [JSON.stringify(before.value)]);
    await ctx.close();
  }
});
