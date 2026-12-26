import { expect, type Page, test } from '@playwright/test';

import { gotoCalendar, openApp } from './helpers';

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
  await t.getByTestId('ev-timechip-other').click();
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

test('Termine: ohne EVENT_CREATE gibt es keinen Anlegen-Knopf (F-EVT-07 AK4)', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'eva');
  await gotoCalendar(page);
  await expect(page.getByTestId('event-new-btn')).toHaveCount(0);
  await ctx.close();
});
