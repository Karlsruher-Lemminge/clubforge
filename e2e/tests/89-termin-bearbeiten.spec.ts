/** Termin bearbeiten auf einer Seite: einmalig und als einzelner Termin einer Serie (F-EVT-04, F-EVT-08, F-RSVP-04). */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, gotoCalendar, occMenu, openApp, openFormRow, openOccurrence, ownerSql, type Persona, PERSONAS, tempEvent } from './helpers';

const RUN = Date.now();

test.afterAll(async () => {
  await ownerSql('UPDATE event SET deleted_at = now() WHERE title LIKE $1', [`E2E Bearbeiten ${RUN}%`]);
});

const row = (p: Page, id: string) => p.getByTestId(`ev-row-${id}-toggle`);
const edit = async (p: Page, occ: string) => {
  await openOccurrence(p, occ);
  await occMenu(p, 'occ-edit');
};
const save = async (p: Page) => {
  await p.getByTestId('ev-submit').click();
  await expect(p.getByTestId('occurrence')).toBeVisible({ timeout: 30_000 });
};
const nameOf = async (who: Persona) => (await ownerSql<{ n: string }>('SELECT m.display_name AS n FROM member m JOIN member_email e ON e.member_id = m.id WHERE e.email_normalized = $1', [PERSONAS[who]]))[0].n;
const addResponsible = async (p: Page, who: Persona) => {
  const name = await nameOf(who);
  await openFormRow(p, 'responsible');
  await p.getByTestId('ev-responsibles').fill(name);
  // „Mia“ findet auch „Damian“
  await p.getByTestId('ev-responsibles-hit').filter({ hasText: new RegExp(`(^|\\s)${name}(\\s|$)`) }).first().click();
  await expect(row(p, 'responsible')).toContainText(name);
};
const guestsOf = async (occ: string) =>
  (
    await ownerSql<{ allow: boolean; max: number; own: boolean | null }>(
      `SELECT coalesce(o.allow_guests_override, e.allow_guests) AS allow, coalesce(o.max_guests_override, e.max_guests) AS max, o.allow_guests_override AS own
       FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = $1`,
      [occ],
    )
  )[0];

