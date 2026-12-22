import { expect, test } from '@playwright/test';

import { expectLayout, openApp } from './helpers';

/** Manifest wie `server/tests/plugin_manifests/wettkampfkalender.json`; das Verzeichnis liegt nicht im E2E-Image. */
function manifest(slug: string, version: string, scopes: string[], identity: 'none' | 'required' = 'none') {
  return {
    manifest: 1, id: slug, version, min_clubforge: '0.1.0', name: { de: `Kalender ${slug}`, en: `Calendar ${slug}` },
    description: { de: 'Legt Wettkämpfe der Region als Termine an' }, publisher: { name: 'Beispielverein' }, identity,
    scopes, optional_scopes: ['notify:send'], roles: [{ id: 'leitung', label: { de: 'Leitung' } }],
    settings: [
      { key: 'region', type: 'select', required: true, label: { de: 'Region' }, options: [{ value: 'nord', label: { de: 'Nord' } }, { value: 'sued', label: { de: 'Süd' } }] },
      { key: 'zugang', type: 'secret', label: { de: 'Zugang' } },
    ],
    service: { mode: 'external' }, webhooks: ['EventUpdated'],
  };
}

test('Plugins: Ada installiert, gibt frei, stellt ein, aktualisiert und entfernt', async ({ browser }) => {
  const a = await openApp(browser, 'ada');
  const page = a.page;
  const slug = `e2e-${Date.now()}`;
  const upload = async (content: unknown) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('plugin-upload').click();
    await (await chooser).setFiles({ name: 'clubforge-plugin.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(content)) });
  };
  await page.goto('/admin/plugins');
  await expect(page.getByTestId('plugins-panel')).toBeVisible({ timeout: 60_000 });

  // Ein kaputtes Manifest nennt die Stelle
  await upload({ ...manifest(slug, '1.0.0', ['events:read']), scopes: ['erfunden'] });
  await expect(page.getByTestId('plugin-issues')).toContainText('/scopes/0');

  await upload(manifest(slug, '1.0.0', ['events:read']));
  const card = page.getByTestId(`plugin-${slug}`);
  await expect(card.getByTestId(`plugin-pending-${slug}`)).toBeVisible();
  await expect(page.getByTestId('plugin-issues')).toHaveCount(0);
  await expect(card.getByTestId(`plugin-facts-${slug}`)).toContainText('Erfährt nie, wer es benutzt.');
  await expect(card.getByTestId(`plugin-approve-${slug}`)).toBeDisabled(); // ohne Adresse des Dienstes
  await expect(card.getByTestId(`plugin-forward-${slug}`)).toContainText('kann es auch weitergeben');
  await expect(card.locator(`[data-testid^="plugin-group-${slug}-"]`)).toHaveCount(0); // nichts, das an Gruppen hängt
  await card.getByTestId(`plugin-url-${slug}`).fill('https://dienst.example.org');
  await card.locator(`[data-testid^="plugin-role-${slug}-leitung-"]`).first().click();
  await expectLayout(page, 'Plugin freigeben');
  await page.screenshot({ path: 'reports/plugins-freigabe.png', fullPage: true });
  await card.getByTestId(`plugin-approve-${slug}`).click();

  // Token und Geheimnis genau einmal
  await expect(card.getByTestId('token-value')).toContainText('cfi_');
  await expect(card.getByTestId('secret-value')).toContainText('whsec_');
  await page.reload();
  await card.getByTestId(`plugin-expand-${slug}`).click();
  await expect(card.getByTestId(`plugin-service-${slug}`)).toBeVisible();
  await expect(card.getByTestId('token-value')).toHaveCount(0);
  await expect(card.getByTestId(`plugin-service-${slug}`)).toContainText(/gültig bis .*\d{4}/); // ohne Jahr läse es sich wie heute

  // Einstellungen: Pflichtangabe, Geheimnis nur schreibend
  await expect(card.getByTestId(`plugin-missing-${slug}`)).toBeVisible();
  await card.getByTestId(`plugin-setting-${slug}-region-sued`).click();
  await card.getByTestId(`plugin-setting-${slug}-zugang`).fill('geheim-e2e');
  await card.getByTestId(`plugin-settings-save-${slug}`).click();
  await expect(card.getByTestId(`plugin-missing-${slug}`)).toHaveCount(0);
  await expect(card.getByTestId(`plugin-setting-${slug}-zugang`)).toHaveValue('');
  expect(await page.content()).not.toContain('geheim-e2e');

  // Hinweise zu Plugins ohne Identität an allen drei Stellen; öffentlich fragt nach
  const late = /bis zu zwei Stunden, auch nach einer App-Sperre/;
  await expect(card.getByTestId(`plugin-anonymous-${slug}`)).toContainText(late);
  await expect(card.getByTestId(`plugin-public-late-${slug}`)).toContainText(late);
  await card.getByTestId(`plugin-public-${slug}`).click();
  await expect(card).toContainText('Jede Person mit dem Link kann schreiben. Trotzdem öffnen?');
  await card.getByTestId(`plugin-public-confirm-${slug}`).click();
  await expect(page.getByTestId('admin-done')).toBeVisible();
  await expectLayout(page, 'Plugin eingerichtet');
  await page.screenshot({ path: 'reports/plugins-aktiv.png', fullPage: true });
  await card.getByTestId(`plugin-toggle-${slug}`).click();
  await expect(card.getByTestId(`plugin-disable-hint-${slug}`)).toContainText(late);
  await card.getByTestId(`plugin-disable-confirm-${slug}`).click();
  await expect(card).toContainText('abgeschaltet');

  // Mehr Rechte: wartet auf die Freigabe, die alte Fassung bleibt
  await upload(manifest(slug, '2.0.0', ['events:read', 'groups:read']));
  await expect(card.getByTestId(`plugin-widened-${slug}`)).toContainText('Recht:');
  await expect(card).toContainText('Fassung 1.0.0');
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card.getByTestId(`plugin-pending-${slug}`)).toHaveCount(0);
  await expect(card).toContainText('Fassung 2.0.0');

  // Mit Identität gelten die Hinweise nicht mehr, und „Öffentlich“ gibt es nicht
  await expect(card.getByTestId(`plugin-anonymous-${slug}`)).toBeVisible();
  const list = (owner: string) => ({ schema: { type: 'object', properties: { x: { type: 'string' } } }, owner, read: ['viewers'], write: ['author'] });
  await upload({ ...manifest(slug, '3.0.0', ['events:read', 'groups:read'], 'required'), collections: { trikot: list('rudel'), aushang: list('club') } });
  await expect(card.getByTestId(`plugin-widened-${slug}`)).toContainText('erkennt jetzt, wer es benutzt');
  // Sammlungen lassen sich auf Gruppen beschränken; am ganzen Verein geht dann nichts mehr
  await expect(card.getByTestId(`plugin-groups-recordsAll-${slug}`)).toBeVisible();
  await expect(card.getByTestId(`plugin-groups-clubWarn-${slug}`)).toContainText('aushang');
  await card.locator(`[data-testid^="plugin-group-${slug}-"]`).first().click();
  await expect(card.getByTestId(`plugin-groups-recordsAll-${slug}`)).toHaveCount(0);
  await expect(card.getByTestId(`plugin-groups-clubOff-${slug}`)).toContainText('aushang');
  await expectLayout(page, 'Plugin mit Gruppen');
  await page.screenshot({ path: 'reports/plugins-gruppen.png', fullPage: true });
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card).toContainText('Fassung 3.0.0');
  await card.getByTestId(`plugin-toggle-${slug}`).click(); // wieder einschalten
  await expect(card.getByTestId(`plugin-anonymous-${slug}`)).toHaveCount(0);
  await expect(card.getByTestId(`plugin-public-${slug}`)).toHaveCount(0);

  // Das Dienstkonto steht bei den Integrationen, verwaltet wird es hier
  await page.goto('/admin/integrationen');
  await expect(page.locator('[data-testid^="account-"]', { hasText: slug }).first()).toContainText('wird dort verwaltet');
  await page.goto('/admin/plugins');
  await card.getByTestId(`plugin-expand-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
  await a.ctx.close();
});
