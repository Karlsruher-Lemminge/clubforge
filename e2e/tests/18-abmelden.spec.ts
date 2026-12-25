import { expect, test } from '@playwright/test';

import { gotoHome, login, swapSession } from './helpers';

/** „Abmelden“ beendet auch die SSO-Sitzung bei Zitadel: danach kommt man nicht ohne Passwort wieder hinein und kann die Person wechseln. */

test('Abmelden beendet die Zitadel-Sitzung, danach Anmelden als andere Person', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', baseURL: process.env.CF_BASE_URL });
  const page = await ctx.newPage();
  await login(page, 'mia');
  const miaId = ((await (await page.request.get('/api/v1/auth/token')).json()) as { member_id: string }).member_id;

  await page.getByTestId('nav-profil').click();
  await page.getByTestId('profile-logout').click();
  await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });

  // Nicht wieder still als Mia drin: Zitadel fragt erneut nach Loginname bzw. Kontowahl
  await page.getByTestId('login-zitadel').click();
  await expect(page.getByRole('textbox', { name: 'Loginname' }).or(page.getByText(/Konto|Account/i).first())).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('home')).toBeHidden();

  // ... und die Anmeldung als Tom klappt
  await login(page, 'tom');
  const tomId = ((await (await page.request.get('/api/v1/auth/token')).json()) as { member_id: string }).member_id;
  expect(tomId).not.toBe(miaId);
  await ctx.close();
});

test('Abmelden ohne Verbindung zum Server: bleibt abgemeldet, wird nachgeholt und beendet keine neue Anmeldung', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 1280, height: 800 }, baseURL: process.env.CF_BASE_URL });
  const page = await ctx.newPage();
  const session = async () => (await ctx.request.get('/api/v1/auth/token')).status();
  const logout = '**/api/v1/auth/logout';
  try {
    await login(page, 'mia');
    await gotoHome(page);
    await page.route(logout, (r) => r.abort());
    await page.getByTestId('logout').click();
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });
    // Das Cookie konnte nur der Server löschen: neu geladen und beim Zurückkehren in den Tab trotzdem nicht wieder angemeldet
    expect(await session()).toBe(200);
    await page.reload();
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(2000);
    await expect(page.getByTestId('login-zitadel')).toBeVisible();

    // Verbindung wieder da: der nächste Start holt das Abmelden nach
    await page.unroute(logout);
    await page.reload();
    await expect.poll(session, { timeout: 30_000 }).toBe(401);
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });

    // Noch einmal ohne Verbindung abgemeldet, dann neu angemeldet: Der Merker gilt der alten Sitzung, nicht der neuen
    await login(page, 'mia');
    await gotoHome(page);
    await page.route(logout, (r) => r.abort());
    await page.getByTestId('logout').click();
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });
    await page.unroute(logout);
    await swapSession(ctx, 'tom');
    for (let i = 0; i < 2; i++) {
      await page.goto('/');
      await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    }
    expect(await session()).toBe(200);
  } finally {
    await ctx.close();
  }
});

test('Abmelden geht auch, wenn die lokale Datenbank nicht mehr antwortet', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', baseURL: process.env.CF_BASE_URL });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    (window as unknown as { __CF_DEBUG: boolean }).__CF_DEBUG = true;
    // Nach dem Abmelden lädt die Seite neu, und dieser Start löscht schon: Die Vormerkung selbst ist dann nicht mehr zu sehen
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k.startsWith('cf-wipe.')) set.call(sessionStorage, 'e2e-wipe', k);
      set.call(this, k, v);
    };
  });
  try {
    await login(page, 'mia');
    await gotoHome(page);
    await page.evaluate(() => {
      const db = (window as unknown as { __cfdb: Record<string, unknown> }).__cfdb;
      const never = () => new Promise(() => undefined);
      for (const fn of ['getAll', 'get', 'getOptional', 'execute', 'readLock', 'writeLock', 'readTransaction', 'writeTransaction', 'getUploadQueueStats', 'disconnectAndClear', 'close']) db[fn] = never;
    });
    await page.getByTestId('nav-profil').click();
    // Nach der Frist kommt die Seite ohne die Daten; ob noch etwas zu senden ist, weiß dann niemand: Die App fragt nach
    await page.getByTestId('profile-logout').click({ timeout: 10_000 });
    await page.getByTestId('logout-discard').click({ timeout: 15_000 });
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });
    expect((await ctx.request.get('/api/v1/auth/token')).status()).toBe(401);

    // Das Löschen blieb liegen: Die Datei ist vorgemerkt, der nächste Start leert sie
    const marked = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('cf-wipe.')));
    expect(await page.evaluate(() => sessionStorage.getItem('e2e-wipe'))).toMatch(/^cf-wipe\./);
    await page.reload();
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });
    await expect.poll(marked, { timeout: 30_000 }).toEqual([]);

    // Dieselbe Person lädt neu; danach ist nichts mehr vorgemerkt
    await login(page, 'mia');
    await gotoHome(page);
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    expect(await marked()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
