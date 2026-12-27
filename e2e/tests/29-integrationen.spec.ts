import { expect, test } from '@playwright/test';

import { gotoHome, openApp, viaClub } from './helpers';

test('Integrationen: Ada legt ein Dienstkonto an, das Konto schreibt per API eine Karte, Mia sieht sie auf der Startseite', async ({ browser }) => {
  const a = await openApp(browser, 'ada');
  const b = await openApp(browser, 'mia');
  const stamp = Date.now();
  const name = `E2E Hallenbelegung ${stamp}`;
  const ns = `e2e-${stamp}`;
  const title = `Hallenbelegung ${stamp}`;

  // Ada: Verein › Integrationen; Konto mit Schreibrecht für den Namespace anlegen, Token einmal anzeigen lassen
  await viaClub(a.page, 'club-admin');
  await a.page.getByTestId('admin-integrations').click();
  await expect(a.page.getByTestId('integrations-panel')).toBeVisible();
  await a.page.getByTestId('integration-add').click();
  await a.page.getByTestId('integration-name').fill(name);
  await a.page.getByTestId('integration-scope-ns').fill(ns);
  await a.page.getByTestId('integration-scope-ns-add').click();
  await expect(a.page.getByTestId(`integration-scope-ext:write:${ns}`)).toBeVisible();
  await a.page.getByTestId('integration-create').click();
  const account = a.page.locator('[data-testid^="account-"]', { hasText: name }).first();
  await expect(account).toContainText(`ext:write:${ns}`);
  await account.locator('[data-testid^="token-create-"]').click();
  const token = (await a.page.getByTestId('token-value').innerText()).trim();
  expect(token).toMatch(/^cfi_/);

  // Das Dienstkonto schreibt eine Karte an den Verein (wie das Beispiel in docs/beispiele/)
  const api = (method: 'put' | 'get', path: string, data?: unknown) =>
    a.page.request[method](`/api/v1/integration${path}`, { headers: { Authorization: `Bearer ${token}` }, data });
  expect((await api('get', '/me')).status()).toBe(200);
  const card = {
    owner_type: 'club',
    data: {
      v: 1,
      title,
      text: '**Halle 1** ist heute ab 18 Uhr frei.',
      metrics: [{ label: 'Freie Hallen', value: '2' }],
      items: [{ label: 'Halle 2', value: 'Schwimmen bis 20 Uhr' }],
      button: { label: 'Ich komme', action: 'join' },
    },
  };
  const put = await api('put', `/ext/${ns}/ui.card/heute`, card);
  expect(put.status(), await put.text()).toBe(200);
  // Unbekannte Felder lehnt der Server ab
  expect((await api('put', `/ext/${ns}/ui.card/kaputt`, { owner_type: 'club', data: { v: 1, title: 'x', script: 'alert(1)' } })).status()).toBe(422);

  await gotoHome(b.page);
  // Mia: Karte per Sync auf der Startseite, mit Kennzahl und Knopf
  const shown = b.page.locator('[data-testid^="ext-card-"]', { hasText: title });
  await expect(shown).toBeVisible({ timeout: 60_000 });
  await expect(shown).toContainText('Freie Hallen');
  await expect(shown).toContainText(`Integration „${name}“`); // Name des Dienstkontos, nicht der Namespace
  await shown.locator('[data-testid$="-button"]').click();
  await expect(shown.locator('[data-testid$="-button"]')).toHaveText('Gesendet');
  await expect(b.page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });

  // Aufräumen: Erweiterungsdaten des Namespace löschen (Karte verschwindet bei Mia), Konto löschen
  await a.page.reload();
  await expect(a.page.getByTestId(`namespace-${ns}`)).toContainText('1 Eintrag,');
  await a.page.getByTestId(`namespace-delete-${ns}`).click();
  await a.page.getByTestId(`namespace-delete-${ns}-confirm`).click();
  await expect(a.page.getByTestId(`namespace-${ns}`)).toHaveCount(0);
  await expect(shown).toHaveCount(0, { timeout: 60_000 });
  const acc = a.page.locator('[data-testid^="account-"]', { hasText: name }).first();
  await acc.locator('[data-testid^="account-delete-"]').first().click();
  await acc.locator('[data-testid$="-confirm"]').click();
  await expect(a.page.locator('[data-testid^="account-"]', { hasText: name })).toHaveCount(0);
  expect((await api('get', '/me')).status()).toBe(401);
  await a.ctx.close();
  await b.ctx.close();
});
