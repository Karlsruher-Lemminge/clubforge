import { expect, type Page, test } from '@playwright/test';

import { openApp, ownerSql, PERSONAS } from './helpers';

/** Schnellsuche am Rechner (Startseiten-Entwurf § 6), nur mit der Tastatur bedient. */
const DESKTOP = { width: 1280, height: 800 };
const input = (page: Page) => page.getByTestId('quick-search-input');

/** Kürzel des Systems, das der Browser meldet (Linux im Container: Strg+K). */
const shortcut = async (page: Page) =>
  page.keyboard.press((await page.evaluate(() => /mac/i.test(navigator.platform))) ? 'Meta+k' : 'Control+k');

async function openQuick(page: Page) {
  await shortcut(page);
  await expect(page.getByRole('dialog', { name: 'Schnellsuche' })).toBeVisible();
  await expect(input(page)).toBeFocused();
}

const selected = (page: Page) => page.getByTestId('quick-search-list').locator('[role="option"][aria-selected="true"]');

test('Öffnen, Pfeile, Enter und Escape', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await openQuick(page);
  // Ohne Begriff ein Sprungmenü; die Auswahl läuft um und steht für Screenreader am Feld
  await expect(selected(page)).toHaveCount(1);
  const first = await selected(page).getAttribute('id');
  await expect(input(page)).toHaveAttribute('aria-activedescendant', first!);
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).not.toHaveAttribute('id', first!);
  await page.keyboard.press('ArrowUp');
  await expect(selected(page)).toHaveAttribute('id', first!);

  // Tab bleibt im Fenster
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('quick-search-close')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(input(page)).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('quick-search')).toHaveCount(0);

  // Schnell getippt und sofort Enter: der Treffer zum ganzen Begriff
  await openQuick(page);
  await page.keyboard.type('Tom Trainer');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/members\//);
  await expect(page.getByText('Tom Trainer').first()).toBeVisible();

  await openQuick(page);
  await page.keyboard.type('Schwimmtraining');
  await expect(page.getByTestId('quick-section-event')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/events\//);
  await ctx.close();
});

test('Alle Treffer öffnet die Seite „Suche“', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await openQuick(page);
  await page.keyboard.type('zzqxgibtesnicht');
  await expect(page.getByTestId('quick-search-none')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/search\?q=zzqxgibtesnicht/);
  await expect(page.getByTestId('search-input')).toHaveValue('zzqxgibtesnicht');
  await ctx.close();
});

test('Chatfeld: Text bleibt, Fokus kommt zurück', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await page.getByTestId('nav-chats').click();
  await page.getByTestId('chats-list').locator('[data-testid^="chat-"]').first().click();
  const field = page.locator('textarea').first();
  await field.fill('Angefangener Satz');
  await openQuick(page);
  await page.keyboard.type('kal');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('quick-search')).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Angefangener Satz');
  // Nochmals drücken schließt auch
  await openQuick(page);
  await shortcut(page);
  await expect(page.getByTestId('quick-search')).toHaveCount(0);
  await expect(field).toBeFocused();
  await ctx.close();
});

test('Kalendertasten ruhen hinter dem Fenster und gehen danach wieder', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await page.goto('/calendar');
  await page.getByTestId('mode-week').click();
  const title = page.getByTestId('week-title');
  const before = await title.innerText();
  await openQuick(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('t');
  // Auch vom Knopf „Schließen“ aus
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowRight');
  await expect(title).toHaveText(before);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('quick-search')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(title).not.toHaveText(before);
  await ctx.close();
});

test('Verwaltung nur für Vereins-Admins', async ({ browser }) => {
  const ada = await openApp(browser, 'ada', DESKTOP);
  await openQuick(ada.page);
  await ada.page.keyboard.type('Protokoll');
  await expect(ada.page.getByTestId('quick-hit-admin-audit')).toBeVisible();
  await ada.page.getByTestId('quick-hit-admin-audit').click();
  await expect(ada.page).toHaveURL(/\/admin\/audit-log/);
  await ada.ctx.close();

  const mia = await openApp(browser, 'mia', DESKTOP);
  for (const word of ['Protokoll', 'Verwaltung']) {
    await openQuick(mia.page);
    await mia.page.keyboard.type(word);
    await expect(mia.page.getByTestId('quick-search-all')).toBeVisible();
    await expect(mia.page.getByTestId('quick-search-status')).not.toHaveText('sucht …');
    await expect(mia.page.getByTestId('quick-section-admin')).toHaveCount(0);
    await mia.page.keyboard.press('Escape');
    await expect(mia.page.getByTestId('quick-search')).toHaveCount(0);
  }
  await mia.ctx.close();
});

