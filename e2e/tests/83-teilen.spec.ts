import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, signIn } from './helpers';

/**
 * Teilen aus anderen Apps (F-CHAT-12) in der Web-App: Das System schickt Geteiltes als Formular an /share (`share_target` im
 * Manifest), der Service Worker nimmt es an. Hier schickt es ein echtes Formular im Browser.
 */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

interface Shared {
  title?: string;
  text?: string;
  url?: string;
  files?: { name: string; type: string; base64: string }[];
}

const workerReady = (page: Page) =>
  expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 90_000, message: 'Service Worker steuert die Seite' }).toBe(true);

async function share(page: Page, s: Shared) {
  await page.evaluate((v) => {
    const form = document.createElement('form');
    form.method = 'POST';
    form.enctype = 'multipart/form-data';
    form.action = '/share';
    for (const k of ['title', 'text', 'url'] as const) {
      const area = document.createElement('textarea');
      area.name = k;
      area.value = v[k] ?? '';
      form.append(area);
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.name = 'files';
    input.multiple = true;
    const data = new DataTransfer();
    for (const f of v.files ?? []) data.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
    input.files = data.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, s);
  await page.waitForURL(/\/share\?/, { timeout: 30_000 });
}

/** Was noch in der Ablage liegt. */
const stored = (page: Page) =>
  page.evaluate(async () => ((await caches.has('cf-share')) ? (await (await caches.open('cf-share')).keys()).length : 0));

const targets = (page: Page) => page.locator('[data-testid^="share-to-"]');

/** Erster Chat der Auswahl. */
async function firstChat(page: Page): Promise<string> {
  await expect(targets(page).first()).toBeVisible({ timeout: 60_000 });
  const ids = await targets(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice('share-to-'.length)));
  return ids[0]!;
}

const messages = (chat: string) => ownerSql<{ n: number }>('SELECT count(*)::int AS n FROM message WHERE conversation_id = $1', [chat]).then((r) => r[0]!.n);

test('Text und Link: Vorschau, Suche, Entwurf im Chat, gesendet wird nichts', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  try {
    await workerReady(page);
    await share(page, { title: 'Laufstrecke am See', url: 'https://example.org/strecke' });
    await expect(page.getByTestId('share-text')).toHaveText('Laufstrecke am See\nhttps://example.org/strecke');
    await expectLayout(page, 'Teilen');

    const chat = await firstChat(page);
    const before = await messages(chat);
    const count = await targets(page).count();
    const search = page.getByTestId('share-search');
    await search.fill('xyzxyz');
    await expect(page.getByTestId('share-no-hits')).toBeVisible();
    await search.fill('');
    await expect(targets(page)).toHaveCount(count);

    await page.getByTestId(`share-to-${chat}`).click();
    await expect(page.getByTestId('conversation-page')).toBeVisible();
    await expect(page.getByTestId('composer')).toHaveValue('Laufstrecke am See\nhttps://example.org/strecke');

    // Zweites Mal: an den Entwurf anhängen, nicht ersetzen
    await page.waitForTimeout(1000); // der Entwurf wird mit kleiner Verzögerung gespeichert
    await share(page, { text: 'Noch etwas' });
    await page.getByTestId(`share-to-${chat}`).click();
    await expect(page.getByTestId('composer')).toHaveValue('Laufstrecke am See\nhttps://example.org/strecke\nNoch etwas');
    expect(await messages(chat), 'nichts gesendet').toBe(before);
    await page.getByTestId('composer').fill('');
    await page.waitForTimeout(1000);
  } finally {
    await ctx.close();
  }
});

test('Bild und unerlaubte Datei: Grund steht dabei, das Bild liegt als Anhang bereit und geht erst mit Senden', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  try {
    await workerReady(page);
    await share(page, {
      title: 'Bild teilen',
      files: [
        { name: 'ziel.png', type: 'image/png', base64: PNG },
        { name: 'lied.mp3', type: 'audio/mpeg', base64: 'AAAA' },
      ],
    });
    await expect(page.getByTestId('share-file')).toHaveCount(2);
    await expect(page.getByTestId('share-image')).toHaveCount(1);
    await expect(page.getByTestId('share-problem')).toHaveCount(1);
    await expect(page.getByTestId('share-text')).toHaveCount(0);
    const chat = await firstChat(page);
    const before = await messages(chat);
    await page.getByTestId(`share-to-${chat}`).click();
    await expect(page.getByTestId('chat-staged')).toBeVisible();
    await expect(page.getByTestId('composer')).toHaveValue('');
    expect(await messages(chat)).toBe(before);

    // Zurück aus dem Chat: Zwischendateien sind weg
    await page.getByTestId('nav-start').or(page.getByTestId('back')).first().click();
    await expect.poll(() => stored(page)).toBe(0);
  } finally {
    await ctx.close();
  }
});

