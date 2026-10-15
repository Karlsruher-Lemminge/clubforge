import { expect, test } from '@playwright/test';

import { openApp, ownerSql, PERSONAS } from './helpers';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

const MIA = `(SELECT id FROM member WHERE email = '${PERSONAS.mia}')`;
const NOTE = 'Ich ziehe um (E2E 30)';

async function cleanup() {
  await ownerSql(`DELETE FROM deletion_request WHERE member_id = ${MIA}`);
  await ownerSql(`DELETE FROM export_job WHERE member_id = ${MIA}`);
  await ownerSql(`DELETE FROM notification WHERE target_url IN ('/admin/loeschanfragen', '/profil/daten')`);
  await ownerSql(`DELETE FROM notification_delivery WHERE target_url IN ('/admin/loeschanfragen', '/profil/daten')`);
}

// Store-Vorgabe „Konto löschen in der App“ (SPEC-v2 § 3.7) und Datenexport (SPEC.md § 10.5): Mia stellt über das Profil
// eine Löschanfrage mit dem Wunsch, auch ihre Nachrichten-Inhalte zu löschen, und lädt ihren Export herunter. Ada sieht
// die Anfrage unter den Löschanfragen und markiert sie als erledigt. Anonymisiert wird dabei nichts.
test('Datenschutz: Die Anmeldeseite verlinkt die Datenschutzseite, auch beim ersten Besuch', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('login-privacy')).toBeVisible();
  const res = await page.request.get('/datenschutz');
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain('Deine Rechte');
});

test('Datenschutz: Mia stellt eine Löschanfrage und lädt ihren Export, Ada erledigt die Anfrage', async ({ browser }) => {
  await cleanup();
  try {
    const mia = await openApp(browser, 'mia', { width: 1280, height: 900 });
    await mia.page.goto('/profil');
    await mia.page.getByTestId('profile-delete-open').click();
    await expect(mia.page.getByTestId('delete-request-form')).toBeVisible();
    await mia.page.getByTestId('delete-erase').click();
    await mia.page.getByTestId('delete-note').fill(NOTE);
    await mia.page.getByTestId('delete-send').click();
    await expect(mia.page.getByTestId('delete-request-status')).toContainText('offen');
    await expect(mia.page.getByTestId('delete-request-status')).toContainText('Inhalte deiner Nachrichten');

    await mia.page.goto('/profil');
    await mia.page.getByTestId('profile-export-open').click();
    await mia.page.getByTestId('export-start').click();
    const download = mia.page.waitForEvent('download', { timeout: 90_000 });
    await mia.page.getByTestId('export-download').click({ timeout: 90_000 });
    expect((await download).suggestedFilename()).toMatch(/^datenexport-\d{4}-\d{2}-\d{2}\.zip$/);
    await mia.ctx.close();

    const ada = await openApp(browser, 'ada', { width: 1280, height: 900 });
    // über die Verwaltung (Zeile mit der Zahl offener Anfragen); der Rücksprung führt dorthin zurück
    await ada.page.goto('/admin');
    await expect(ada.page.getByTestId('admin-deletions')).toContainText(/\d+ offen/);
    await ada.page.getByTestId('admin-deletions').click();
    const card = ada.page.getByTestId('deletion-list').locator('[data-testid^="deletion-request-"]').filter({ hasText: NOTE });
    await expect(card).toContainText('auch Nachrichten-Inhalte löschen');
    await expect(card).toContainText('noch Mitglied');
    await card.getByTestId('deletion-note').fill('Austritt eingetragen');
    await card.getByTestId('deletion-done').click();
    await expect(ada.page.getByTestId('deletion-list').getByText(NOTE)).toHaveCount(0);
    await ada.page.getByTestId('deletion-filter-all').click();
    await expect(ada.page.getByTestId('deletion-list')).toContainText('Austritt eingetragen');
    await ada.ctx.close();
  } finally {
    await cleanup();
  }
});