test('offline: Treffer vom Gerät', async ({ browser }) => {
  const { ctx, page, setOffline } = await openApp(browser, 'mia', DESKTOP, true);
  setOffline!(true);
  await expect(page.getByTestId('offline-banner')).toBeVisible({ timeout: 60_000 });
  await openQuick(page);
  await page.keyboard.type('Schwimmtraining');
  await expect(page.getByTestId('quick-section-event')).toBeVisible();
  await expect(page.getByTestId('quick-section-server')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await ctx.close();
});

test('Knopf im Kopf öffnet und bekommt den Fokus zurück', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  const button = page.getByTestId('quick-search-open').first();
  await button.click();
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await ctx.close();
});

const memberId = async (email: string) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]))[0].id;

test('Texte blockierter Personen und selbst gemeldete Nachrichten zugeklappt, auch auf der Seite „Suche“', async ({ browser }) => {
  const [mia, tom, ole] = [await memberId(PERSONAS.mia), await memberId(PERSONAS.tom), await memberId(PERSONAS.ole)];
  const word = `Klappwort${Date.now().toString(36)}`;
  // Je einmal auf dem Gerät und nur beim Server, von Tom (blockiert) und von Ole (gemeldet)
  const rows = await ownerSql<{ id: string }>(
    `INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
     SELECT gen_random_uuid(), c.id, a.author, $3 || ' geheim', now() - a.age * interval '1 day', a.age < 30
       FROM (VALUES ($1::uuid, 1), ($1::uuid, 200), ($2::uuid, 2), ($2::uuid, 201)) a(author, age)
       CROSS JOIN LATERAL (SELECT c.id FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id
                            WHERE p.member_id = $4 AND c.kind = 'channel' ORDER BY c.id LIMIT 1) c
     RETURNING id`,
    [tom, ole, word, mia],
  );
  const ids = rows.map((r) => r.id);
  await ownerSql('INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (gen_random_uuid(), $1, $2)', [mia, tom]);
  await ownerSql(
    `INSERT INTO report (id, reporter_id, target_type, target_id, reason, scope)
     SELECT gen_random_uuid(), $1, 'message', id, 'other', 'club' FROM message WHERE id = ANY($2) AND author_id = $3`,
    [mia, ids, ole],
  );
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  try {
    await openQuick(page);
    await page.keyboard.type(word);
    const list = page.getByTestId('quick-search-list');
    await expect(page.getByTestId('quick-section-message').getByRole('option')).toHaveCount(2, { timeout: 60_000 });
    await expect(page.getByTestId('quick-section-server').getByRole('option')).toHaveCount(2, { timeout: 30_000 });
    await expect(list.getByRole('option', { name: 'Nachricht einer blockierten Person', exact: true })).toHaveCount(2);
    await expect(list.getByRole('option', { name: 'Von dir gemeldete Nachricht', exact: true })).toHaveCount(2);
    await expect(list).not.toContainText('geheim');
    await page.keyboard.press('Escape');

    await page.goto(`/search?q=${word}`);
    await expect(page.locator('[data-testid="search-local"], [data-testid="search-server"]').getByTestId('search-hit-blocked')).toHaveCount(4, { timeout: 60_000 });
    await expect(page.locator('body')).not.toContainText('geheim');
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM report WHERE target_id = ANY($1)', [ids]);
    await ownerSql('DELETE FROM member_block WHERE member_id = $1 AND blocked_member_id = $2', [mia, tom]);
    await ownerSql('DELETE FROM message WHERE id = ANY($1)', [ids]);
  }
});

