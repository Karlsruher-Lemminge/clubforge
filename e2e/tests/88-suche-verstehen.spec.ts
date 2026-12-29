import { expect, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, PERSONAS } from './helpers';

/**
 * Suche verstehen: Wortteile findet auch der Server (hinter den Wortanfängen), ein Hinweis erklärt Synonyme und Tippfehler,
 * „von: Name“ geht mit Doppelpunkt, und Synonyme pflegt man als Gruppen von Wörtern (F-SRCH-01 AK3, F-ADM-08).
 */
const letters = () => [...Date.now().toString(26)].map((c) => String.fromCharCode(97 + parseInt(c, 26))).join('');

test('Suche: Wortteile vom Server, Tippfehler erklärt, Doppelpunkt im Filter', async ({ browser }) => {
  const word = letters();
  const [{ conv, tom }] = await ownerSql<{ conv: string; tom: string }>(
    `SELECT p.conversation_id AS conv, (SELECT id FROM member WHERE email = $2) AS tom
       FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id JOIN member m ON m.id = p.member_id
      WHERE m.email = $1 AND c.kind = 'channel' ORDER BY c.id LIMIT 1`,
    [PERSONAS.mia, PERSONAS.tom],
  );
  // Beide älter als das Sync-Fenster: nur der Server kennt sie; die mit dem Wort mitten im Wort ist die neuere
  const rows = await ownerSql<{ id: string }>(
    `INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
     VALUES (gen_random_uuid(), $1, $2, $3, now() - interval '200 days', false),
            (gen_random_uuid(), $1, $2, $4, now() - interval '100 days', false) RETURNING id`,
    [conv, tom, `Am Anfang: ${word}stunde`, `Mittendrin: Vor${word}`],
  );
  const { ctx, page } = await openApp(browser, 'mia');
  const hits = page.getByTestId('search-hit').filter({ hasNot: page.getByTestId('search-similar') });
  try {
    await page.goto('/search');
    await page.getByTestId('search-input').fill(word);
    await expect(hits).toHaveCount(2, { timeout: 30_000 });
    await expect(hits.nth(0)).toContainText('Am Anfang');
    await expect(hits.nth(1)).toContainText('Mittendrin');
    // Markiert ist auch der Wortteil, als eigenes Stück Text
    await expect(hits.nth(1).getByText(word, { exact: true })).toBeVisible();

    await page.getByTestId('search-input').fill(`${word}stumde`);
    await expect(hits).toHaveCount(1, { timeout: 30_000 });
    await expect(hits.getByTestId('search-typo')).toHaveText('ähnlich geschrieben');
    await expect(hits.getByText(`${word}stunde`, { exact: true })).toBeVisible();

    await page.getByTestId('search-input').fill(`von: tom ${word}`);
    await page.getByTestId('search-suggest-person').filter({ hasText: 'Tom' }).first().click({ timeout: 30_000 });
    await expect(page.getByTestId('search-input')).toHaveValue(word);
    await expect(page.getByTestId('search-filter-person')).toContainText('Tom');
    await expect(hits).toHaveCount(2, { timeout: 30_000 });

    await page.getByTestId('search-filter-person-clear').click();
    await page.getByTestId('search-filter').click();
    await expect(page.getByTestId('filter-typed')).toContainText('„von: Name“');
    await expectLayout(page, 'Filterblatt');
    await page.screenshot({ path: 'reports/88-filter.png' });
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM message WHERE id = ANY($1)', [rows.map((r) => r.id)]);
  }
});

test('Synonyme: Gruppen bearbeiten, danach findet die Suche darüber und sagt es, auch ohne Verbindung', async ({ browser }) => {
  const [before] = await ownerSql<{ value: unknown }>(`SELECT value FROM club_setting WHERE key = 'search'`);
  const word = letters();
  const ada = await openApp(browser, 'ada');
  try {
    const { page } = ada;
    await page.goto('/admin/search');
    const list = page.getByTestId('synonyms-list');
    const last = list.locator('[data-testid^="synonyms-group-"]');
    await expect(last.first()).toBeVisible({ timeout: 30_000 });
    const n = (await last.count()) + 1;
    await page.getByTestId('synonyms-add').click();
    const field = page.getByTestId(`synonyms-add-${n}`);
    await field.fill(word);
    await field.press('Enter');
    // Ein Wort allein bewirkt nichts und lässt sich nicht speichern
    await expect(page.getByTestId('synonyms-save')).toBeDisabled();
    await field.fill('zwei!');
    await field.press('Enter');
    await expect(page.getByTestId('synonyms-error')).toContainText('zwei!');
    await field.fill('schwimmtraining,');
    await expect(page.getByTestId(`synonyms-group-${n}`).getByTestId('synonym-schwimmtraining')).toBeVisible();
    await expect(page.getByTestId('synonyms-error')).toHaveCount(0);
    await expectLayout(page, 'Synonyme');
    await page.screenshot({ path: 'reports/88-synonyme.png', fullPage: true });
    await page.getByTestId('synonyms-save').click();
    await expect(page.getByTestId('synonyms-save-state')).toHaveText('Alles gespeichert', { timeout: 30_000 });

    const mia = await openApp(browser, 'mia', undefined, true);
    try {
      const p = mia.page;
      await p.goto('/search');
      await expect(async () => {
        await p.getByTestId('search-input').fill('');
        await p.getByTestId('search-input').fill(word);
        await expect(p.getByTestId('search-synonym').first()).toHaveText('Synonym', { timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await p.screenshot({ path: 'reports/88-treffer.png' });
      await mia.setOffline!(true);
      await p.getByTestId('search-input').fill(`${word} `);
      await expect(p.getByTestId('search-synonym').first()).toBeVisible({ timeout: 30_000 });
    } finally {
      await mia.ctx.close();
    }
  } finally {
    await ada.ctx.close();
    await ownerSql(`UPDATE club_setting SET value = $1, updated_at = now() WHERE key = 'search'`, [JSON.stringify(before.value)]);
  }
});
