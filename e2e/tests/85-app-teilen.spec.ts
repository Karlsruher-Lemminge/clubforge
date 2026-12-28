import { expect, type Page, test } from '@playwright/test';

import { openApp, openChannel } from './helpers';

const GROUP = 'Triathlon Wettkampf'; // Ada ist dort dabei
const SHARED = 'Alle Mitglieder'; // Ada und Mia
const CHANNEL = /\/chats\/[0-9a-f-]{36}$/;

/** App nur aus Blöcken: braucht kein Paket. Mit `group` gehört sie dieser Gruppe, sonst dem ganzen Verein */
async function install(page: Page, slug: string, name: string, group?: string) {
  await page.goto('/admin/plugins');
  await expect(page.getByTestId('plugins-panel')).toBeVisible({ timeout: 60_000 });
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('plugin-upload').click();
  await (await chooser).setFiles({
    name: 'clubforge-plugin.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        manifest: 1, id: slug, version: '1.0.0', min_clubforge: '0.8.19', ...(group && { private_group: true }), name: { de: name }, description: { de: 'Wer kann wann?' },
        publisher: { name: 'Beispielverein' }, identity: 'required', scopes: [],
        pages: [{ id: 'start', title: { de: 'Übersicht' }, kind: 'blocks', blocks: ['info'] }],
        blocks: [{ id: 'info', type: 'ui.card', title: { de: 'Meldung' }, text: { de: 'Hier trägst du dich ein.' } }],
        slots: [{ slot: 'nav.more', page: 'start', icon: 'flag' }],
      }),
    ),
  });
  const card = page.getByTestId(`plugin-${slug}`);
  if (group) await card.getByRole('radio', { name: group }).click();
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card.getByTestId(`plugin-approve-${slug}`)).toHaveCount(0, { timeout: 30_000 });
}

async function remove(page: Page, slug: string) {
  await page.goto('/admin/plugins');
  const card = page.getByTestId(`plugin-${slug}`);
  await card.getByTestId(`plugin-expand-${slug}`).click({ timeout: 60_000 });
  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
}

test('App teilen: als Entwurf in den Chat, dort als Karte, die in der App öffnet', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  const slug = `e2e-teilen-${Date.now()}`;
  const name = `Startliste ${Date.now() % 100_000}`;
  await install(page, slug, name);
  await page.goto(`/plugin/${slug}/start`);
  await page.getByTestId('plugin-share').click();
  const sheet = page.getByTestId('plugin-share-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('plugin-share-group')).toHaveCount(0); // gehört keiner Gruppe
  await sheet.getByTestId('plugin-share-other').click();
  await page.waitForURL(/\/share\?id=app-/);
  await page.getByText(GROUP, { exact: true }).last().click();
  await page.waitForURL(CHANNEL);

  // Nichts ist gesendet: Text und Karte stehen im Eingabefeld
  const input = page.getByTestId('composer');
  const link = new URL(`/plugin/${slug}/start`, page.url()).href;
  await expect(input).toHaveValue(link);
  await expect(page.getByTestId('app-link-draft')).toContainText(name);
  await expect(page.getByTestId('app-link-card').filter({ hasText: name })).toHaveCount(0);
  const key = Date.now();
  await input.fill(`Bitte tragt euch ein ${key}\n${link}`);
  await page.getByTestId('send').click();

  const row = page.getByTestId('msg-row').filter({ hasText: `Bitte tragt euch ein ${key}` }).filter({ hasText: name });
  await expect(row.getByTestId('app-link-card')).toBeVisible();
  await expect(row).not.toContainText('/plugin/'); // die Karte ersetzt die Adresse
  const windows = ctx.pages().length;
  await row.getByTestId('app-link-card').click();
  await page.waitForURL(new RegExp(`/plugin/${slug}/start$`));
  await expect(page.getByText('Hier trägst du dich ein.')).toBeVisible();
  expect(ctx.pages()).toHaveLength(windows);

  // Eigene Seiten bleiben in der App, fremde nicht
  await page.goBack();
  await page.waitForURL(CHANNEL);
  await input.fill(`${new URL('/calendar', page.url()).href} ist der Kalender ${key}`);
  await page.getByTestId('send').click();
  const text = page.getByTestId('msg-row').filter({ hasText: `Kalender ${key}` });
  await text.getByTestId('msg-link').click();
  await page.waitForURL(/\/calendar/);
  expect(ctx.pages()).toHaveLength(windows);

  // Entfernte App: Die Nachricht bleibt, die Karte nennt sie nicht mehr
  await remove(page, slug);
  await openChannel(page, GROUP);
  const gone = page.getByTestId('msg-row').filter({ hasText: `Bitte tragt euch ein ${key}` });
  await expect(gone.getByTestId('app-link-card')).toContainText('Für dich nicht freigegeben', { timeout: 30_000 });
  await ctx.close();
});

test('App teilen: Wer sie nicht nutzen darf, erfährt nicht einmal ihren Namen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  const slug = `e2e-gesperrt-${Date.now()}`;
  const name = `Kaderplan ${Date.now() % 100_000}`;
  await install(page, slug, name, 'Orga Kasse'); // Mia ist dort nicht

  // Der Chat der eigenen Gruppe steht zuerst
  await page.goto(`/plugin/${slug}/start`);
  await page.getByTestId('plugin-share').click();
  await expect(page.getByTestId('plugin-share-group')).toContainText('Orga Kasse');
  await expect(page.getByTestId('plugin-share-group')).toContainText('Chat der Gruppe');
  await page.getByTestId('plugin-share-group').click();
  await page.waitForURL(CHANNEL);
  await expect(page.getByTestId('app-link-draft')).toContainText('App der Gruppe Orga Kasse');
  await page.getByTestId('composer').fill('');

  await openChannel(page, SHARED);
  const key = `Nur für die Orga ${Date.now()}`;
  await page.getByTestId('composer').fill(`${key} ${new URL(`/plugin/${slug}/start`, page.url()).href}`);
  await page.getByTestId('send').click();
  await expect(page.getByTestId('msg-row').filter({ hasText: key }).getByTestId('app-link-card')).toBeVisible();

  const mia = await openApp(browser, 'mia');
  await openChannel(mia.page, SHARED);
  const card = mia.page.getByTestId('msg-row').filter({ hasText: key }).getByTestId('app-link-card');
  await expect(card).toContainText('App des Vereins', { timeout: 30_000 });
  await expect(card).toContainText('Für dich nicht freigegeben');
  await expect(card).not.toContainText(name);
  await expect(card).not.toContainText('Orga Kasse');
  await card.click();
  await expect(mia.page.getByText('Diese Seite gibt es nicht, oder sie ist nicht für dich freigegeben')).toBeVisible();
  await expect(mia.page.getByTestId('plugin-share')).toHaveCount(0);
  await mia.ctx.close();
  await remove(page, slug);
  await ctx.close();
});
