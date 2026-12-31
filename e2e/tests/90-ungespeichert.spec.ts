/** Eingaben gehen nicht verloren: Rückfragen, Entwürfe, ganztägige Termine, Serie beenden; dazu die sortierten Gruppen. */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, gotoCalendar, occMenu, openApp, openChannel, openFormRow, openOccurrence, ownerSql, PERSONAS, tempEvent } from './helpers';

const RUN = Date.now();

test.afterAll(async () => {
  await ownerSql('UPDATE event SET deleted_at = now() WHERE title LIKE $1', [`E2E Entwurf ${RUN}%`]);
  await ownerSql('DELETE FROM place WHERE name LIKE $1', [`E2E Entwurf ${RUN}%`]);
});

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const eventOf = async (title: string) =>
  (await ownerSql<{ id: string; all_day: boolean; start: string; duration_min: number; place_id: string | null; location: string | null; occ: string }>(
    `SELECT e.id, e.all_day, to_char(e.local_start, 'YYYY-MM-DD HH24:MI') AS start, e.duration_min, e.place_id, e.location,
            (SELECT o.id FROM occurrence o WHERE o.event_id = e.id ORDER BY o.start_at LIMIT 1) AS occ
     FROM event e WHERE e.title = $1 AND e.deleted_at IS NULL`,
    [title],
  ))[0];
