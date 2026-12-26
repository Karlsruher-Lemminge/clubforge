import { expect, test } from '@playwright/test';

import { answer, fixtureId, openApp, openOccurrence } from './helpers';

test('Zusage: wird gesendet, dann bestätigt; bleibt nach Reload und auf frischem Gerät', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const id = await fixtureId(page, 'Vereinsabend');
  await openOccurrence(page, id);
  await answer(page, 'declined');
  await expect(page.getByTestId('my-status')).toHaveText('Nicht dabei');

  // Der Server bestätigt oft, bevor die App den Zwischenstand zeichnet: Command festhalten, bis er zu sehen ist
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/v1/commands/commitment.set', async (route) => {
    await held;
    await route.continue();
  });
  await page.getByTestId('rsvp-going').click();
  await expect(page.getByTestId('pending')).toBeVisible();
  release();
  await expect(page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });
  await expect(page.getByTestId('pending')).toHaveCount(0);
  await page.unroute('**/api/v1/commands/commitment.set');

  await page.reload();
  await expect(page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });

  // Frisches Gerät: lokale Datenbank leer, Stand kommt vom Server
  const fresh = await openApp(browser, 'mia');
  await openOccurrence(fresh.page, id);
  await expect(fresh.page.getByTestId('my-status')).toHaveText('Dabei');
  await fresh.ctx.close();
  await ctx.close();
});

test('Die Antwort bleibt am unteren Rand stehen, im Querformat scrollt sie mit', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const id = await fixtureId(page, 'Vereinsabend');
  await openOccurrence(page, id);
  await expect(page.getByTestId('rsvp-going')).toBeInViewport({ ratio: 1 });
  const spot = async () => (await page.getByTestId('occ-answer').boundingBox())!;
  const before = await spot();
  // Nichts liegt hinter der Leiste: Der letzte Abschnitt endet darüber. Anhänge und Zusagen darüber laden nach und schieben
  // ihn nach dem Scrollen noch weg: dann erneut
  await expect(async () => {
    await page.getByTestId('event-notify').scrollIntoViewIfNeeded();
    const last = (await page.getByTestId('event-notify').boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(before.y);
  }).toPass({ timeout: 20_000 });
  await expect(page.getByTestId('rsvp-declined')).toBeInViewport({ ratio: 1 });
  expect(await spot()).toEqual(before);

  // Quer: im Inhalt, also vor dem Treffpunkt und mit ihm weg, wenn man nach unten scrollt
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(async () => {
    await page.getByTestId('event-notify').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('occ-answer')).not.toBeInViewport({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await page.getByTestId('rsvp-going').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('rsvp-going')).toBeInViewport({ ratio: 1 });
  await ctx.close();
});
