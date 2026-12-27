/**
 * Bildschirmfotos der App für die Durchsicht (nicht Teil der Suite). Persona mia, 390×844 hell und dunkel sowie
 * 1440×900 hell, Ablage `reports/screens/`. Läuft gegen den echten Stack:
 *   docker compose --profile tools run --rm -T e2e npx playwright test -c tools/screens.config.ts
 */
import { expect, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { authFile, synced, viaClub } from '../tests/helpers';

const OUT = path.resolve('reports/screens');
const VARIANTS = [
  { name: '390-hell', width: 390, height: 844, scheme: 'light' as const },
  { name: '390-dunkel', width: 390, height: 844, scheme: 'dark' as const },
  { name: '1440-hell', width: 1440, height: 900, scheme: 'light' as const },
];

/** Erste Test-ID, die zum Muster passt (die Zeilen tragen `prefix-<uuid>`). */
async function firstId(page: Page, prefix: string): Promise<string | null> {
  const ids = await page.locator(`[data-testid^="${prefix}"]`).evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  return ids.find((i) => new RegExp(`^${prefix}[0-9a-f]{8}-`).test(i)) ?? null;
}

for (const v of VARIANTS) {
  test(`Fotos ${v.name}`, async ({ browser }) => {
    fs.mkdirSync(OUT, { recursive: true });
    const ctx = await browser.newContext({
      storageState: authFile('mia'),
      ignoreHTTPSErrors: true,
      locale: 'de-DE',
      timezoneId: 'Europe/Berlin',
      viewport: { width: v.width, height: v.height },
      colorScheme: v.scheme,
      deviceScaleFactor: 2,
      baseURL: process.env.CF_BASE_URL,
    });
    const page = await ctx.newPage();
    const shot = async (name: string) => {
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(OUT, `${name}-${v.name}.png`) });
    };
    const nav = (id: string) => page.getByTestId(id).click();

    await page.goto('/');
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await synced(page);
    await shot('01-heute');
    await nav('nav-kalender');
    await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await synced(page);
    await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible({ timeout: 60_000 });
    await shot('01b-kalender');

    const occ = await firstId(page, 'occ-');
    if (occ) {
      await page.getByTestId(occ).click();
      await expect(page.getByTestId('occurrence')).toBeVisible();
      await shot('02-termin');
      await nav('nav-kalender');
    }

    await nav('nav-chats');
    await expect(page.getByTestId('chats')).toBeVisible();
    await shot('03-chats');
    const chat = await firstId(page, 'chat-');
    if (chat) {
      await page.getByTestId(chat).click();
      await expect(page.getByTestId('conversation-page')).toBeVisible();
      await shot('04-unterhaltung');
      const menu = page.getByTestId('chat-menu').or(page.getByTestId('rudel-menu')).first();
      if (await menu.isVisible().catch(() => false)) {
        await menu.click();
        await shot('04b-unterhaltung-menue');
      }
    }

    await viaClub(page, 'nav-rudel');
    await expect(page.getByTestId('rudel-list')).toBeVisible();
    await shot('05-rudel');
    const rudel = await firstId(page, 'rudel-');
    if (rudel) {
      await page.getByTestId(rudel).click();
      await expect(page.getByTestId('rudel-page')).toBeVisible();
      await shot('06-rudel-seite');
      await page.getByTestId('tab-themen').click();
      await shot('06b-rudel-themen');
      await page.getByTestId('tab-mitglieder').click();
      await shot('06c-rudel-mitglieder');
      await page.getByTestId('tab-info').click();
      await shot('06d-rudel-infos');
    }

    await viaClub(page, 'nav-verzeichnis');
    await expect(page.getByTestId('directory')).toBeVisible();
    await expect(page.locator('[data-testid^="dir-member-"]').first()).toBeVisible({ timeout: 30_000 });
    await shot('07-mitglieder');
    const member = await firstId(page, 'dir-member-');
    if (member) {
      await page.getByTestId(member).click();
      await expect(page.getByTestId('member-profile')).toBeVisible();
      await shot('07b-mitglied-profil');
    }

    await nav('nav-profil');
    await expect(page.getByTestId('profile')).toBeVisible();
    await shot('08-profil');
    await page.getByTestId('profile-edit-open').click();
    await expect(page.getByTestId('profile-edit')).toBeVisible();
    await shot('09-profil-bearbeiten');
    await nav('nav-profil');
    await page.getByTestId('profile-notifications-open').click();
    await expect(page.getByTestId('notification-settings-page')).toBeVisible();
    await shot('09b-benachrichtigungen-einstellungen');

    await nav('nav-glocke');
    await expect(page.getByTestId('bell')).toBeVisible();
    await shot('10-glocke');

    await nav('nav-suche');
    await page.getByTestId('search-input').fill('Schwimm');
    await page.waitForTimeout(1500);
    await shot('11-suche');

    // Formulare
    await nav('nav-chats');
    await page.getByTestId('chat-new').click();
    await expect(page.getByTestId('chat-new-direct').or(page.getByTestId('chat-new-page')).first()).toBeVisible();
    if (await page.getByTestId('chat-new-direct').isVisible()) await page.getByTestId('chat-new-direct').click();
    await expect(page.getByTestId('chat-new-page')).toBeVisible();
    await shot('12-chat-neu');
    await nav('nav-kalender');
    if (await page.getByTestId('event-new-btn').isVisible().catch(() => false)) {
      await page.getByTestId('event-new-btn').click();
      await expect(page.getByTestId('event-form')).toBeVisible();
      await shot('13-termin-neu');
    }
    await viaClub(page, 'nav-rudel');
    if (await page.getByTestId('rudel-create').isVisible().catch(() => false)) {
      await page.getByTestId('rudel-create').click();
      await expect(page.getByTestId('rudel-form')).toBeVisible();
      await shot('14-rudel-neu');
    }
    await ctx.close();

    // Login ohne Sitzung
    const anon = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', viewport: { width: v.width, height: v.height }, colorScheme: v.scheme, deviceScaleFactor: 2, baseURL: process.env.CF_BASE_URL });
    const lp = await anon.newPage();
    await lp.goto('/');
    await expect(lp.getByTestId('login')).toBeVisible({ timeout: 60_000 });
    await lp.waitForTimeout(800);
    await lp.screenshot({ path: path.join(OUT, `00-login-${v.name}.png`) });
    await anon.close();
  });
}
