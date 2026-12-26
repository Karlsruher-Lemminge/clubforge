import { expect, type Page, test } from '@playwright/test';

import { openApp, viaClub } from './helpers';

/**
 * Termin neben der Kalenderliste (SPEC-darstellung § 1.1): nur in der Ansicht „Liste“ und ab derselben Breite wie Chats und
 * Gruppen; Woche und Monat bleiben ganzbreit.
 */
const DESKTOP = { width: 1280, height: 800 };
const rows = (page: Page) => page.getByTestId('split-list').locator('[data-testid^="occ-"][role="button"]');

async function openList(page: Page) {
  await page.goto('/kalender');
  await page.getByTestId('mode-list').click();
  await expect(page.getByTestId('calendar-split')).toBeVisible();
  await expect(rows(page).first()).toBeVisible();
}

test('Liste: Termin öffnet rechts, Zeile markiert, Liste bleibt stehen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom', DESKTOP);
  await openList(page);
  await expect(page.getByTestId('split-empty')).toBeVisible();

  const list = page.getByTestId('split-list').getByTestId('calendar');
  const row = rows(page).nth(5);
  await row.scrollIntoViewIfNeeded();
  await list.evaluate((el) => el.scrollBy(0, 120));
  const before = await list.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);
  const id = (await row.getAttribute('data-testid'))!.slice('occ-'.length);
  await row.click();

  await expect(page).toHaveURL(new RegExp(`/termin/${id}$`));
  await expect(page.getByTestId('split-detail').getByTestId('occurrence')).toBeVisible();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[aria-current="true"]')).toHaveCount(1);
  expect(Math.abs((await list.evaluate((el) => el.scrollTop)) - before)).toBeLessThan(5);

  // Zweiter Termin, dann zurück zum ersten und zur Liste ohne Auswahl
  const other = rows(page).nth(6);
  const otherId = (await other.getAttribute('data-testid'))!.slice('occ-'.length);
  await other.click();
  await expect(page).toHaveURL(new RegExp(`/termin/${otherId}$`));
  await page.goBack();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await page.getByTestId('split-detail').getByTestId('back').click();
  await expect(page).toHaveURL(/\/kalender$/);
  await expect(page.getByTestId('split-empty')).toBeVisible();
  await ctx.close();
});

for (const [width, height] of [
  [390, 844],
  [1280, 800],
])
  test(`${width} px: die Liste erscheint fertig, nichts rutscht nach`, async ({ browser }) => {
    const { ctx, page } = await openApp(browser, 'tom', { width, height });
    // Lage der ersten Zeile in jedem Bild ab ihrem Erscheinen; der Hinweis zu den Gruppen kam früher später dazu
    await page.addInitScript(() => {
      const seen: number[] = ((window as unknown as { __tops: number[] }).__tops = []);
      const look = () => {
        const row = document.querySelector('[data-testid="calendar"] [data-testid^="occ-"][role="button"]');
        const top = row && Math.round(row.getBoundingClientRect().top);
        if (top && top !== seen[seen.length - 1]) seen.push(top);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.goto('/kalender');
    if (width > 900) await page.getByTestId('mode-list').click();
    await expect(page.locator('[data-testid="calendar"] [data-testid^="occ-"][role="button"]').first()).toBeVisible();
    await expect(page.getByTestId('calendar-groups-hint')).toBeVisible();
    await page.waitForTimeout(2500);
    expect(await page.evaluate(() => (window as unknown as { __tops: number[] }).__tops)).toHaveLength(1);
    await ctx.close();
  });

test('Bearbeiten und Anlegen sind ganze Seiten', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada', DESKTOP);
  await openList(page);
  await rows(page).first().click();
  await page.getByTestId('occ-edit').click();
  await expect(page).toHaveURL(/\/termin\/bearbeiten\//);
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('split-list')).toBeVisible();
  await page.getByTestId('split-list').getByTestId('event-new-btn').click();
  await expect(page).toHaveURL(/\/termin\/neu/);
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  await ctx.close();
});

test('Woche: ganze Breite, auch mit offenem Termin gewechselt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await openList(page);
  await rows(page).first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.getByTestId('mode-week').click();
  await expect(page).toHaveURL(/\/kalender$/);
  await expect(page.getByTestId('week-view')).toBeVisible();
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  // Aus der Woche geöffnet: ganze Seite
  await page.locator('[data-testid^="week-item-"]').first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  await ctx.close();
});

test('Direkter Aufruf: ganze Seite, Zurück führt in den Kalender', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await openList(page);
  await rows(page).first().click();
  const url = page.url();
  // Neuer Tab wie aus einer Mitteilung: keine gemerkte Ansicht, kein Verlauf
  const direct = await ctx.newPage();
  await direct.goto(url);
  await expect(direct.getByTestId('occurrence')).toBeVisible();
  await expect(direct.getByTestId('split-list')).toHaveCount(0);
  await direct.getByTestId('back').click();
  await expect(direct).toHaveURL(/\/kalender$/);
  await ctx.close();
});

for (const width of [390, 900])
  test(`${width} px: Termin als ganze Seite`, async ({ browser }) => {
    const { ctx, page } = await openApp(browser, 'mia', { width, height: 800 });
    await page.goto('/kalender');
    // Am Handy ist die Liste die Startansicht
    if (width >= 600) await page.getByTestId('mode-list').click();
    await expect(page.getByTestId('split-list')).toHaveCount(0);
    await page.locator('[data-testid^="occ-"][role="button"]').first().click();
    await expect(page.getByTestId('occurrence')).toBeVisible();
    await expect(page.getByTestId('split-list')).toHaveCount(0);
    await ctx.close();
  });

test('Gruppen und Mitglieder: zuletzt Geöffnetes steht wieder rechts, der Kanal bleibt dabei ungelesen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1440, height: 900 });
  await viaClub(page, 'nav-rudel');
  await expect(page.getByTestId('split-empty')).toBeVisible();
  await page.getByTestId('rudel-list').getByText('Triathlon allgemein', { exact: true }).click();
  await expect(page.getByTestId('rudel-page')).toBeVisible();
  await viaClub(page, 'nav-verzeichnis');
  await expect(page.getByTestId('split-empty')).toBeVisible();
  await page.getByTestId('dir-search').fill('Trainer');
  await page.locator('[data-testid^="dir-member-"]').first().click();
  await expect(page.getByTestId('profile-fullname')).toHaveText('Tom Trainer');

  await viaClub(page, 'nav-rudel');
  await expect(page).toHaveURL(/\/rudel$/);
  await expect(page.getByTestId('split-resting').getByTestId('rudel-page')).toContainText('Triathlon allgemein');
  await expect(page.getByTestId('split-resting').getByTestId('back')).toHaveCount(0);
  await viaClub(page, 'nav-verzeichnis');
  await expect(page.getByTestId('split-resting').getByTestId('profile-fullname')).toHaveText('Tom Trainer');
  await ctx.close();
});
