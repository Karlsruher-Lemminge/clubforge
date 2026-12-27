import { expect, type Page, test } from '@playwright/test';

import { gotoCalendar, gotoHome, openApp } from './helpers';

/** Erster (frühester) Termin mit diesem Titel im Kalender: liefert die Occurrence-ID. */
async function firstOccurrence(page: Page, title: string): Promise<string> {
  const card = page.locator('[data-testid^="occ-"]', { hasText: title }).first();
  await expect(card).toBeVisible({ timeout: 60_000 });
  return (await card.getAttribute('data-testid'))!.slice(4);
}

test('Termine: Serie anlegen, einen Termin absagen, Uhrzeit für alle ändern (F-EVT-03…05)', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  const title = `E2E Serie ${Date.now()}`;
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

  // Anlegen: wöchentlich, 4 Termine, Rudel „Schwimmen“; die Vorschau rechnet der Server
  const t = tom.page;
  await gotoCalendar(t);
  await t.getByTestId('event-new-btn').click();
  await expect(t.getByTestId('event-form')).toBeVisible();
  await t.getByTestId('ev-title').fill(title);
  // Tag und Uhrzeit genau eingeben: die Felder stehen hinter „Andere Zeit“
  // Kommt der Klick noch während des Auswählens im Titel, verwirft ihn die Seite: dann erneut
  await expect(async () => {
    await t.getByTestId('ev-timechip-other').click();
    await expect(t.getByTestId('ev-date')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await t.getByTestId('ev-date').fill(date);
  await t.getByTestId('ev-time').fill('18:30');
  await t.getByTestId('ev-row-repeat-toggle').click();
  await t.getByTestId('ev-repeat-weekly').click();
  await t.getByTestId('ev-end-count').click();
  await t.getByTestId('ev-count').fill('4');
  await expect(t.getByTestId('ev-preview')).toContainText(/(·.*){3}/);
  await t.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('calendar')).toBeVisible();

  // Mia (Rudel „Schwimmen“) bekommt die Serie per Sync
  await gotoCalendar(mia.page);
  const id = await firstOccurrence(mia.page, title);
  await expect(mia.page.locator('[data-testid^="occ-"]', { hasText: title })).toHaveCount(4, { timeout: 30_000 });

  // Nur diesen Termin absagen (mit Grund)
  await t.getByTestId(`occ-${await firstOccurrence(t, title)}`).click();
  await t.getByTestId('occ-edit').click();
  await t.getByTestId('scope-this').click();
  await t.getByTestId('occ-reason').fill('Halle belegt');
  await t.getByTestId('occ-cancel').click();
  await expect(t.getByTestId('occurrence')).toBeVisible();
  await expect(t.getByTestId('occurrence')).toContainText('Abgesagt: Halle belegt');

  await mia.page.getByTestId(`occ-${id}`).click();
  await expect(mia.page.getByTestId('occurrence')).toContainText('Abgesagt: Halle belegt', { timeout: 30_000 });

  // Uhrzeit für alle Termine ändern: erst die Folgen bestätigen, dann speichern
  await t.getByTestId('occ-edit').click();
  await t.getByTestId('scope-all').click();
  await expect(t.getByTestId('event-form')).toBeVisible();
  await t.getByTestId('ev-timechip-other').click();
  await t.getByTestId('ev-time').fill('19:15');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('edit-consequences')).toContainText('neue Zeit');
  await t.getByTestId('edit-save').click();
  await expect(t.getByTestId('occurrence')).toContainText('19:15', { timeout: 30_000 });

  // Mia sieht die neue Uhrzeit am selben Termin (Identität bleibt, F-EVT-05 AK4)
  await expect(mia.page.getByTestId('occurrence')).toContainText('19:15', { timeout: 30_000 });
  await expect(mia.page.getByTestId('occurrence')).toContainText('Abgesagt: Halle belegt');

  await tom.ctx.close();
  await mia.ctx.close();
});

