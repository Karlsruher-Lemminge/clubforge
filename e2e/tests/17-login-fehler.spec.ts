import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

/** Fehler beim Web-Login zeigen eine verständliche Seite statt rohem JSON (Callback leitet auf /anmelden?fehler=<code>). */

test('Callback mit falschem state: verständliche Seite mit „Erneut anmelden“', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', baseURL: process.env.CF_BASE_URL });
  const page = await ctx.newPage();
  await page.goto('/api/v1/auth/callback?code=x&state=y');
  await expect(page).toHaveURL(/\/anmelden\?fehler=invalid_state$/);
  await expect(page.getByTestId('login-error')).toContainText('abgelaufen');
  await expect(page.getByTestId('login-error')).toContainText('neu');
  // darunter wieder die Anmeldewege
  await expect(page.getByTestId('login-zitadel')).toBeVisible();
  await expect(page.getByTestId('login-email')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('problem+json');
  await ctx.close();
});

test('Abbruch in Zitadel und unbekannter Code: nur der Code in der URL, passende Meldung', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', baseURL: process.env.CF_BASE_URL });
  const page = await ctx.newPage();
  await page.goto('/api/v1/auth/callback?error=access_denied&error_description=Freitext');
  await expect(page).toHaveURL(/\/anmelden\?fehler=oidc_error$/);
  await expect(page.getByTestId('login-error')).toContainText('abgebrochen');

  await page.goto('/anmelden?fehler=not_member');
  await expect(page.getByTestId('login-error')).toContainText('Mitgliederverwaltung');
  await page.goto('/anmelden?fehler=irgendwas');
  await expect(page.getByTestId('login-error')).toContainText('nicht geklappt');
  await ctx.close();
});

test('Unbekannter Kalender-Feed: Klartext mit Status 404', async ({ request }) => {
  const r = await request.get('/api/v1/ical/gibt-es-nicht.ics', { ignoreHTTPSErrors: true });
  expect(r.status()).toBe(404);
  expect(r.headers()['content-type']).toContain('text/plain');
  expect(await r.text()).toContain('Kalender-Abo');
});

test('Unbekannte Adresse: Hinweis und Weg zurück statt der Fehlerseite von Expo Router', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await page.goto('/gibt-es-nicht/42');
  await expect(page.getByTestId('not-found')).toContainText('Diesen Link gibt es nicht mehr', { timeout: 60_000 });
  await page.getByTestId('not-found-home').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await ctx.close();
});
