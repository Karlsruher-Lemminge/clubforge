import { expect, test } from '@playwright/test';

import { expectLayout, fromHeader, openApp, ownerSql, PERSONAS } from './helpers';

/**
 * Suche verfeinern (Entwurf „Suche verfeinern“): sofort vom Gerät, Älteres vom Server in derselben Liste (A1), Vorschläge beim Tippen (B),
 * Filter für Person und Zeitraum (A2), „Nach Datum“ (C1) und am Desktop Vorschau mit ↑ ↓ und Enter (C2).
 * Zwei Nachrichten im selben Kanal: von Mia vor 3 Tagen (auf dem Gerät), von Tom vor 200 Tagen (nur auf dem Server).
 */
test('Suche: Gerät und Server, Vorschlag „von …“, Zeitraum und Sortierung', async ({ browser }) => {
  const word = `Leistenwort${Date.now().toString(36)}`;
  const [{ conv, mia, tom }] = await ownerSql<{ conv: string; mia: string; tom: string }>(
    `SELECT p.conversation_id AS conv, m.id AS mia, (SELECT id FROM member WHERE email = $2) AS tom
       FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id JOIN member m ON m.id = p.member_id
      WHERE m.email = $1 AND c.kind = 'channel' ORDER BY c.id LIMIT 1`,
    [PERSONAS.mia, PERSONAS.tom],
  );
  const rows = await ownerSql<{ id: string }>(
    `INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
     VALUES (gen_random_uuid(), $1, $2, $4, now() - interval '3 days', true),
            (gen_random_uuid(), $1, $3, $5, now() - interval '200 days', false) RETURNING id`,
    [conv, mia, tom, `Neu: ${word} am Kiosk`, `Alt: ${word} vom letzten Jahr`],
  );
  const { ctx, page } = await openApp(browser, 'mia');
  // Treffer mit dem Wort; mit Embedding-Dienst kommen ähnliche Nachrichten nach Bedeutung dazu („ähnlich“)
  const hits = page.getByTestId('search-hit').filter({ hasNot: page.getByTestId('search-similar') });
  try {
    await fromHeader(page, 'nav-suche');
    await page.getByTestId('search-input').fill(word);
    // A1: Die neue Nachricht steht auf dem Gerät, die alte findet nur der Server
    await expect(hits.filter({ hasText: 'am Kiosk' })).toBeVisible({ timeout: 30_000 });
    await expect(hits.filter({ hasText: 'letzten Jahr' })).toBeVisible({ timeout: 30_000 });

    // B: „von tom“ schlägt Tom vor; erst der Tipp übernimmt den Filter und nimmt das Stück aus der Eingabe
    await page.getByTestId('search-input').fill(`${word} von tom`);
    const person = page.getByTestId('search-suggest-person').filter({ hasText: 'Tom' });
    await expect(person).toBeVisible({ timeout: 30_000 });
    await person.click();
    await expect(page.getByTestId('search-input')).toHaveValue(word);
    await expect(page.getByTestId('search-filter-person')).toContainText('Tom');
    await expect(hits).toHaveCount(1, { timeout: 30_000 });
    await expect(hits).toContainText('letzten Jahr');
    await expect(page).toHaveURL(new RegExp(`author=${tom}`));
    await page.getByTestId('search-filter-person-clear').click();

    // A2: Zeitraum „Letzte 30 Tage“ lässt nur die neue stehen
    await page.getByTestId('search-filter').click();
    await page.getByTestId('filter-range-last30').click();
    await page.getByTestId('filter-show').click();
    await expect(hits).toHaveCount(1, { timeout: 30_000 });
    await expect(hits).toContainText('am Kiosk');
    // Eigener Bereich über „Tage wählen“, zurück im Filterblatt
    await page.getByTestId('search-filter').click();
    await page.getByTestId('filter-range-pick').click();
    await page.getByTestId('range-preset-past').click();
    await page.getByTestId('range-apply').click();
    await expect(page.getByTestId('filter-range-pick')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('filter-show').click();
    await expect(hits).toHaveCount(2, { timeout: 30_000 });
    await page.getByTestId('search-filter-range-clear').click();

    // C1: Nach Datum stehen beide unter „Vergangene“, die neue zuerst
    await page.getByTestId('search-filter').click();
    await page.getByTestId('search-sort-date').click();
    await page.getByTestId('filter-show').click();
    const past = page.getByTestId('search-time-past').getByTestId('search-hit').filter({ hasNot: page.getByTestId('search-similar') });
    await expect(past).toHaveCount(2, { timeout: 30_000 });
    await expect(past.first()).toContainText('am Kiosk');
    await expect(page).toHaveURL(/sort=date/);
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM message WHERE id = ANY($1)', [rows.map((r) => r.id)]);
  }
});

test('Suche am Desktop: Filter oben, Vorschau rechts, ↑ ↓ und Enter', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  try {
    await page.goto('/search');
    await page.getByTestId('search-input').fill('kontrollwort');
    await expect(page.getByTestId('search-filter-range')).toBeVisible();
    const preview = page.getByTestId('search-preview');
    await expect(preview).toContainText(/kontrollwort/i, { timeout: 30_000 });
    // Ein Klick wählt nur, öffnet nicht
    const hits = page.getByTestId('search-group-message').getByTestId('search-hit');
    // Erst wenn die Treffer vom Gerät da sind, stehen die Plätze fest; ein Klick davor hat unten seinen eigenen Test
    await expect(hits.nth(1)).toBeVisible({ timeout: 30_000 });
    let before = '';
    await expect
      .poll(async () => {
        const now = (await hits.allInnerTexts()).join();
        const same = now === before;
        before = now;
        return same;
      }, { intervals: [1500] })
      .toBe(true);
    await hits.nth(1).click();
    await expect(page).toHaveURL(/\/search/);
    await expect(hits.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('search-input').press('ArrowUp');
    await expect(hits.first()).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('search-input').press('Enter');
    await expect(page).toHaveURL(/\/chats\/[^?]+\?m=/);
  } finally {
    await ctx.close();
  }
});

/**
 * War der Server schneller als das Gerät, rückt ein schon gewählter Treffer womöglich hinter die ersten drei. Hier kommt er sicher erst danach aufs Gerät: Die Nachrichten rutschen nach dem Klick ins Sync-Fenster.
 */
test('Suche am Desktop: Die Auswahl bleibt, wenn der Treffer nachträglich aufs Gerät kommt', async ({ browser }) => {
  const word = `Auswahlwort${Date.now().toString(36)}`;
  const rows = await ownerSql<{ id: string }>(
    `INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
     SELECT gen_random_uuid(), c.id, m.id, $2 || ' Nr. ' || n, now() - interval '200 days', false
       FROM member m CROSS JOIN generate_series(1, 5) n
       CROSS JOIN LATERAL (SELECT c.id FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id
                            WHERE p.member_id = m.id AND c.kind = 'channel' ORDER BY c.id LIMIT 1) c
      WHERE m.email = $1 RETURNING id`,
    [PERSONAS.mia, word],
  );
  const ids = rows.map((r) => r.id);
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  try {
    await page.goto('/search');
    await page.getByTestId('search-input').fill(word);
    const second = page.getByTestId('search-group-message').getByTestId('search-hit').nth(1);
    await expect(second).toBeVisible({ timeout: 30_000 });
    const label = (await second.innerText()).match(/Nr\. \d/)![0];
    await second.click();
    const preview = page.getByTestId('search-preview');
    await expect(preview).toContainText(label);
    // Der gewählte ist auf dem Gerät der älteste und stünde dort hinter den ersten drei
    await ownerSql(
      `UPDATE message SET in_window = true, created_at = now() - CASE WHEN body LIKE '%' || $2 THEN interval '9 days' ELSE interval '2 days' END
        WHERE id = ANY($1)`,
      [ids, label],
    );
    const hits = page.getByTestId('search-group-message').getByTestId('search-hit');
    const chosen = hits.filter({ hasText: label });
    // Vom Gerät stehen die neueren vorn, der gewählte rückt als vierter dahinter
    await expect(hits).toHaveCount(4, { timeout: 60_000 });
    await expect(chosen).toHaveAttribute('aria-selected', 'true');
    await expect(preview).toContainText(label);
    // Ein neuer Begriff beginnt wieder beim ersten Treffer
    await page.getByTestId('search-input').fill(`${word} Nr`);
    await expect(hits.first()).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM message WHERE id = ANY($1)', [ids]);
  }
});

test('Vor dem Tippen: Schnellzugriff und zuletzt Gesuchtes, nur auf diesem Gerät', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await fromHeader(page, 'nav-suche');
  await expect(page.getByTestId('search-start')).toBeVisible();
  await expect(page.getByTestId('search-recent')).toHaveCount(0);
  await expect(page.getByTestId('search-filter-range')).toHaveCount(0);
  for (const what of ['week', 'mentions', 'files']) {
    await page.getByTestId(`search-browse-${what}`).click();
    await expect(page.getByTestId('search-browse')).toBeVisible();
    await expectLayout(page, `Suche: ${what}`);
    await page.getByTestId('search-browse-close').click();
  }
  await page.getByTestId('search-input').fill('schwimmtraining');
  await expect(page.getByTestId('search-hit').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('search-clear').click();
  await expect(page.getByTestId('search-recent-term')).toHaveText('schwimmtraining');
  await page.getByTestId('search-recent-term').click();
  await expect(page.getByTestId('search-input')).toHaveValue('schwimmtraining');
  await page.getByTestId('search-clear').click();
  await page.getByTestId('search-recent-clear').click();
  await expect(page.getByTestId('search-recent')).toHaveCount(0);
  await ctx.close();
});

test('Suche: Wortanfang zuerst, Filter ohne Suchwort, ähnliche Wörter und kein falscher Hinweis auf die Verbindung', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await page.goto('/search');
    // Direkt nach dem Öffnen verbindet die App erst; „Keine Verbindung“ wäre dann falsch
    await page.getByTestId('search-input').fill('to');
    await expect(page.getByTestId('search-hit-person').first()).toContainText(/To/, { timeout: 30_000 });
    await expect(page.getByTestId('search-offline')).toHaveCount(0);
    const kinds = await page.locator('[data-testid^="search-group-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(kinds[0]).toBe('search-group-person');

    // Beispiel „von …“: alles von dieser Person, auch ohne Suchwort
    await page.getByTestId('search-clear').click();
    await page.getByTestId('search-tip-person').click();
    await expect(page.getByTestId('search-filter-person')).toBeVisible();
    await expect(page.getByTestId('search-group-message').getByTestId('search-hit').first()).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('search-filter-person-clear').click();
    await expect(page.getByTestId('search-start')).toBeVisible();

    // Nichts gefunden: ähnliche Wörter und Wege weiter
    await page.getByTestId('search-input').fill('Tomn');
    await expect(page.getByTestId('search-empty')).toContainText('Tomn', { timeout: 30_000 });
    await page.getByTestId('search-similar-word').filter({ hasText: /^Tom$/ }).click();
    await expect(page.getByTestId('search-hit-person').first()).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('search-input').fill('zzqxgibtesnicht');
    await page.getByTestId('search-way-files').click();
    await expect(page.getByTestId('search-browse')).toBeVisible();
  } finally {
    await ctx.close();
  }
});

test('Suche ohne Verbindung: Treffer vom Gerät, darunter eine Zeile', async ({ browser }) => {
  const { ctx, page, setOffline } = await openApp(browser, 'mia', undefined, true);
  try {
    await fromHeader(page, 'nav-suche');
    await setOffline!(true);
    await page.getByTestId('search-input').fill('schwimm');
    await expect(page.getByTestId('search-hit').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('search-offline')).toBeVisible({ timeout: 30_000 });
  } finally {
    await ctx.close();
  }
});