test('Termine: Zusagen erst ab einem Zeitpunkt, absagen geht vorher', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  const title = `E2E Zusagebeginn ${Date.now()}`;
  const date = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);

  const t = tom.page;
  await gotoCalendar(t);
  await t.getByTestId('event-new-btn').click();
  await t.getByTestId('ev-title').fill(title);
  await t.getByTestId('ev-timechip-other').click();
  await t.getByTestId('ev-date').fill(date);
  await t.getByTestId('ev-time').fill('18:30');
  await t.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await t.getByTestId('ev-row-rsvp-toggle').click();
  await t.getByTestId('ev-opens-day').click();
  // ein Beginn nach dem Termin geht nicht
  await t.getByTestId('ev-opens-days').fill('0');
  await t.getByTestId('ev-opens-time').fill('20:00');
  await expect(t.getByTestId('ev-block')).toContainText('vor dem Anmeldeschluss');
  await t.getByTestId('ev-opens-days').fill('1');
  await expect(t.getByTestId('ev-opens-hint')).toContainText('20:00');
  await t.getByTestId('ev-submit').click();

  await gotoCalendar(mia.page);
  await mia.page.getByTestId(`occ-${await firstOccurrence(mia.page, title)}`).click();
  await expect(mia.page.getByTestId('answer-note')).toContainText('Zusagen möglich ab');
  await expect(mia.page.getByTestId('rsvp-going')).toBeDisabled();
  await mia.page.getByTestId('rsvp-declined').click();
  await expect(mia.page.getByTestId('rsvp-declined')).toHaveAttribute('aria-pressed', 'true');

  // ab sofort: Der Knopf geht auf, ohne die Seite neu zu laden
  await t.getByTestId(`occ-${await firstOccurrence(t, title)}`).click();
  await t.getByTestId('occ-edit').click();
  await t.getByTestId('occ-details').click();
  await expect(t.getByTestId('ev-title')).toHaveCount(0);
  await t.getByTestId('ev-row-rsvp-toggle').click();
  await t.getByTestId('ev-opens-now').click();
  await t.getByTestId('ev-submit').click();
  await expect(mia.page.getByTestId('answer-note')).not.toContainText('möglich ab', { timeout: 30_000 });
  await expect(mia.page.getByTestId('rsvp-going')).toBeEnabled();

  await tom.ctx.close();
  await mia.ctx.close();
});

test('Termine: Videotreffen aus einer eingefügten Einladung, teilnehmen vom Termin und von „Heute“ (F-EVT-19)', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  await mia.ctx.route('https://meet.google.com/**', (r) => r.fulfill({ contentType: 'text/html', body: 'Treffen' }));
  const title = `E2E Video ${Date.now()}`;
  const [date, time] = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + 8 * 60_000)).split(' ');

  const t = tom.page;
  await gotoCalendar(t);
  await t.getByTestId('event-new-btn').click();
  await t.getByTestId('ev-title').fill(title);
  await t.getByTestId('ev-timechip-other').click();
  await t.getByTestId('ev-date').fill(date);
  await t.getByTestId('ev-time').fill(time);
  await t.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  // Ohne Link kein Anlegen, der Hinweis nennt den Grund
  await t.getByTestId('ev-video').fill('Treffen am Dienstag');
  await expect(t.getByTestId('ev-block')).toContainText('fehlt der Link');
  await t.getByTestId('ev-video').fill('Orgatreffen\nLink zum Videoanruf: https://meet.google.com/abc-defg-hij\nOder wählen Sie: (DE) +49 30 555 0100 PIN: 555 010#\nWeitere Einwahlnummern: https://tel.meet/abc-defg-hij');
  // Erkannt: eine Karte statt des rohen Textes, „Ändern“ öffnet das Feld wieder
  await expect(t.getByTestId('ev-video-card')).toContainText('+49 30 555 0100');
  await t.getByTestId('ev-video-edit').click();
  await expect(t.getByTestId('ev-video')).toHaveValue('https://meet.google.com/abc-defg-hij\n+49 30 555 0100\nPIN: 555 010#');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('calendar')).toBeVisible();

  const m = mia.page;
  await gotoHome(m);
  const join = m.locator('[data-testid^="home-occ-"]', { hasText: title }).locator('[data-testid^="home-join-"]');
  await expect(join).toBeVisible({ timeout: 60_000 });
  const [tab] = await Promise.all([mia.ctx.waitForEvent('page'), join.click()]);
  expect(tab.url()).toBe('https://meet.google.com/abc-defg-hij');
  await tab.close();

  await gotoCalendar(m);
  const id = await firstOccurrence(m, title);
  await expect(m.getByTestId(`occ-${id}`)).not.toContainText('meet.google.com');
  await m.getByTestId(`occ-${id}`).click();
  const row = m.getByTestId('occurrence-video');
  await expect(row).toContainText('Google Meet');
  await expect(row.getByTestId('video-join')).toBeVisible();
  await expect(row).not.toContainText('+49 30');
  await row.getByTestId('video-dial').click();
  await expect(row).toContainText('+49 30 555 0100');
  await expect(row).toContainText('PIN 555 010#');

  // Abgesagt: keine Schaltfläche mehr
  await t.getByTestId(`occ-${await firstOccurrence(t, title)}`).click();
  await t.getByTestId('occ-edit').click();
  await t.getByTestId('occ-reason').fill('Fällt aus');
  await t.getByTestId('occ-cancel').click();
  await expect(row.getByTestId('video-join')).toHaveCount(0, { timeout: 30_000 });

  await tom.ctx.close();
  await mia.ctx.close();
});

