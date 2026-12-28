import { expect, type Page, test } from '@playwright/test';

import { fixtureId, gotoCalendar, openApp, openOccurrence as openPage, synced, unfold } from './helpers';

/** Termin öffnen und „Mitfahren“ aufklappen. */
async function openOccurrence(page: Page, id: string) {
  await openPage(page, id);
  // Ohne Fahrt steht dort nur der Link „Mitfahrt anbieten“
  await expect(page.getByTestId('rides')).toBeVisible();
  if (await page.getByTestId('rides-toggle').count()) await unfold(page, 'rides');
}

/** ID der einzigen Fahrt im Termin (aus der Belegungsanzeige `ride-occupancy-<id>`). */
async function rideId(page: Page): Promise<string> {
  const pill = page.locator('[data-testid^="ride-occupancy-"]');
  await expect(pill).toHaveCount(1, { timeout: 30_000 });
  return (await pill.getAttribute('data-testid'))!.slice('ride-occupancy-'.length);
}

test('Mitfahrt: Tom bietet an, Mia steigt zu, Tom sieht die Belegung, Mia steigt aus', async ({ browser }) => {
  const a = await openApp(browser, 'tom');
  const b = await openApp(browser, 'mia');
  const id = await fixtureId(a.page, 'E2E Mitfahrt');

  // Tom bietet 2 Plätze an und sagt dabei gleich zu (F-RIDE-01)
  await openOccurrence(a.page, id);
  await a.page.getByTestId('ride-offer').click();
  await expect(a.page.getByTestId('ride-sheet')).toBeVisible();
  await a.page.getByTestId('ride-point').fill('Parkplatz am Hallenbad');
  await a.page.getByTestId('ride-seats-minus').click();
  await expect(a.page.getByTestId('ride-seats')).toHaveText('2');
  await a.page.getByTestId('ride-submit').click();
  const ride = await rideId(a.page);
  await expect(a.page.getByTestId(`ride-occupancy-${ride}`)).toHaveText('2 von 2 frei');
  await expect(a.page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });
  await expect(a.page.getByTestId('ride-offer')).toHaveCount(0);

  // Mia sieht das Angebot und steigt zu (F-RIDE-02)
  await openOccurrence(b.page, id);
  await expect(b.page.getByTestId(`ride-${ride}`)).toContainText('Parkplatz am Hallenbad', { timeout: 60_000 });
  await b.page.getByTestId(`ride-join-${ride}`).click();
  await expect(b.page.getByTestId(`ride-leave-${ride}`)).toBeVisible();
  await expect(b.page.getByTestId(`ride-occupancy-${ride}`)).toHaveText('1 von 2 frei', { timeout: 30_000 });
  await synced(b.page);

  // Fahrt-Chat (F-RIDE-04): Der Kopf zählt Fahrer:in und aktuelle Mitfahrende
  await b.page.getByTestId(`ride-chat-${ride}`).click();
  await b.page.getByTestId('composer').fill('Ich stehe am Eingang');
  await b.page.getByTestId('send').click();
  await expect(b.page.getByTestId('conversation-meta')).toHaveText('Fahrt, 2 Personen', { timeout: 30_000 });
  await openOccurrence(b.page, id);

  // Tom sieht die Belegung und wer mitfährt
  await expect(a.page.getByTestId(`ride-occupancy-${ride}`)).toHaveText('1 von 2 frei', { timeout: 30_000 });
  await expect(a.page.getByTestId(`ride-passengers-${ride}`)).toContainText('Mia');

  // Hinweis in der Terminliste (F-RIDE-02 AK5/AK6)
  await gotoCalendar(b.page);
  await expect(b.page.getByTestId(`occ-ride-${id}`)).toContainText('Du fährst bei Tom mit');
  await gotoCalendar(a.page);
  await expect(a.page.getByTestId(`occ-ride-${id}`)).toContainText('Du fährst, 1 Person fährt mit');

  // Mia steigt wieder aus, Tom hat beide Plätze frei
  await openOccurrence(b.page, id);
  await b.page.getByTestId(`ride-leave-${ride}`).click();
  await expect(b.page.getByTestId(`ride-join-${ride}`)).toBeVisible();
  await expect(b.page.getByTestId(`ride-occupancy-${ride}`)).toHaveText('2 von 2 frei', { timeout: 30_000 });
  await openOccurrence(a.page, id);
  await expect(a.page.getByTestId(`ride-occupancy-${ride}`)).toHaveText('2 von 2 frei', { timeout: 30_000 });
  await expect(a.page.getByTestId(`ride-passengers-${ride}`)).toHaveCount(0);
  // Mia war im Chat, fährt aber nicht mehr mit
  await a.page.getByTestId(`ride-chat-${ride}`).click();
  await expect(a.page.getByTestId('conversation-meta')).toHaveText('Fahrt, 1 Person', { timeout: 30_000 });
  await openOccurrence(a.page, id);

  // Tom sagt ab (F-RIDE-03); die Fahrt bleibt als abgesagt stehen, die Spec lässt sich mit denselben Fixtures wiederholen
  await a.page.getByTestId(`ride-cancel-${ride}`).click();
  await a.page.getByTestId('ride-cancel-reason').fill('Auto in der Werkstatt');
  await a.page.getByTestId('ride-submit').click();
  await expect(a.page.getByTestId(`ride-state-${ride}`)).toHaveText('Abgesagt: Auto in der Werkstatt', { timeout: 30_000 });
  await expect(b.page.getByTestId(`ride-state-${ride}`)).toHaveText('Abgesagt: Auto in der Werkstatt', { timeout: 30_000 });
  await expect(b.page.getByTestId(`ride-join-${ride}`)).toHaveCount(0);

  await a.ctx.close();
  await b.ctx.close();
});
