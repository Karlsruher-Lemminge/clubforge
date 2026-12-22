import { expect, type Page, test } from '@playwright/test';

import { openApp } from './helpers';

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
  await expect(page).toHaveURL(/\/verzeichnis\//);
  await expect(page.getByText('Tom Trainer').first()).toBeVisible();

  await openQuick(page);
  await page.keyboard.type('Schwimmtraining');
  await expect(page.getByTestId('quick-section-event')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/termin\//);
  await ctx.close();
});

test('Alle Treffer öffnet die Seite „Suche“', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await openQuick(page);
  await page.keyboard.type('zzqxgibtesnicht');
  await expect(page.getByTestId('quick-search-none')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/suche\?q=zzqxgibtesnicht/);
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
  await page.goto('/kalender');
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
  await expect(ada.page).toHaveURL(/\/admin\/protokoll/);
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
