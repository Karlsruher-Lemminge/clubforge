import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp } from './helpers';

const manifest = (slug: string, version: string, scopes: string[]) => ({
  manifest: 1, id: slug, version, min_clubforge: '0.1.0', name: { de: `Kalender ${slug}` }, description: { de: 'Zeigt Wettkämpfe der Region' },
  publisher: { name: 'Beispielverein' }, identity: 'none', scopes,
  settings: [{ key: 'region', type: 'text', label: { de: 'Region' } }],
});

async function upload(page: Page, content: unknown) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('plugin-upload').click();
  await (await chooser).setFiles({ name: 'clubforge-plugin.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(content)) });
}

test('Plugins betreuen: Ada vergibt es, Tom aktualisiert, freigeben kann nur Ada', async ({ browser }) => {
  test.setTimeout(240_000);
  const slug = `e2e-b-${Date.now()}`;
  const ada = await openApp(browser, 'ada');
  await ada.page.goto('/admin/plugins');
  await expect(ada.page.getByTestId('plugins-panel')).toBeVisible({ timeout: 60_000 });
  await upload(ada.page, manifest(slug, '1.0.0', ['events:read']));
  const card = ada.page.getByTestId(`plugin-${slug}`);
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card.getByTestId(`plugin-pending-${slug}`)).toHaveCount(0);

  const tom = await openApp(browser, 'tom');
  await tom.page.goto('/club');
  await expect(tom.page.getByTestId('club-page')).toBeVisible();
  await expect(tom.page.getByTestId('club-plugins')).toHaveCount(0);

  await expect(ada.page.getByTestId('plugins-managers')).toBeVisible();
  // Ohne Betreuer steht dort, dass es nur Vereins-Admins dürfen
  if (!(await card.getByTestId(`plugin-managers-${slug}`).isVisible())) await card.getByTestId(`plugin-expand-${slug}`).click();
  const managers = card.getByTestId(`plugin-managers-${slug}`);
  await expect(managers).toContainText('Nur Vereins-Admins');
  await card.getByTestId(`plugin-managers-${slug}-toggle`).click();
  await card.getByTestId(`plugin-managers-${slug}-people`).fill('Tom');
  await card.getByTestId(`plugin-managers-${slug}-people-hit`).first().click();
  await expectLayout(ada.page, 'Plugin-Betreuer vergeben');
  await ada.page.screenshot({ path: 'reports/plugin-betreuer-vergeben.png', fullPage: true });
  await card.getByTestId(`plugin-managers-${slug}-save`).click();
  await expect(managers).toContainText('Betreuen dürfen es: Tom');

  // Tom kommt über „Verein“ hin und sieht nur dieses Plugin, ohne alles, was Vereins-Admins entscheiden
  const page = tom.page;
  await page.goto('/club');
  await page.getByTestId('second-later').click(); // wie Vereins-Admins mit Frist für den zweiten Schritt
  await page.getByTestId('club-plugins').click();
  const mine = page.getByTestId(`plugin-${slug}`);
  await expect(mine).toBeVisible();
  await expect(page.locator('[data-testid^="plugin-expand-"]')).toHaveCount(1);
  await expect(page.getByTestId('plugins-managers')).toHaveCount(0);
  await page.getByTestId(`plugin-expand-${slug}`).click();
  await expect(mine.getByTestId(`plugin-toggle-${slug}`)).toBeVisible();
  for (const id of ['remove', 'configure', 'public', 'managers']) await expect(mine.getByTestId(`plugin-${id}-${slug}`)).toHaveCount(0);
  await mine.getByTestId(`plugin-setting-${slug}-region`).fill('Nord');
  await mine.getByTestId(`plugin-settings-save-${slug}`).click();
  await expect(page.getByTestId('admin-done')).toBeVisible();

  // Am Rechner steht der Eintrag in der Seitenleiste, die der Verwaltung fehlt
  const phone = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId('nav-plugins')).toBeVisible();
  await expect(page.getByTestId('nav-admin')).toHaveCount(0);
  await expectLayout(page, 'Plugins betreuen am Rechner');
  await page.setViewportSize(phone);

  // Ohne neue Rechte sofort aktiv
  await upload(page, manifest(slug, '1.0.1', ['events:read']));
  await expect(mine).toContainText('1.0.1');
  await expect(mine.getByTestId(`plugin-waiting-${slug}`)).toHaveCount(0);
  await expectLayout(page, 'Plugins betreuen');

  // Eigenes Abschalten nimmt Tom zurück. Schaltet Ada ab, bleibt es für Tom aus, auch mit einer neuen Fassung
  const toggle = mine.getByTestId(`plugin-toggle-${slug}`);
  await toggle.click();
  await mine.getByTestId(`plugin-disable-confirm-${slug}`).click(); // ohne Kontobezug fragt die App nach
  await expect(toggle).toHaveText('Einschalten');
  await toggle.click();
  await expect(toggle).toHaveText('Abschalten');
  await ada.page.reload();
  const adaToggle = card.getByTestId(`plugin-toggle-${slug}`);
  if (!(await adaToggle.isVisible())) await card.getByTestId(`plugin-expand-${slug}`).click();
  await adaToggle.click();
  await card.getByTestId(`plugin-disable-confirm-${slug}`).click();
  await expect(adaToggle).toHaveText('Einschalten');
  await upload(page, manifest(slug, '1.0.2', ['events:read']));
  await expect(mine).toContainText('1.0.2');
  await expect(mine.getByTestId(`plugin-locked-${slug}`)).toContainText('Vereins-Admin');
  await expect(toggle).toHaveCount(0);
  await expectLayout(page, 'Vom Vereins-Admin abgeschaltet');
  await page.screenshot({ path: 'reports/plugin-betreuer-gesperrt.png', fullPage: true });
  await adaToggle.click();
  await expect(adaToggle).toHaveText('Abschalten');

  // Mehr Rechte: wartet, freigeben kann Tom nicht
  await upload(page, manifest(slug, '1.1.0', ['events:read', 'groups:read']));
  await expect(mine.getByTestId(`plugin-waiting-${slug}`)).toContainText('Vereins-Admin');
  await expect(page.getByTestId(`plugin-approve-${slug}`)).toHaveCount(0);
  await expectLayout(page, 'Fassung wartet');
  await page.screenshot({ path: 'reports/plugin-betreuer-wartet.png', fullPage: true });

  // Ein anderes Plugin lädt Tom nicht hoch, die übrige Verwaltung bleibt zu
  await upload(page, manifest(`${slug}-x`, '1.0.0', ['events:read']));
  await expect(page.getByTestId('admin-error')).toContainText('Dieses Plugin darfst du nicht verwalten');
  await page.goto('/admin/members');
  await expect(page.getByText('Diese Seite ist nur für Vereins-Admins.')).toBeVisible();

  // Ada gibt frei und entfernt das Plugin, damit endet auch die Betreuung; danach ist die Seite für Tom zu
  await ada.page.reload();
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card.getByTestId(`plugin-pending-${slug}`)).toHaveCount(0);
  await expect(card).toContainText('1.1.0');
  if (!(await card.getByTestId(`plugin-remove-${slug}`).isVisible())) await card.getByTestId(`plugin-expand-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
  await page.goto('/club');
  await expect(page.getByTestId('club-page')).toBeVisible();
  await expect(page.getByTestId('club-plugins')).toHaveCount(0);
  await page.goto('/admin/plugins');
  await expect(page.getByText('Diese Seite ist nur für Vereins-Admins.')).toBeVisible();
});
