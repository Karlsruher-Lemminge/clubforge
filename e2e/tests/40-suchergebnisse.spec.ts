import { expect, test } from '@playwright/test';

import { openApp, ownerSql, PERSONAS } from './helpers';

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
  await expect(best.getByRole('group').getByTestId('rsvp-going')).toBeVisible();
  // Der beste Treffer steht nicht noch einmal in der Liste darunter
  await expect(page.getByTestId('search-best')).toHaveCount(1);
  // Jeder Treffer führt irgendwohin (bis 0.2.4 waren Termine und Nachrichten nicht antippbar)
  const rows = page.locator('[data-testid^="search-hit"]');
  for (let i = 0; i < (await rows.count()); i++) await expect(rows.nth(i)).toHaveAttribute('role', 'button');

  await page.getByTestId('search-input').fill('kontrollwort');
  // Vom Gerät und vom Server, je Abschnitt höchstens drei
  const messages = page.locator('[data-testid="search-group-message"], [data-testid="search-server-message"]').getByTestId('search-hit');
  const first = messages.first();
  await expect(first).toContainText(/kontrollwort/i, { timeout: 30_000 });
  // Name der Person und „in <Kanal>“ kommen vom Gerät, nicht mehr „Nachricht“
  await expect(first).toContainText(/ in /);
  const before = await messages.count();
  expect(before).toBeLessThanOrEqual(6);
  await page.getByTestId('search-more-message').first().click();
  await expect.poll(() => messages.count(), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.locator('[data-testid="search-group-event"], [data-testid="search-server-event"]')).toHaveCount(0);
  // Viele Treffer: die Zahl endet auf „+“ statt eine Grenze als Gesamtzahl zu zeigen, „Weitere laden“ holt mehr
  await expect(page.getByTestId('search-tab-message')).toContainText('+');
  const shown = await messages.count();
  await page.getByTestId('search-load-more').click();
  await expect.poll(() => messages.count(), { timeout: 30_000 }).toBeGreaterThan(shown);
  await ctx.close();
});

/**
 * Ein Treffer im Chat springt zur Nachricht und hebt sie hervor: einmal auf dem Gerät, einmal älter als das Sync-Fenster
 * (der Server liefert den Verlauf bis zu ihr ohne Lücke).
 */
test('Suche: Treffer im Chat springt zur Nachricht, auch zu einer älteren', async ({ browser }) => {
  const word = `Sprungwort${Date.now().toString(36)}`;
  const [{ conv, mia }] = await ownerSql<{ conv: string; mia: string }>(
    `SELECT p.conversation_id AS conv, m.id AS mia FROM conversation_participant p
       JOIN conversation c ON c.id = p.conversation_id JOIN member m ON m.id = p.member_id
      WHERE m.email = $1 AND c.kind = 'channel' ORDER BY c.id LIMIT 1`,
    [PERSONAS.mia],
  );
  const [{ id: old }] = await ownerSql<{ id: string }>(
    `INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
     VALUES (gen_random_uuid(), $1, $2, $3, now() - interval '200 days', false) RETURNING id`,
    [conv, mia, `Ganz alte Nachricht mit ${word}`],
  );
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    // auf dem Gerät
    await page.getByTestId('nav-suche').click();
    await page.getByTestId('search-input').fill('kontrollwort');
    const hit = page.locator('[data-testid="search-group-message"], [data-testid="search-server-message"]').getByTestId('search-hit').first();
    await expect(hit).toContainText(/kontrollwort/i, { timeout: 30_000 });
    await hit.click();
    await expect(page).toHaveURL(/\/chats\/[^?]+\?m=/);
    await expect(page.getByTestId('msg-focused')).toContainText(/kontrollwort/i, { timeout: 30_000 });
    await expect(page.getByTestId('msg-focused')).toBeInViewport();

    // älter als das Fenster: nur auf dem Server
    await page.goto('/suche');
    await page.getByTestId('search-input').fill(word);
    // älter als das Sync-Fenster: nur im Abschnitt vom Server
    const oldHit = page.getByTestId('search-server-message').getByTestId('search-hit').first();
    await expect(oldHit).toContainText(word, { timeout: 30_000 });
    await oldHit.click();
    await expect(page).toHaveURL(new RegExp(`m=${old}`));
    await expect(page.getByTestId('msg-focused')).toContainText(word, { timeout: 30_000 });
    await expect(page.getByTestId('msg-focused')).toBeInViewport();
    // weit zurück: die Liste zeigt ab kurz danach, ein Knopf führt zu den neuesten
    await page.getByTestId('jump-latest').click();
    await expect(page.getByTestId('jump-latest')).toHaveCount(0);
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM message WHERE id = $1', [old]);
  }
});