test('Abbrechen verwirft den Inhalt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await workerReady(page);
    await share(page, { text: 'Doch nicht' });
    await expect(page.getByTestId('share-preview')).toBeVisible();
    expect(await stored(page)).toBeGreaterThan(0);
    const url = page.url();
    await page.getByTestId('share-cancel').click();
    await expect(page.getByTestId('share-page')).toHaveCount(0);
    await expect.poll(() => stored(page)).toBe(0);
    await page.goto(url);
    await expect(page.getByTestId('share-empty')).toBeVisible({ timeout: 60_000 });
    // Ohne aktiven Worker leitet Caddy hierher
    await page.goto('/share?failed=1');
    await expect(page.getByTestId('share-failed')).toBeVisible({ timeout: 60_000 });
  } finally {
    await ctx.close();
  }
});

test('Nicht angemeldet: nach der Anmeldung geht es mit dem Geteilten weiter', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: process.env.CF_BASE_URL });
  const page = await ctx.newPage();
  try {
    await page.goto('/');
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 60_000 });
    await workerReady(page);
    await share(page, { text: 'Nach der Anmeldung' });
    await signIn(page, 'mia', 'share-text');
    await expect(page.getByTestId('share-text')).toHaveText('Nach der Anmeldung', { timeout: 60_000 });
  } finally {
    await ctx.close();
  }
});

test('Offline: Text geht, Dateien warten auf die Verbindung', async ({ browser }) => {
  const { ctx, page, setOffline } = await openApp(browser, 'tom', undefined, true);
  try {
    await workerReady(page);
    setOffline!(true);
    await expect(page.getByTestId('sync-status')).toContainText('offline', { timeout: 60_000 });
    await share(page, { files: [{ name: 'ziel.png', type: 'image/png', base64: PNG }] });
    await expect(page.getByTestId('share-offline')).toBeVisible({ timeout: 60_000 });
    await expect(targets(page).first()).toBeDisabled();
    setOffline!(false);
    await expect(page.getByTestId('share-offline')).toHaveCount(0, { timeout: 90_000 });
    await expect(targets(page).first()).toBeEnabled();
    setOffline!(true);
    await share(page, { text: 'Ohne Netz' });
    await expect(targets(page).first()).toBeEnabled({ timeout: 60_000 });
  } finally {
    setOffline!(false);
    await ctx.close();
  }
});

test('Ein Formular in einem Rahmen oder von einem anderen Ursprung legt nichts an, was gesendet würde', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await workerReady(page);
    // Rahmen: Der Worker greift nicht ein, der Server legt nichts ab
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.name = 'rahmen';
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = '/share';
      form.target = 'rahmen';
      document.body.append(frame, form);
      form.submit();
    });
    await page.waitForTimeout(2000);
    expect(await stored(page)).toBe(0);
    // Fremder Ursprung: höchstens die Auswahl
    const before = await ownerSql<{ n: number }>('SELECT count(*)::int AS n FROM message');
    const foreign = await ctx.newPage();
    await foreign.goto('about:blank');
    await foreign.setContent(`<form method="POST" enctype="multipart/form-data" action="${process.env.CF_BASE_URL}/share"><input name="text" value="Von woanders"></form>`);
    await foreign.evaluate(() => document.querySelector('form')!.submit());
    await expect(foreign.getByTestId('share-text')).toHaveText('Von woanders', { timeout: 60_000 });
    await expect(foreign.getByTestId('composer')).toHaveCount(0);
    expect(await ownerSql<{ n: number }>('SELECT count(*)::int AS n FROM message')).toEqual(before);
  } finally {
    await ctx.close();
  }
});
