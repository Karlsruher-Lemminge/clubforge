import { expect, test } from '@playwright/test';

import { openApp, ownerSql } from './helpers';

/**
 * Farbschema mit Start (SPEC-darstellung F-DAR-02 AK4): Der Verein lässt wählen und startet dunkel. Wer nichts gewählt
 * hat, sieht dunkel, auch wenn das Gerät hell ist (Playwright meldet hell); eine eigene Wahl geht vor.
 */
const LIGHT_BG = 'rgb(244, 247, 250)';

test('Farbschema: Start dunkel für alle, eigene Wahl „Hell“ geht vor', async ({ browser }) => {
  const before = await ownerSql<{ value: unknown }>("SELECT value FROM club_setting WHERE key = 'brand'");
  const a = await openApp(browser, 'ada');
  const b = await openApp(browser, 'mia');
  try {
    await a.page.getByTestId('nav-profil').click();
    await a.page.getByTestId('profile-admin-open').click();
    await a.page.getByTestId('admin-verein').click();
    await a.page.getByTestId('brand-scheme-choice').click();
    await a.page.getByTestId('brand-scheme-default-dark').click();
    await a.page.getByTestId('brand-save').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Marke gespeichert.');

    await b.page.getByTestId('nav-profil').click();
    await b.page.getByTestId('profile-display-open').click();
    const club = b.page.getByTestId('display-scheme-club');
    await expect(club).toContainText('Wie der Verein (Dunkel)', { timeout: 60_000 });
    await expect(b.page.getByTestId('display-page')).not.toHaveCSS('background-color', LIGHT_BG);

    await b.page.getByTestId('display-scheme-light').click();
    await expect(b.page.getByTestId('display-page')).toHaveCSS('background-color', LIGHT_BG);
    await club.click();
    await expect(b.page.getByTestId('display-page')).not.toHaveCSS('background-color', LIGHT_BG);
  } finally {
    // Marke wie vorher (ohne eigenen Eintrag gilt der Startwert der Installation)
    if (before.length) await ownerSql("UPDATE club_setting SET value = $1, updated_at = now() WHERE key = 'brand'", [before[0].value]);
    else await ownerSql("DELETE FROM club_setting WHERE key = 'brand'");
    await a.ctx.close();
    await b.ctx.close();
  }
});
