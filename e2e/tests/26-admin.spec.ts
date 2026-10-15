import { expect, test } from '@playwright/test';

import { fixtureId, openApp, openOccurrence } from './helpers';

test('Admin: Begriff „Gruppe“ und Mitfahrten aus → Mitglied sieht den neuen Begriff und keine Mitfahrten', async ({ browser }) => {
  const a = await openApp(browser, 'ada');
  const b = await openApp(browser, 'mia');
  const id = await fixtureId(b.page, 'E2E Mitfahrt');
  await openOccurrence(b.page, id);
  await expect(b.page.getByTestId('rides')).toBeVisible({ timeout: 60_000 });
  await expect(b.page.getByTestId('nav-rudel')).toContainText('Rudel');

  // Ada: Profil › Verwaltung › Verein: „Gruppe“ statt „Rudel“
  await a.page.getByTestId('nav-profil').click();
  await a.page.getByTestId('profile-admin-open').click();
  await a.page.getByTestId('admin-verein').click();
  await a.page.getByTestId('term-group-one').fill('Gruppe');
  await a.page.getByTestId('term-group-other').fill('Gruppen');
  await a.page.getByTestId('term-group-gender-f').click();
  await a.page.getByTestId('terms-save').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Begriffe gespeichert.');

  // Module: Mitfahrten aus
  await a.page.goBack();
  await a.page.getByTestId('admin-module').click();
  await a.page.getByTestId('module-rides').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Ausgeschaltet.');

  // Mia bekommt beides per Sync, ohne neu zu laden
  await expect(b.page.getByTestId('nav-rudel')).toContainText('Gruppen', { timeout: 60_000 });
  await expect(b.page.getByTestId('rides')).toHaveCount(0, { timeout: 30_000 });

  // Aufräumen: Mitfahrten wieder an, Begriffe auf den Startwert
  await a.page.getByTestId('module-rides').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Eingeschaltet.');
  await a.page.goBack();
  await a.page.getByTestId('admin-verein').click();
  await a.page.getByTestId('terms-reset').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Begriffe zurückgesetzt.');
  await expect(b.page.getByTestId('rides')).toBeVisible({ timeout: 60_000 });
  await expect(b.page.getByTestId('nav-rudel')).toContainText('Rudel');

  // Protokoll (F-ADM-09): die Änderungen stehen mit Person und Zeit drin
  await a.page.goBack();
  await a.page.getByTestId('admin-audit').click();
  await a.page.getByTestId('audit-area-config').click();
  await expect(a.page.getByTestId('admin-audit').getByText('Einstellung zurückgesetzt').first()).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByTestId('admin-audit').getByText(/Ada/).first()).toBeVisible();

  // Suche neu indizieren: Auftrag an den Worker, die Seite zeigt den Stand
  await a.page.goBack();
  await a.page.getByTestId('admin-suche').click();
  await a.page.getByTestId('reindex-run').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Auftrag angenommen.');
  await expect(a.page.getByTestId('reindex-status')).toContainText('Zuletzt neu indiziert', { timeout: 30_000 });
  await a.ctx.close();
  await b.ctx.close();
});
