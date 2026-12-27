import { expect, type Page, test } from '@playwright/test';
import fs from 'node:fs';

import { authFile, fixtureId, gotoCalendar, holdToken, letCommandsPass, openApp, openOccurrence, ownerSql, PERSONAS, swapSession, synced } from './helpers';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

const MIA = `(SELECT id FROM member WHERE email = '${PERSONAS.mia}')`;
const COMMANDS = '**/api/v1/commands/**';
const NOTE = 'Der Kalender bleibt leer (E2E 51)';

async function cleanup() {
  await ownerSql(`DELETE FROM problem_report WHERE member_id = ${MIA}`);
  await ownerSql(`DELETE FROM notification WHERE target_url = '/admin/problem-reports'`);
  await ownerSql(`DELETE FROM notification_delivery WHERE target_url = '/admin/problem-reports'`);
}

/** Alle Werte eines Berichts als Pfad → Text, wie die Seite sie zeigt (Wahrheitswerte übersetzt). */
function flat(v: unknown, path = ''): Record<string, string> {
  if (typeof v !== 'object' || v === null) return { [path]: typeof v === 'boolean' ? (v ? 'ja' : 'nein') : String(v) };
  return Object.assign({}, ...Object.entries(v).map(([k, x]) => flat(x, path ? `${path}.${k}` : k)));
}

/** „Das wird gesendet“ aufklappen; nach einem Personenwechsel beginnt das Formular zugeklappt. */
async function showContents(page: Page) {
  const toggle = page.locator('[data-testid="report-contents-toggle"][aria-expanded="false"]');
  await expect(toggle.or(page.getByTestId('report-contents'))).toBeVisible({ timeout: 60_000 });
  if (await toggle.count()) await toggle.click();
}

/** Absender im aufgeklappten Bericht; während eines Personenwechsels kann er unter der Hand neu entstehen. */
async function expectFrom(page: Page, name: string) {
  await expect(async () => {
    await showContents(page);
    await expect(page.getByTestId('report-from')).toContainText(name, { timeout: 2000 });
  }).toPass({ timeout: 90_000 });
}

const shown = (page: Page) =>
  page.locator('[data-testid^="report-row-"]').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.getAttribute('data-testid')!.slice('report-row-'.length), e.textContent ?? ''])));

