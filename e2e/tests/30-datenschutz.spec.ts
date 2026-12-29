import { expect, test } from '@playwright/test';

import { openApp, ownerSql, PERSONAS } from './helpers';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

const MIA = `(SELECT id FROM member WHERE email = '${PERSONAS.mia}')`;
const NOTE = 'Ich ziehe um (E2E 30)';

async function cleanup() {
  await ownerSql(`DELETE FROM deletion_request WHERE member_id = ${MIA}`);
  await ownerSql(`DELETE FROM export_job WHERE member_id = ${MIA}`);
  await ownerSql(`DELETE FROM notification WHERE target_url IN ('/admin/deletion-requests', '/profile/data')`);
  await ownerSql(`DELETE FROM notification_delivery WHERE target_url IN ('/admin/deletion-requests', '/profile/data')`);
}

// Store-Vorgabe „Konto löschen in der App“ (SPEC-v2 § 3.7) und Datenexport (SPEC.md § 10.5): Mia stellt über das Profil
// eine Löschanfrage mit dem Wunsch, auch ihre Nachrichten-Inhalte zu löschen, und lädt ihren Export herunter. Ada sieht
// die Anfrage unter den Löschanfragen und markiert sie als erledigt. Anonymisiert wird dabei nichts.
test('Datenschutz: Die Anmeldeseite verlinkt die Datenschutzseite, auch beim ersten Besuch', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('login-privacy')).toBeVisible();
  const res = await page.request.get('/privacy');
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain('Deine Rechte');
});

test('Datenschutz: Mia stellt eine Löschanfrage und lädt ihren Export, Ada erledigt die Anfrage', async ({ browser }) => {
  await cleanup();
  try {
    const mia = await openApp(browser, 'mia', { width: 1280, height: 900 });
    await mia.page.goto('/profile');
    await mia.page.getByTestId('profile-delete-open').click();
    await expect(mia.page.getByTestId('delete-request-form')).toBeVisible();
    await mia.page.getByTestId('delete-erase').click();
    await mia.page.getByTestId('delete-note').fill(NOTE);
    await mia.page.getByTestId('delete-send').click();
    await expect(mia.page.getByTestId('delete-request-status')).toContainText('offen');
    await expect(mia.page.getByTestId('delete-request-status')).toContainText('Inhalte deiner Nachrichten');

    await mia.page.goto('/profile');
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

// Datenschutzseite aus der Verwaltung (SPEC-plattform § 4.2 „Identität“): Ada trägt Anschrift, Kontakt, Hosting und eine
// Ergänzung ein; die öffentliche Seite zeigt sie (die Ergänzung als Markdown-light, HTML escaped). Zurücksetzen führt
// zu den Startwerten der Installation.
test('Datenschutz: Ada pflegt die Angaben der Datenschutzseite in der Verwaltung', async ({ browser }) => {
  const ADDRESS = 'Beispielweg 30 (E2E)';
  try {
    const ada = await openApp(browser, 'ada', { width: 1280, height: 900 });
    await ada.page.goto('/admin');
    await ada.page.getByTestId('admin-datenschutz').click();
    await expect(ada.page.getByTestId('admin-legal')).toBeVisible();
    await ada.page.getByTestId('legal-address').fill(`Beispielverein e. V.\n${ADDRESS}\n12345 Beispielstadt`);
    await ada.page.getByTestId('legal-contact').fill('datenschutz@example.org');
    await ada.page.getByTestId('legal-hosting').fill('Beispiel-Hosting GmbH, Rechenzentrum in Deutschland');
    // nur https: mit http bleibt Speichern gesperrt
    await ada.page.getByTestId('legal-imprint-url').fill('http://verein.example.org/impressum');
    await expect(ada.page.getByTestId('legal-save')).toBeDisabled();
    await ada.page.getByTestId('legal-imprint-url').fill('');
    await ada.page.getByTestId('legal-text-body').fill('## Fotos\n\nWir **fotografieren** bei Terminen. <b>E2E</b>');
    await expect(ada.page.getByTestId('legal-preview')).toContainText('Wir fotografieren bei Terminen.');
    await ada.page.getByTestId('legal-save').click();
    await expect(ada.page.getByTestId('admin-done')).toHaveText('Angaben zum Datenschutz gespeichert.');

    const html = await (await ada.page.request.get('/privacy')).text();
    expect(html).toContain(`${ADDRESS}<br>`);
    expect(html).toContain('href="mailto:datenschutz@example.org"');
    expect(html).toContain('von Beispiel-Hosting GmbH, Rechenzentrum in Deutschland');
    expect(html).toContain('<strong>fotografieren</strong>');
    expect(html).toContain('&lt;b&gt;E2E&lt;/b&gt;');
    expect(html).not.toContain('<b>E2E</b>');

    await ada.page.getByTestId('legal-reset').click();
    await ada.page.getByTestId('legal-reset-confirm').click();
    await expect(ada.page.getByTestId('admin-done')).toHaveText('Angaben zum Datenschutz zurückgesetzt.');
    expect(await (await ada.page.request.get('/privacy')).text()).not.toContain(ADDRESS);
    await ada.ctx.close();
  } finally {
    await ownerSql(`DELETE FROM club_setting WHERE key = 'legal'`);
  }
});