test('Modul „Neuigkeiten“ aus: keine Neuigkeiten in Schnellsuche und Suche', async ({ browser }) => {
  const word = `Modulwort${Date.now().toString(36)}`;
  const [{ id }] = await ownerSql<{ id: string }>(
    `INSERT INTO news_post (id, title, body, audience, published, published_at, author_id) VALUES (gen_random_uuid(), $1, 'Fiktiver Text', 'club', true, now(), $2) RETURNING id`,
    [word, await memberId(PERSONAS.tom)],
  );
  // Die Zeile gibt es nur, wenn schon einmal ein Modul geschaltet wurde
  const setModule = (on: boolean) =>
    ownerSql(
      `INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'modules', jsonb_build_object('news', $1::boolean))
       ON CONFLICT (key) DO UPDATE SET value = club_setting.value || EXCLUDED.value, updated_at = now()`,
      [on],
    );
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  try {
    await openQuick(page);
    await page.keyboard.type(word);
    const hit = page.getByTestId(`quick-hit-news-${id}`);
    await expect(hit).toBeVisible({ timeout: 60_000 });
    await setModule(false);
    await expect(hit).toHaveCount(0, { timeout: 30_000 });
    await page.keyboard.press('Escape');
    await page.goto(`/search?q=${word}`);
    await expect(page.getByTestId('search-input')).toHaveValue(word);
    await page.waitForTimeout(3000);
    await expect(page.getByTestId('search-hit-news').or(page.getByTestId('search-hit'))).toHaveCount(0);
  } finally {
    await setModule(true);
    await ctx.close();
    await ownerSql('DELETE FROM news_post WHERE id = $1', [id]);
  }
});

test('„Plugins“ im Profil: nur mit eingeschaltetem Modul zu finden', async ({ browser }) => {
  const before = await ownerSql<{ value: Record<string, boolean> }>(`SELECT value FROM club_setting WHERE key = 'modules'`);
  const setModule = (on: boolean) =>
    ownerSql(
      `INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'modules', jsonb_build_object('integrations', $1::boolean))
       ON CONFLICT (key) DO UPDATE SET value = club_setting.value || EXCLUDED.value, updated_at = now()`,
      [on],
    );
  await setModule(true);
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  try {
    await openQuick(page);
    await page.keyboard.type('Plugins');
    const hit = page.getByTestId('quick-hit-page-plugins');
    await expect(hit).toBeVisible({ timeout: 30_000 });
    await setModule(false);
    await expect(hit).toHaveCount(0, { timeout: 30_000 });
    await setModule(true);
    await hit.click({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/profile\/plugins/);
    await expect(page.getByTestId('plugins-page')).toBeVisible();
  } finally {
    if (before.length) await ownerSql(`UPDATE club_setting SET value = $1::jsonb, updated_at = now() WHERE key = 'modules'`, [JSON.stringify(before[0].value)]);
    else await ownerSql(`DELETE FROM club_setting WHERE key = 'modules'`);
    await ctx.close();
  }
});

test('Fehler der Serversuche: ein Hinweis statt „Nichts gefunden“', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await page.route('**/api/v1/search?**', (r) => r.fulfill({ status: 500, contentType: 'application/problem+json', body: '{"code":"internal"}' }));
  await openQuick(page);
  await page.keyboard.type('zzqxgibtesnicht');
  await expect(page.getByTestId('quick-search-failed')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('quick-search-none')).toHaveCount(0);
  await expect(page.getByTestId('quick-search-status')).not.toHaveText('Nichts gefunden');
  // Treffer vom Gerät bleiben, der Hinweis auch
  await input(page).fill('Schwimmtraining');
  await expect(page.getByTestId('quick-section-event')).toBeVisible();
  await expect(page.getByTestId('quick-search-failed')).toBeVisible({ timeout: 30_000 });
  await ctx.close();
});

test('Niedriges Fenster: Die Seitenleiste scrollt, „Abmelden“ bleibt sichtbar', async ({ browser }) => {
  // Mindestgröße der Desktop-App (900 × 600)
  const { ctx, page } = await openApp(browser, 'mia', { width: 900, height: 600 });
  await expect(page.getByTestId('logout')).toBeInViewport({ ratio: 1 });
  const nav = page.getByTestId('nav-scroll');
  expect(await nav.evaluate((e) => e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY)).toBe('auto');
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  // Die Woche steht hier in zwei Reihen, sonst ragte „Antworten“ aus den Karten
  await page.getByTestId('nav-kalender').click();
  await page.getByTestId('mode-week').click();
  await expect(page.locator('[data-testid^="week-item-"]').first()).toBeVisible();
  const cols = page.locator('[data-testid^="week-col-"]');
  expect((await cols.nth(4).boundingBox())!.y).toBeGreaterThan((await cols.nth(3).boundingBox())!.y);
  expect(await page.locator('[data-testid^="week-item-"]').evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth).length)).toBe(0);
  await ctx.close();
});