// Entwurf Diagnose § 3.3: Mia sieht den Bericht vor dem Senden vollständig, gesendet wird genau das; ohne Netz lässt er
// sich teilen, danach mit derselben Kennung senden. Ada findet ihn in der Verwaltung und erledigt ihn.
test('Fehler melden: Anzeige gleich Nutzlast, offline teilen, Ada erledigt den Bericht', async ({ browser }) => {
  await cleanup();
  try {
    const mia = await openApp(browser, 'mia', { width: 1280, height: 900 });
    await synced(mia.page);
    await mia.page.goto('/profile/about');
    // ausführliches Protokoll: geöffnete Ansichten erscheinen als Vorlage
    await mia.page.getByTestId('about-verbose').click();
    await expect(mia.page.getByTestId('about-diagnosis')).toContainText('Läuft bis');
    await mia.page.getByTestId('about-report').click();
    await expectFrom(mia.page, 'Mia');
    await expect(mia.page.getByTestId('report-contents')).toContainText('nav.open route=/profile/report-problem');
    await mia.page.getByTestId('report-note').fill(NOTE);

    // Ohne Netz: nichts geht verloren, Kopieren steht bereit
    await mia.page.route('**/api/v1/problem-reports', (r) => r.abort());
    await mia.page.getByTestId('report-send').click();
    await expect(mia.page.getByTestId('report-offline')).toBeVisible();
    await expect(mia.page.getByTestId('report-copy')).toBeVisible();
    await mia.page.unroute('**/api/v1/problem-reports');

    const before = await shown(mia.page);
    const request = mia.page.waitForRequest((r) => r.url().endsWith('/api/v1/problem-reports') && r.method() === 'POST');
    await mia.page.getByTestId('report-send').click();
    const raw = (await request).postData()!;
    const sent = JSON.parse(raw) as { id: string; note: string; log: string[] };
    expect(before).toEqual(flat(sent));
    expect(sent.note).toBe(NOTE);
    expect(sent.log.length).toBeGreaterThan(0);
    // Außerhalb des Freitexts weder Person noch Adresse noch Token
    for (const s of ['Mia', PERSONAS.mia, new URL(process.env.CF_BASE_URL!).hostname, 'eyJ']) expect(raw).not.toContain(s);
    const ref = (await mia.page.getByTestId('report-ref').textContent())!.trim();
    expect(ref).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);

    // Ohne Protokoll fehlen die Zeilen in der Anzeige
    await mia.page.goto('/profile/report-problem');
    await showContents(mia.page);
    await expect(mia.page.getByTestId('report-row-log.0')).toBeVisible();
    await mia.page.getByTestId('report-with-log').click();
    await expect(mia.page.getByTestId('report-row-log.0')).toHaveCount(0);
    await mia.ctx.close();

    const ada = await openApp(browser, 'ada', { width: 1280, height: 900 });
    await ada.page.goto('/admin');
    await ada.page.getByTestId('admin-problem-reports').click();
    const card = ada.page.getByTestId(`problem-report-${ref}`);
    await expect(card).toContainText(NOTE);
    await expect(card).toContainText('Mia');
    await ada.page.getByTestId(`problem-report-details-${ref}`).click();
    await expect(card.getByTestId('report-row-log.0')).toHaveText(sent.log[0]!);
    await ada.page.getByTestId(`problem-report-status-${ref}`).click();
    await expect(card).toHaveCount(0);
    await ada.page.getByTestId('problem-reports-all').click();
    await expect(card).toContainText('erledigt');

    // Verwaltung › System: Zahlen ohne Namen
    await ada.page.goto('/admin/system');
    await expect(ada.page.getByTestId('system-active')).toHaveText(/^mindestens [1-9]\d*$|^–$/);
    await expect(ada.page.getByTestId('system-versions')).toContainText('Web');
    await ada.ctx.close();
  } finally {
    await cleanup();
  }
});

// Entwurf § 3.2: Auf einem gemeinsamen Gerät erbt niemand Protokoll oder Absturz der vorigen Person.
test('Protokoll: Personenwechsel und beendete Sitzung löschen es vom Gerät', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 900 });
  // Beim Personenwechsel lädt die App neu; trifft die Frage genau dann ein, fragt `poll` noch einmal
  const stored = () => page.evaluate(() => ['verbose', 'crash'].map((k) => localStorage.getItem(`cf-diag-${k}`))).catch(() => [null]);
  const leaveTraces = async () => {
    await page.goto('/profile/about');
    await page.getByTestId('about-verbose').click();
    await expect(page.getByTestId('about-diagnosis')).toContainText('Läuft bis');
    await page.evaluate(() => void setTimeout(() => { throw new RangeError('E2E 51'); }));
    await expect.poll(async () => (await stored()).every(Boolean)).toBe(true);
  };
  try {
    await leaveTraces();
    // Dieselbe Person nach dem Neuladen: alles noch da
    await page.goto('/profile/report-problem');
    await showContents(page);
    await expect(page.getByTestId('report-row-crash.type')).toHaveText('RangeError');
    await expect(page.getByTestId('report-contents')).toContainText('verbose.on');

    // Tom meldet sich im selben Browser an
    await ctx.clearCookies();
    await ctx.addCookies((JSON.parse(fs.readFileSync(authFile('tom'), 'utf8')) as { cookies: Parameters<typeof ctx.addCookies>[0] }).cookies);
    // Mias lokale Daten öffnen zuerst, dann stellt sich Tom heraus: Auch ein schon offener Bericht beginnt neu
    await page.goto('/profile/report-problem');
    await expect.poll(stored).toEqual([null, null]);
    await expectFrom(page, 'Tom');
    await expect(page.getByTestId('report-row-sync.db_error')).toHaveCount(0);
    await expect(page.getByTestId('report-contents')).not.toContainText('verbose.on');
    await expect(page.getByTestId('report-contents')).not.toContainText('RangeError');

    // Sitzung weg: Auch ohne „Abmelden“ bleibt nichts liegen
    await leaveTraces();
    await ctx.clearCookies();
    await page.goto('/');
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 60_000 });
    expect(await stored()).toEqual([null, null]);
  } finally {
    await ctx.close();
  }
});