test('Termine: ohne EVENT_CREATE gibt es keinen Anlegen-Knopf (F-EVT-07 AK4)', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'eva');
  await gotoCalendar(page);
  await expect(page.getByTestId('event-new-btn')).toHaveCount(0);
  await ctx.close();
});

test('Termine: Google Meet erstellen zeigt den Fortschritt, „Anlegen“ wartet auf den Link (F-EVT-19)', async ({ browser }, info) => {
  const { ctx, page } = await openApp(browser, 'tom');
  // Google selbst wird nie gerufen: Die Antwort des Servers hält der Test zurück
  let answer: (ok: boolean) => void = () => undefined;
  let calls = 0;
  await ctx.route('**/api/v1/meet', async (r) => {
    if (r.request().method() === 'GET') return r.fulfill({ json: { available: true } });
    calls += 1;
    const ok = await new Promise<boolean>((res) => (answer = res));
    return ok
      ? r.fulfill({ status: 201, json: { url: 'https://meet.google.com/abc-defg-hij' } })
      : r.fulfill({ status: 502, contentType: 'application/problem+json', body: JSON.stringify({ status: 502, code: 'meet_unreachable', detail: 'Google antwortet gerade nicht.' }) });
  });
  const shot = async (name: string) => info.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  await gotoCalendar(page);
  await page.getByTestId('event-new-btn').click();
  await page.getByTestId('ev-title').fill(`E2E Meet ${Date.now()}`);
  await page.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await expect(page.getByTestId('ev-submit')).toBeEnabled();
  await page.getByTestId('ev-video-create').scrollIntoViewIfNeeded();
  await shot('1-leer');

  await page.getByTestId('ev-video-create').click();
  await expect(page.getByTestId('ev-video-creating')).toContainText('wird erstellt');
  await expect(page.getByTestId('ev-submit')).toBeDisabled();
  await expect(page.getByTestId('ev-block')).toContainText('wird erstellt');
  await shot('2-laeuft');
  await expect(page.getByTestId('ev-video-creating')).toContainText('etwas länger', { timeout: 8_000 });
  answer(false);
  await expect(page.getByTestId('ev-video-error')).toBeVisible();
  await expect(page.getByTestId('ev-submit')).toBeEnabled();
  await shot('3-fehler');

  await page.getByTestId('ev-video-create').click();
  await expect(page.getByTestId('ev-video-creating')).toBeVisible();
  await expect.poll(() => calls).toBe(2);
  answer(true);
  await expect(page.getByTestId('ev-video-created')).toBeVisible();
  await expect(page.getByTestId('ev-video-url')).toHaveText('meet.google.com/abc-defg-hij');
  await expect(page.getByTestId('ev-submit')).toBeEnabled();
  await shot('4-fertig');

  await page.getByTestId('ev-video-remove').click();
  await expect(page.getByTestId('ev-video-create')).toBeVisible();
  await expect(page.getByTestId('ev-video')).toHaveValue('');
  expect(calls).toBe(2);
  await ctx.close();
});
