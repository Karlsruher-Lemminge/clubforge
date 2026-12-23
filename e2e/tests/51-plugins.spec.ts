import { crc32 } from 'node:zlib';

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
  await card.getByTestId(`plugin-url-${slug}`).fill('https://dienst.example.org');
  await expect(card.getByTestId(`plugin-approve-${slug}`)).toBeDisabled(); // der Dienst darf Karten schreiben: wo, wählt der Admin
  await card.getByTestId(`plugin-bound-${slug}`).click();
  await expect(card.getByTestId(`plugin-groups-cards-${slug}`)).toBeVisible();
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
  // Ablehnen geht auch, und die Angaben der aktiven Fassung bleiben solange bedienbar
  await expect(card.getByTestId(`plugin-configure-${slug}`)).toBeVisible();
  await card.getByTestId(`plugin-configure-${slug}`).click();
  await card.getByTestId(`plugin-scope-active-${slug}-notify:send`).click();
  await card.getByTestId(`plugin-save-${slug}`).click();
  await expect(page.getByTestId('admin-done')).toContainText('Gespeichert');
  await card.getByTestId(`plugin-reject-${slug}`).click();
  await card.getByTestId(`plugin-reject-${slug}-confirm`).click();
  await expect(card.getByTestId(`plugin-pending-${slug}`)).toHaveCount(0);
  await expect(card).toContainText('Fassung 1.0.0');
  await upload(manifest(slug, '2.0.0', ['events:read', 'groups:read']));
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(page.getByTestId('admin-done')).toContainText('bleibt aber abgeschaltet');
  await expect(card.getByTestId(`plugin-pending-${slug}`)).toHaveCount(0);
  await expect(card).toContainText('Fassung 2.0.0');

  // Mit Identität gelten die Hinweise nicht mehr, und „Öffentlich“ gibt es nicht
  await expect(card.getByTestId(`plugin-anonymous-${slug}`)).toBeVisible();
  const list = (owner: string) => ({ schema: { type: 'object', properties: { x: { type: 'string' } } }, owner, read: ['viewers'], write: ['author'] });
  await upload({ ...manifest(slug, '3.0.0', ['events:read', 'groups:read'], 'required'), collections: { trikot: list('rudel'), aushang: list('club') } });
  await expect(card.getByTestId(`plugin-widened-${slug}`)).toContainText('erkennt jetzt, wer es benutzt');
  // Neu ist ein Plugin auf Gruppen beschränkt, ohne Auswahl heißt das nirgends; aufheben muss es der Admin
  await expect(card.getByTestId(`plugin-groups-recordsNone-${slug}`)).toBeVisible();
  await card.getByTestId(`plugin-unbound-${slug}`).click();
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

/** ZIP ohne Kompression, damit das Image keine Bibliothek braucht */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const [n, data] = [Buffer.from(name), Buffer.from(content)];
    const meta = Buffer.alloc(26); // Version, Flags, Methode, Zeit, Datum, Prüfsumme, zwei Größen, Länge des Namens, Zusatz
    meta.writeUInt16LE(20, 0);
    meta.writeUInt16LE(0x21, 8); // 1.1.1980
    meta.writeUInt32LE(crc32(data), 10);
    meta.writeUInt32LE(data.length, 14);
    meta.writeUInt32LE(data.length, 18);
    meta.writeUInt16LE(n.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), meta, n, data]);
    const tail = Buffer.alloc(14); // Kommentar, Datenträger, Attribute, Stelle der Datei
    tail.writeUInt32LE(offset, 10);
    index.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), meta, tail, n]));
    parts.push(local);
    offset += local.length;
  }
  const dir = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(index.length, 8);
  end.writeUInt16LE(index.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

test('Plugins: Paket mit eigener Seite als ZIP hochladen', async ({ browser }) => {
  const a = await openApp(browser, 'ada');
  const page = a.page;
  const slug = `zip-${Date.now()}`;
  await page.goto('/admin/plugins');
  await expect(page.getByTestId('plugins-panel')).toBeVisible({ timeout: 60_000 });
  const doc = {
    manifest: 1, id: slug, version: '1.0.0', min_clubforge: '0.1.0', name: { de: `Paket ${slug}` }, description: { de: 'Eine eigene Seite' },
    publisher: { name: 'Beispielverein' }, identity: 'required', scopes: ['events:read'],
    collections: { trikot: { schema: { type: 'object', properties: { x: { type: 'string' } } }, owner: 'rudel', read: ['viewers'], write: ['author'] } },
    pages: [{ id: 'start', title: { de: 'Start' }, kind: 'app', path: 'index.html' }],
  };
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('plugin-upload').click();
  const answer = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/admin/plugins'));
  await (await chooser).setFiles({
    name: 'paket.zip', mimeType: 'application/zip', buffer: zip({ 'clubforge-plugin.json': JSON.stringify(doc), 'index.html': '<!doctype html><title>Start</title>' }),
  });
  const r = await answer;
  expect(r.status()).toBe(201);
  expect(r.request().headers()['content-type']).toBe('application/zip');
  expect(await r.headerValue('via')).toContain('Caddy');
  const card = page.getByTestId(`plugin-${slug}`);
  await expect(card.getByTestId(`plugin-facts-${slug}`)).toContainText('eigene Seiten mit eigenem Programmcode');
  // Ganzer Verein oder nur ausgewählte Gruppen: nichts vorgewählt, ohne Wahl keine Freigabe
  await expect(card.getByTestId(`plugin-groups-choose-${slug}`)).toBeVisible();
  await expect(card.getByTestId(`plugin-groups-readAll-${slug}`)).toContainText('im ganzen Verein');
  await expect(card.getByTestId(`plugin-approve-${slug}`)).toBeDisabled();
  await card.getByTestId(`plugin-unbound-${slug}`).click();
  await expect(card.getByTestId(`plugin-groups-choose-${slug}`)).toHaveCount(0);
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card.getByTestId(`plugin-pending-${slug}`)).toHaveCount(0);
  await expect(card).toContainText('Fassung 1.0.0');
  await card.getByTestId(`plugin-expand-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
  await a.ctx.close();
});