// Alter Tab: Das Cookie gilt für alle Tabs, der offene Bericht gehört noch Mia. Er darf nicht unter Toms Namen ankommen.
// Den Wechsel bemerkt das Senden oder, während sie noch schreibt, ein anderer Aufruf.
for (const senden of [true, false])
  test(`Alter Tab: Bericht der vorigen Person wird verworfen und beginnt neu (${senden ? 'beim Senden' : 'ohne Senden'})`, async ({ browser }) => {
    const { ctx, page } = await openApp(browser, 'mia');
    try {
      if (!senden) {
        // Eine Antwort, die nicht rausgeht: Ihr nächster Versuch bemerkt den Wechsel
        await gotoCalendar(page);
        await openOccurrence(page, await fixtureId(page, 'Vereinsabend'));
        await page.route(COMMANDS, (r) => r.abort());
        const maybe = page.getByTestId('rsvp-maybe');
        await ((await maybe.getAttribute('aria-pressed')) === 'true' ? page.getByTestId('rsvp-going') : maybe).click();
        await expect(page.getByTestId('pending')).toBeVisible();
      }
      await page.goto('/profile/report-problem');
      await expectFrom(page, 'Mia');
      await page.getByTestId('report-note').fill(NOTE);
      // Sonst lädt der Tab manchmal schon vor dem Klick neu, und der Klick schickt Toms leeren Bericht ab
      const release = senden ? await holdToken(page) : null;
      await swapSession(ctx, 'tom');
      if (release) {
        await page.getByTestId('report-send').click();
        release();
      } else await letCommandsPass(page);
      await expectFrom(page, 'Tom');
      await expect(page.getByTestId('report-note')).toHaveValue('');
      await expect(page.getByTestId('report-restarted')).toBeVisible();
      expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toMatch(/Mia|cf-report-dropped/);
      expect(await ownerSql(`SELECT 1 FROM problem_report WHERE note = '${NOTE}'`)).toHaveLength(0);
      // Der Satz erscheint einmal
      await page.reload();
      await expectFrom(page, 'Tom');
      await expect(page.getByTestId('report-restarted')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

test('Lädt der Tab nach dem Personenwechsel langsam neu, erscheint die neue Person nicht in der alten Ansicht', async ({ browser }) => {
  // Ohne Service Worker, der die Seite sonst sofort aus dem Speicher lieferte
  const ctx = await browser.newContext({ storageState: authFile('mia'), serviceWorkers: 'block', ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: process.env.CF_BASE_URL, viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  try {
    await page.goto('/profile/report-problem');
    await expectFrom(page, 'Mia');
    await page.getByTestId('report-note').fill(NOTE);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let reloads = 0;
    await page.route('**/profile/report-problem', async (route) => {
      reloads++;
      await held;
      await route.continue();
    });
    let sent = 0;
    page.on('request', (r) => void (r.method() === 'POST' && r.url().endsWith('/problem-reports') && sent++));
    await swapSession(ctx, 'tom');
    // Während des Neuladens bedient Playwright die alte Seite nicht mehr: Sie sendet selbst weiter und merkt sich, wen sie zeigt
    await page.evaluate(() => {
      const seen = new Set<string>();
      setInterval(() => {
        seen.add(document.querySelector('[data-testid="report-from"]')?.textContent ?? '');
        sessionStorage.setItem('e2e-seen', [...seen].join('\n'));
        document.querySelector<HTMLElement>('[data-testid="report-send"]')?.click();
      }, 200);
    });
    await expect.poll(() => reloads, { timeout: 60_000 }).toBe(1);
    const before = sent;
    await new Promise((r) => setTimeout(r, 4000));
    expect(sent).toBeGreaterThan(before); // weitere Ablehnungen in der alten Seite
    release();
    await expectFrom(page, 'Tom');
    await expect(page.getByTestId('report-note')).toHaveValue('');
    // Nur Mia: Toms Name fehlt vor seinem ersten Sync, dort stünde dann „–“
    const seen = ((await page.evaluate(() => sessionStorage.getItem('e2e-seen'))) ?? '').split('\n');
    expect(seen).toEqual([expect.stringContaining('Mia')]);
    expect(reloads).toBe(1);
  } finally {
    await ctx.close();
  }
});

// Entwurf § 3.2: Bricht eine Ansicht beim Zeichnen, erscheint die Fehlerseite statt eines leeren Bildschirms.
test('Fehlerseite: ein Absturz beim Zeichnen lässt sich melden, die Seite neu laden', async ({ browser }) => {
  await cleanup();
  const mia = await openApp(browser, 'mia', { width: 1280, height: 900 });
  try {
    // Antwort in falscher Form: Verwaltung und Profil prüfen sie nicht, der Zugriff wirft beim Zeichnen
    await mia.page.route('**/api/v1/version', (r) => r.fulfill({ json: { version: { kaputt: true }, build: null, min_app_version: '0.0.0' } }));
    await mia.page.goto('/profile/about');
    await expect(mia.page.getByTestId('crash-screen')).toBeVisible();
    await mia.page.getByTestId('crash-report').click();
    await showContents(mia.page);
    await expect(mia.page.getByTestId('report-row-crash.kind')).toHaveText('render');
    await expect(mia.page.getByTestId('report-row-crash.stack.0')).toHaveText(/^\S+ \S+:\d+:\d+$/);
    await mia.page.getByTestId('report-send').click();
    await expect(mia.page.getByTestId('report-ref')).toBeVisible();
    // Neu laden führt zum Start, nicht in dieselbe Ansicht; danach geht auch sie wieder
    await mia.page.unroute('**/api/v1/version');
    await mia.page.getByTestId('crash-reload').click();
    await expect(mia.page.getByTestId('home')).toBeVisible();
    await expect(mia.page.getByTestId('crash-screen')).toHaveCount(0);
    await mia.page.goto('/profile/about');
    await expect(mia.page.getByTestId('about-page')).toBeVisible();
  } finally {
    await mia.ctx.close();
    await cleanup();
  }
});

test('Fehlerseite: Vom verworfenen Bericht erfährt nach zwei Personenwechseln nicht die dritte Person', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 900 });
  try {
    await page.route('**/api/v1/version', (r) => r.fulfill({ json: { version: { kaputt: true }, build: null, min_app_version: '0.0.0' } }));
    await page.goto('/profile/about');
    await page.getByTestId('crash-report').click();
    await expectFrom(page, 'Mia');
    await page.getByTestId('report-note').fill(NOTE);
    await page.unroute('**/api/v1/version');
    await swapSession(ctx, 'tom');
    await page.getByTestId('report-send').click();
    // Nach dem Absturz beginnt die Seite beim Start, ohne Formular, das den Merker aufbraucht
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId('crash-screen')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('cf-report-dropped'))).toBeTruthy();

    await swapSession(ctx, 'ole');
    const [ole] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.ole]);
    await page.goto('/');
    // Lädt der Tab nach dem Personenwechsel gerade selbst neu, bricht das den Aufruf ab
    await expect(async () => expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).toContain(ole!.id)).toPass({ timeout: 90_000 });
    await expect(() => page.goto('/profile/report-problem')).toPass({ timeout: 60_000 });
    await expectFrom(page, 'Ole');
    await expect(page.getByTestId('report-restarted')).toHaveCount(0);
    expect(await ownerSql(`SELECT 1 FROM problem_report WHERE note = '${NOTE}'`)).toHaveLength(0);
  } finally {
    await ctx.close();
  }
});