const newEvent = async (p: Page, title: string, day: string) => {
  await gotoCalendar(p);
  await p.getByTestId('event-new-btn').click();
  await p.getByTestId('ev-title').fill(title);
  await expect(async () => {
    await p.getByTestId('ev-daychip-other').click();
    await expect(p.getByTestId('ev-date')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await p.getByTestId('ev-date').fill(day);
};
const create = async (p: Page) => {
  await p.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await p.getByTestId('ev-submit').click();
  await expect(p.getByTestId('calendar')).toBeVisible({ timeout: 30_000 });
};

test('Ganztägig: mehrere Tage anlegen, Titel ändern, der Termin bleibt ganztägig', async ({ browser }) => {
  const { ctx, page: t } = await openApp(browser, 'tom');
  const title = `E2E Entwurf ${RUN} Lager`;
  await newEvent(t, title, inDays(5));
  await t.getByTestId('ev-all-day').click();
  await expect(t.getByTestId('ev-time')).toHaveCount(0);
  await expect(t.getByTestId('ev-last-day')).toHaveValue(inDays(5));
  await t.getByTestId('ev-last-day').fill(inDays(7));
  await create(t);
  await expect.poll(async () => await eventOf(title), { timeout: 30_000 }).toMatchObject({ all_day: true, start: `${inDays(5)} 00:00`, duration_min: 3 * 1440 });

  const { occ } = await eventOf(title);
  await openOccurrence(t, occ);
  await occMenu(t, 'occ-edit');
  await expect(t.getByTestId('ev-all-day')).toHaveAttribute('aria-checked', 'true');
  await expect(t.getByTestId('ev-time')).toHaveCount(0);
  await expect(t.getByTestId('ev-last-day')).toHaveValue(inDays(7));
  await openFormRow(t, 'where');
  await t.getByTestId('ev-location').fill('Zeltplatz');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('occurrence')).toBeVisible({ timeout: 30_000 });
  expect(await eventOf(title)).toMatchObject({ all_day: true, start: `${inDays(5)} 00:00`, duration_min: 3 * 1440 });

  // Ausgeschaltet gilt wieder eine Uhrzeit
  await occMenu(t, 'occ-edit');
  await t.getByTestId('ev-all-day').click();
  await t.getByTestId('ev-time').fill('17:15');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('occurrence')).toContainText('17:15', { timeout: 30_000 });
  expect(await eventOf(title)).toMatchObject({ all_day: false, start: `${inDays(5)} 17:15` });
  await ctx.close();
});

test('Vereinsort: Ein anderer Ort ersetzt den Namen, eigener Text bleibt', async ({ browser }) => {
  const [a, b] = await ownerSql<{ id: string; name: string }>('SELECT id, name FROM place WHERE archived_at IS NULL ORDER BY name LIMIT 2');
  const { ctx, page: t } = await openApp(browser, 'tom');
  await gotoCalendar(t);
  await t.getByTestId('event-new-btn').click();
  await openFormRow(t, 'where');
  const text = t.getByTestId('ev-location');
  await t.getByTestId(`ev-place-${a.id}`).click();
  await expect(text).toHaveValue(a.name);
  await t.getByTestId(`ev-place-${b.id}`).click();
  await expect(text).toHaveValue(b.name);
  await t.getByTestId(`ev-place-${b.id}`).click();
  await expect(text).toHaveValue('');
  await text.fill('Hintereingang');
  await t.getByTestId(`ev-place-${a.id}`).click();
  await expect(text).toHaveValue('Hintereingang');
  await expect(t.getByTestId('ev-row-where-toggle')).toContainText(`Hintereingang (${a.name})`);
  await ctx.close();
});

test('Neuer Termin: Die Eingaben überleben ein Neuladen, „Neu beginnen“ und „Verwerfen“ löschen sie', async ({ browser }) => {
  const { ctx, page: t } = await openApp(browser, 'tom');
  const title = `E2E Entwurf ${RUN} Rest`;
  const field = t.getByTestId('ev-title');
  const reopen = async () => {
    await gotoCalendar(t);
    await t.getByTestId('event-new-btn').click();
    await expect(field).toBeVisible();
  };
  await newEvent(t, title, inDays(40));
  await t.waitForTimeout(1000); // gesichert wird mit kleiner Verzögerung
  await t.reload();
  await expect(field).toHaveValue(title, { timeout: 60_000 });
  await expect(t.getByTestId('ev-date')).toHaveValue(inDays(40));
  await expect(t.getByTestId('ev-draft')).toBeVisible();
  await expectLayout(t, 'Entwurf eines Termins');

  await t.getByTestId('ev-draft-restart').click();
  await expect(field).toHaveValue('');
  await expect(t.getByTestId('ev-draft')).toHaveCount(0);

  await field.fill(title);
  await t.waitForTimeout(1000);
  await t.getByTestId('back').first().click();
  await t.getByTestId('leave-discard').click();
  await expect(t.getByTestId('calendar')).toBeVisible();
  await reopen();
  await expect(field).toHaveValue('');

  // Nach dem Anlegen ist der Entwurf ebenfalls weg
  await field.fill(title);
  await t.waitForTimeout(1000);
  await create(t);
  await reopen();
  await expect(field).toHaveValue('');
  await ctx.close();
});

test('Vorlage: fragt nach, bevor sie Ausgefülltes ersetzt', async ({ browser }) => {
  const { ctx, page: t } = await openApp(browser, 'tom');
  const title = `E2E Entwurf ${RUN} Vorlage`;
  await newEvent(t, title, inDays(6));
  await t.getByTestId('ev-time').fill('18:00');
  await create(t);
  await eventOf(title);

  await t.getByTestId('event-new-btn').click();
  await openFormRow(t, 'template');
  // Es stehen nur die drei neuesten da; nach anderen Tests ist der eben angelegte nicht unbedingt dabei
  const tile = t.getByTestId('ev-templates').locator('[data-testid^="template-"]').first();
  const picked = (await tile.getAttribute('data-testid'))!.slice('template-'.length);
  const [{ title: from }] = await ownerSql<{ title: string }>('SELECT title FROM event WHERE id = $1', [picked]);
  // Leeres Formular: ohne Rückfrage
  await tile.click();
  await expect(t.getByTestId('template-ask')).toHaveCount(0);
  await expect(t.getByTestId('ev-title')).toHaveValue(from);

  await t.getByTestId('ev-title').fill('Selbst getippt');
  await openFormRow(t, 'template');
  await tile.click();
  await expect(t.getByTestId('template-ask')).toBeVisible();
  await t.getByTestId('template-stay').click();
  await expect(t.getByTestId('ev-title')).toHaveValue('Selbst getippt');
  await tile.click();
  await t.getByTestId('template-take').click();
  await expect(t.getByTestId('ev-title')).toHaveValue(from);
  await ctx.close();
});

test('Serie beenden: erst nach Rückfrage, spätere Termine ohne Zusage fallen weg', async ({ browser }) => {
  const { ctx, page: t } = await openApp(browser, 'tom');
  const title = `E2E Entwurf ${RUN} Serie`;
  await newEvent(t, title, inDays(2));
  await t.getByTestId('ev-time').fill('07:00');
  await openFormRow(t, 'repeat');
  await t.getByTestId('ev-repeat-weekly').click();
  await create(t);
  const { id, occ } = await eventOf(title);
  const left = async () => (await ownerSql('SELECT 1 FROM occurrence WHERE event_id = $1', [id])).length;
  expect(await left()).toBeGreaterThan(5);

  await openOccurrence(t, occ);
  await occMenu(t, 'occ-edit');
  await expect(t.getByTestId('series-end-section')).toBeVisible();
  await expectLayout(t, 'Serie bearbeiten');
  await t.getByTestId('series-end').click();
  await t.getByTestId('series-end-cancel').click();
  expect(await left()).toBeGreaterThan(5);
  await t.getByTestId('series-end').click();
  await t.getByTestId('series-end-confirm').click();
  await expect(t.getByTestId('calendar')).toBeVisible({ timeout: 30_000 });
  expect(await left()).toBe(0);
  await ctx.close();
});

test('Chat: Der Entwurf überlebt das Bearbeiten einer anderen Nachricht', async ({ browser }) => {
  const { ctx, page: m } = await openApp(browser, 'mia');
  await openChannel(m, 'Schwimmen Frühgruppe');
  const box = m.getByTestId('composer');
  await box.fill(`Alt ${RUN}`);
  await m.getByTestId('send').click();
  await expect(box).toHaveValue('');
  await box.fill('Noch nicht fertig');
  await m.getByTestId('message').filter({ hasText: `Alt ${RUN}` }).last().click();
  await m.getByTestId('msg-edit').click();
  await expect(box).toHaveValue(`Alt ${RUN}`);
  await m.getByTestId('composer-cancel').click();
  await expect(box).toHaveValue('Noch nicht fertig');
  await box.fill('');
  await ctx.close();
});

test('Profil: Getipptes ist auch zugeklappt zu sehen, Verlassen fragt nach', async ({ browser }) => {
  const { ctx, page: m } = await openApp(browser, 'mia');
  await m.goto('/profile/edit');
  await m.getByTestId('pf-display-name-open').click();
  const name = m.getByTestId('pf-display-name-input');
  await expect(name).not.toHaveValue('');
  const before = await name.inputValue();
  await name.fill(`${before} X`);
  await m.getByTestId('pf-display-name-open').click();
  await expect(m.getByTestId('pf-display-name-unsaved')).toBeVisible();
  await m.getByTestId('back').first().click();
  await expect(m.getByTestId('leave-draft')).toBeVisible();
  await m.getByTestId('leave-discard').click();
  await expect(m.getByTestId('profile')).toBeVisible();
  await ctx.close();
});

test('Orte: Rückfrage bei Getipptem, archivieren und zurückholen', async ({ browser }) => {
  const { ctx, page: a } = await openApp(browser, 'ada');
  const name = `E2E Entwurf ${RUN} Halle`;
  await a.goto('/admin/places');
  await a.getByTestId('place-add').click();
  await a.getByTestId('place-name').fill(name);
  await a.getByTestId('places-filter-archived').click();
  await a.getByTestId('leave-stay').click();
  await expect(a.getByTestId('place-name')).toHaveValue(name);
  await a.getByTestId('place-save').click();
  const row = a.locator('[data-testid^="place-"]', { hasText: name });
  await expect(row).toHaveCount(1, { timeout: 30_000 });

  const archived = async () => (await ownerSql<{ x: boolean }>('SELECT archived_at IS NOT NULL AS x FROM place WHERE name = $1', [name]))[0].x;
  await row.click();
  await a.getByTestId('place-archive').click();
  await expect.poll(archived).toBe(true);
  await a.getByTestId('places-filter-archived').click();
  await row.click();
  await a.getByTestId('place-unarchive').click();
  await expect(a.getByTestId('admin-done')).toBeVisible();
  await expect.poll(archived).toBe(false);
  await ctx.close();
});

test('„Verein“ und „Ich“: Gruppen sortiert wie auf der Gruppenseite, im Profil nur eine Zeile', async ({ browser }) => {
  const mine = await ownerSql<{ id: string }>(
    `SELECT r.id FROM rudel r JOIN rudel_membership x ON x.rudel_id = r.id JOIN member_email e ON e.member_id = x.member_id
     WHERE e.email_normalized = $1 AND r.kind = 'normal' AND r.archived_at IS NULL`,
    [PERSONAS.ada],
  );
  const { ctx, page: a } = await openApp(browser, 'ada');
  const order = async (scope: string, prefix: string) =>
    (await a.getByTestId(scope).locator(`[data-testid^="${prefix}"]`).evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!)))
      .map((x) => x.slice(prefix.length))
      .filter((x) => mine.some((g) => g.id === x));
  await a.getByTestId('nav-verein').click();
  await expect(a.getByTestId('club-page')).toBeVisible();
  await expect.poll(async () => (await order('club-page', 'club-rudel-')).length).toBe(mine.length);
  const club = await order('club-page', 'club-rudel-');

  await a.getByTestId('nav-profil').click();
  await expect(a.getByTestId('profile-my-rudel')).toContainText(String(mine.length));
  await expectLayout(a, 'Ich');
  await a.getByTestId('profile-my-rudel').click();
  await expect.poll(async () => (await order('rudel-list', 'rudel-')).length).toBe(mine.length);
  expect(await order('rudel-list', 'rudel-')).toEqual(club);
  await ctx.close();
});
