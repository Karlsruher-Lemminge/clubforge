import { expect, test } from '@playwright/test';

import { login } from './helpers';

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
  await expect(page.getByTestId('calendar')).toBeHidden();

  // ... und die Anmeldung als Tom klappt
  await login(page, 'tom');
  const tomId = ((await (await page.request.get('/api/v1/auth/token')).json()) as { member_id: string }).member_id;
  expect(tomId).not.toBe(miaId);
  await ctx.close();
});