test('Einmaliger Termin: Titel, Ort, Verantwortliche und Gäste auf einer Seite, einmal speichern', async ({ browser }) => {
  const title = `E2E Bearbeiten ${RUN} einmalig`;
  const { event, occ } = await tempEvent(title, 50, 'tom');
  const { ctx, page: t } = await openApp(browser, 'tom');
  await edit(t, occ);
  await expect(t.getByTestId('edit-single')).toBeVisible();
  // ohne Serie kein Bezug auf sie; Absagen ist zugeklappt
  await expect(row(t, 'where')).toContainText('Halle 1');
  await expect(t.getByTestId('event-form')).not.toContainText('Serie');
  await expect(t.getByTestId('occ-reason')).toHaveCount(0);
  await expect(row(t, 'guests')).toContainText('keine');

  await t.getByTestId('ev-title').fill(`${title} neu`);
  await openFormRow(t, 'where');
  await t.getByTestId('ev-location').fill('Halle 2');
  await addResponsible(t, 'mia');
  await openFormRow(t, 'guests');
  await expect(t.getByTestId('ev-guests-minus')).toBeDisabled();
  for (let i = 0; i < 4; i++) await t.getByTestId('ev-guests-plus').click();
  await expect(row(t, 'guests')).toContainText('höchstens 4 pro Zusage');
  await t.getByTestId('ev-guests').fill('25'); // mehr als 10 lässt der Server nicht zu
  await expect(t.getByTestId('ev-guests')).toHaveValue('10');
  await expect(t.getByTestId('ev-guests-plus')).toBeDisabled();
  await t.getByTestId('ev-guests').fill('4');
  await expectLayout(t, 'Einmaliger Termin');
  await save(t);
  await expect(t.getByTestId('occurrence')).toContainText(`${title} neu`, { timeout: 30_000 });
  await expect(t.getByTestId('occurrence-place')).toContainText('Halle 2');

  const [e] = await ownerSql<{ location: string; responsible: number }>(
    'SELECT location, (SELECT count(*)::int FROM event_responsible WHERE event_id = e.id) AS responsible FROM event e WHERE id = $1',
    [event],
  );
  expect(e).toEqual({ location: 'Halle 2', responsible: 2 });
  expect(await guestsOf(occ)).toEqual({ allow: true, max: 4, own: null });

  // Eine Abweichung aus der früheren Oberfläche gewinnt gegen das Event: Die Änderung muss trotzdem gelten
  await ownerSql('UPDATE occurrence SET allow_guests_override = true, max_guests_override = 5 WHERE id = $1', [occ]);
  await expect(async () => {
    await edit(t, occ);
    await expect(row(t, 'guests')).toContainText('höchstens 5', { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await openFormRow(t, 'guests');
  await t.getByTestId('ev-guests').fill('0');
  await save(t);
  expect((await guestsOf(occ)).allow).toBe(false);
  await ctx.close();
});

test('Speichern scheitert unterwegs: Meldung nennt den Teil, der schon gilt, die Eingaben bleiben', async ({ browser }) => {
  const title = `E2E Bearbeiten ${RUN} Störung`;
  const { event, occ } = await tempEvent(title, 52, 'tom');
  const stored = async () =>
    (await ownerSql<{ ort: string; titel: string | null }>('SELECT e.location AS ort, o.title_override AS titel FROM event e JOIN occurrence o ON o.event_id = e.id WHERE e.id = $1', [event]))[0];
  const { ctx, page: t } = await openApp(browser, 'tom');
  const fail = async (command: string) => {
    const url = `**/api/v1/commands/${command}`;
    await ctx.route(url, (r) => r.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' }));
    return () => ctx.unroute(url);
  };
  await edit(t, occ);
  await t.getByTestId('ev-title').fill(`${title} neu`);
  await openFormRow(t, 'where');
  await t.getByTestId('ev-location').fill('Halle 2');
  const kept = async (place: string) => {
    await expect(t.getByTestId('ev-title')).toHaveValue(`${title} neu`);
    await expect(t.getByTestId('ev-location')).toHaveValue(place);
  };

  // Gleich der erste Schritt: nichts gespeichert, also auch nicht „ein Teil“
  let repair = await fail('event.update');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('ev-error')).toBeVisible();
  await expect(t.getByTestId('ev-error')).not.toContainText('ein Teil');
  await kept('Halle 2');
  expect(await stored()).toEqual({ ort: 'Halle 1', titel: null });
  await repair();

  // Der zweite: Das Event ist schon geändert, der Titel am Termin fehlt noch
  repair = await fail('occurrence.update');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('ev-error')).toContainText('Nur ein Teil ist gespeichert');
  await kept('Halle 2');
  await expectLayout(t, 'Teilweise gespeichert');
  expect(await stored()).toEqual({ ort: 'Halle 2', titel: null });
  await repair();

  // Danach zurückgestellt: Der Ort muss wieder der alte sein, obwohl er dem Stand beim Öffnen gleicht
  await t.getByTestId('ev-location').fill('Halle 1');
  await save(t);
  expect(await stored()).toEqual({ ort: 'Halle 1', titel: `${title} neu` });
  await ctx.close();
});

test('Termin einer Serie: eigene Werte nur hier, die Vertretung darf ihn bearbeiten, zurück zur Serie', async ({ browser }) => {
  const title = `E2E Bearbeiten ${RUN} Serie`;
  const [place] = await ownerSql<{ id: string; name: string }>('SELECT id, name FROM place WHERE lat IS NOT NULL AND archived_at IS NULL ORDER BY name LIMIT 1');
  const tom = await openApp(browser, 'tom');
  const t = tom.page;
  await gotoCalendar(t);
  await t.getByTestId('event-new-btn').click();
  await t.getByTestId('ev-title').fill(title);
  await t.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await openFormRow(t, 'where');
  await t.getByTestId('ev-location').fill('Halle 1');
  await addResponsible(t, 'tom');
  await openFormRow(t, 'repeat');
  await t.getByTestId('ev-repeat-weekly').click();
  await t.getByTestId('ev-end-count').click();
  await t.getByTestId('ev-count').fill('3');
  await expect(t.getByTestId('ev-preview')).toContainText('·');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('calendar')).toBeVisible();
  const occs = await ownerSql<{ id: string }>('SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id WHERE e.title = $1 ORDER BY o.start_at', [title]);
  expect(occs).toHaveLength(3);
  const occ = occs[1].id;

  await edit(t, occ);
  await t.getByTestId('scope-this').click();
  await expect(t.getByTestId('edit-single')).toBeVisible();
  for (const id of ['where', 'responsible', 'guests', 'rsvp', 'description']) await expect(row(t, id)).toContainText('wie in der Serie');
  // gilt für die ganze Serie und steht deshalb nicht da
  for (const id of ['who', 'repeat', 'extras']) await expect(row(t, id)).toHaveCount(0);

  await openFormRow(t, 'where');
  await t.getByTestId(`ev-place-${place.id}`).click();
  await expect(row(t, 'where')).toContainText(`${place.name}, abweichend von der Serie`);
  await openFormRow(t, 'guests');
  await t.getByTestId('ev-guests-plus').click();
  await openFormRow(t, 'rsvp');
  await t.getByTestId('ev-capacity-8').click();
  await openFormRow(t, 'responsible');
  await t.getByRole('button', { name: `${await nameOf('tom')} entfernen` }).click();
  await expect(row(t, 'responsible')).toContainText('wie in der Serie'); // niemand heißt am Termin: wie die Serie
  await addResponsible(t, 'mia');
  await expectLayout(t, 'Termin einer Serie');
  await save(t);
  await expect(t.getByTestId('occurrence-place').getByTestId('place-route')).toBeVisible({ timeout: 30_000 });
  await expect(t.getByTestId('occ-responsible')).toContainText(await nameOf('mia'));

  const state = () =>
    ownerSql<Record<string, unknown>>(
      `SELECT o.location_override AS ort, o.capacity_override AS plaetze, o.max_guests_override AS gaeste, o.description_override AS text, o.start_overridden AS zeit,
              (SELECT string_agg(m.email, ',') FROM occurrence_responsible r JOIN member m ON m.id = r.member_id WHERE r.occurrence_id = o.id) AS wer
       FROM occurrence o JOIN event e ON e.id = o.event_id WHERE e.title = $1 ORDER BY o.start_at`,
      [title],
    );
  const usual = { ort: null, plaetze: null, gaeste: null, text: null, zeit: false, wer: null };
  expect(await state()).toEqual([usual, { ...usual, ort: place.name, plaetze: 8, gaeste: 1, wer: PERSONAS.mia }, usual]);

  // Mia vertritt: Sie kommt ohne Frage nach der Serie auf die Seite und darf speichern (F-EVT-08 AK2)
  const mia = await openApp(browser, 'mia');
  await expect(async () => {
    await openOccurrence(mia.page, occ);
    await expect(mia.page.getByTestId('occ-menu')).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 40_000 });
  await occMenu(mia.page, 'occ-edit');
  await expect(mia.page.getByTestId('edit-single')).toBeVisible();
  await openFormRow(mia.page, 'description');
  await mia.page.getByTestId('ev-description').fill('Bitte Flossen mitbringen');
  await save(mia.page);
  expect((await state())[1]).toMatchObject({ text: 'Bitte Flossen mitbringen', ort: place.name });
  await mia.ctx.close();

  // Zurück zur Serie: Die Abweichungen sind weg, nicht nur gleich
  await expect(t.getByTestId('occurrence')).toContainText('Bitte Flossen mitbringen', { timeout: 30_000 });
  await occMenu(t, 'occ-edit');
  await t.getByTestId('scope-this').click();
  for (const [id, reset] of [['where', 'where'], ['responsible', 'responsible'], ['guests', 'guests'], ['rsvp', 'capacity'], ['description', 'description']]) {
    await openFormRow(t, id);
    await t.getByTestId(`ev-reset-${reset}`).click();
    await expect(row(t, id)).toContainText('wie in der Serie');
  }
  await save(t);
  expect(await state()).toEqual([usual, usual, usual]);
  await tom.ctx.close();
});
