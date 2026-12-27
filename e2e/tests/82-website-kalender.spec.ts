/** Kalender für die Vereinswebsite (F-CAL-03): Ada legt ihn an, eine fremde Website bettet ihn ein, abgeschaltet ist er weg. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql } from './helpers';

const NAME = 'Website E2E';

test('Website-Kalender: anlegen, einbetten, abschalten, erneuern', async ({ browser }) => {
  await ownerSql(`DELETE FROM web_calendar WHERE name = '${NAME}'`);
  const ada = await openApp(browser, 'ada');
  await ada.page.goto('/admin');
  await ada.page.getByTestId('admin-web-calendar').click();
  await ada.page.getByTestId('webcal-add').click();
  await ada.page.getByTestId('webcal-name').fill(NAME);
  await ada.page.getByTestId('webcal-days-30').click();
  await expect(ada.page.getByTestId('webcal-groups-only')).toBeDisabled(); // erst mit einer Gruppe
  await ada.page.getByTestId('webcal-form').getByText('Schwimmen Frühgruppe', { exact: true }).click(); // Training jede Woche
  await ada.page.getByTestId('webcal-groups-only').click();
  await ada.page.getByTestId('webcal-domains').fill('verein.example.org');
  await expect(ada.page.getByTestId('webcal-preview')).toContainText(NAME);
  await expect(ada.page.getByTestId('preview-missing')).toBeVisible(); // Ada ist nicht in der Gruppe
  await ada.page.getByTestId('webcal-save').click();
  const url = (await ada.page.getByTestId('webcal-url').innerText()).trim();
  const embed = (await ada.page.getByTestId('webcal-embed').innerText()).trim();
  expect(url).toMatch(/\/embed\/calendar\/[\w-]{40,}$/);
  expect(await ada.page.getByTestId('webcal-ics').innerText()).toContain(`${url}.ics`);
  await expectLayout(ada.page, 'Kalender für die Website');

  // Eine fremde Website, die es nur hier gibt: gleiche Seite unter erlaubter und fremder Adresse
  const web = await browser.newContext({ viewport: { width: 320, height: 700 }, permissions: [] });
  await web.route(/^https:\/\/(www\.verein|andere)\.example\.org\//, (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><body style="margin:0">${embed}` }));
  const site = await web.newPage();
  await site.goto('https://www.verein.example.org/termine');
  const frame = site.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: NAME })).toBeVisible();
  await expect(frame.getByRole('listitem').first()).toBeVisible();
  const page = site.frames().find((f) => f.url().includes('/embed/calendar/'))!;
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.scripts.length)).toBe(0);
  await site.goto('https://andere.example.org/');
  await expect(frame.getByRole('heading', { name: NAME })).toHaveCount(0);

  // Direkt geöffnet und als Abo, ohne Konto und ohne Cookie; auch die offene App (Service Worker) schiebt sich nicht davor
  const res = (await site.goto(url))!;
  expect([res.status(), res.headers()['x-frame-options'], res.headers()['set-cookie']]).toEqual([200, undefined, undefined]);
  const ics = await web.request.get(`${url}.ics`);
  expect(ics.headers()['content-type']).toContain('text/calendar');
  expect(await ics.text()).toContain('BEGIN:VEVENT');
  const own = await ada.page.context().newPage();
  await own.goto('/');
  await own.waitForFunction(() => navigator.serviceWorker?.controller, undefined, { timeout: 60_000 });
  expect((await own.request.get('/')).headers()['x-frame-options']).toBe('DENY');
  await own.goto(url);
  await expect(own.getByRole('heading', { name: NAME })).toBeVisible();
  await own.close();

  const [{ id }] = await ownerSql<{ id: string }>(`SELECT id FROM web_calendar WHERE name = '${NAME}'`);
  const status = async (u: string) => (await web.request.get(u)).status();
  await ada.page.getByTestId(`webcal-active-${id}`).click();
  await expect.poll(() => status(url)).toBe(404);
  await ada.page.getByTestId(`webcal-active-${id}`).click();
  await expect.poll(() => status(url)).toBe(200);

  await ada.page.getByTestId(`webcal-edit-${id}`).click();
  await ada.page.getByTestId(`webcal-link-${id}`).click();
  await ada.page.getByTestId(`webcal-link-${id}-confirm`).click();
  await expect(ada.page.getByTestId('webcal-url')).not.toHaveText(url);
  expect(await status(url)).toBe(404);
  expect(await status((await ada.page.getByTestId('webcal-url').innerText()).trim())).toBe(200);

  await ada.page.getByTestId(`webcal-remove-${id}`).click();
  await ada.page.getByTestId(`webcal-remove-${id}-confirm`).click();
  await expect(ada.page.getByTestId(`webcal-${id}`)).toHaveCount(0);
});
