import { expect, type Page, test } from '@playwright/test';

import { openApp, ownerSql, PERSONAS } from './helpers';

/**
 * Terminvorschau offener Gruppen (Migration 0032): Eine eigene offene Gruppe mit Vorschau und einem Termin mit Ort.
 * Eva sieht ihn nach der Uhrzeit zwischen den Terminen als „Vorschau“, die Detailseite nennt keinen Ort; der Schalter im Kalender blendet aus und
 * bleibt nach dem Neuladen. Mia tritt aus der Vorschau bei und hat danach den echten Termin, ohne Dublette. Schaltet
 * Tom (Admin der Gruppe) die Vorschau aus, verschwindet sie bei Eva.
 */
test.describe.configure({ timeout: 240_000 });

const PLACE = 'Steg am Nordufer (fiktiv)';
const memberId = async (email: string) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]))[0].id;

async function makePreviewGroup(stamp: string) {
  const tom = await memberId(PERSONAS.tom);
  const [{ id: rudel }] = await ownerSql<{ id: string }>(
    `INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind, preview_events)
     VALUES (gen_random_uuid(), $1, $2, 'Fiktive Gruppe mit Vorschau', '#0f8b8d', 'schwimmen', 'open', 'normal', true)
     RETURNING id`,
    [`E2E Vorschau ${stamp}`, `e2e-vorschau-${stamp}`],
  );
  await ownerSql(`INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (gen_random_uuid(), $1, $2, 'admin')`, [rudel, tom]);
  await ownerSql(`INSERT INTO conversation (id, kind, rudel_id) VALUES (gen_random_uuid(), 'channel', $1)`, [rudel]);
  const start = new Date(Date.now() + 3 * 86_400_000);
  start.setUTCHours(6, 0, 0, 0);
  const local = start.toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' });
  const [{ id: event }] = await ownerSql<{ id: string }>(
    `INSERT INTO event (id, title, description, location, local_start, duration_min, visibility, created_by)
     VALUES (gen_random_uuid(), $1, 'Nur für Mitglieder (fiktiv)', $2, $3, 90, 'rudel', $4) RETURNING id`,
    [`E2E Freiwasser ${stamp}`, PLACE, local, tom],
  );
  await ownerSql('INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (gen_random_uuid(), $1, $2)', [event, rudel]);
  const [{ id: occ }] = await ownerSql<{ id: string }>(
    `INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, true) RETURNING id`,
    [event, local.slice(0, 10), start.toISOString(), new Date(start.getTime() + 90 * 60_000).toISOString()],
  );
  await ownerSql('INSERT INTO occurrence_stats (id) VALUES ($1)', [occ]);
  return { rudel, event, occ, title: `E2E Freiwasser ${stamp}` };
}

async function dropGroup(g: { rudel: string; event: string; occ: string }) {
  for (const [sql, p] of [
    ['DELETE FROM occurrence_stats WHERE id = $1', g.occ],
    ['DELETE FROM occurrence WHERE event_id = $1', g.event],
    ['DELETE FROM event_rudel WHERE event_id = $1', g.event],
    ['DELETE FROM event WHERE id = $1', g.event],
    ['DELETE FROM rudel_membership WHERE rudel_id = $1', g.rudel],
    ['DELETE FROM rudel_join_request WHERE rudel_id = $1', g.rudel],
    ['DELETE FROM conversation WHERE rudel_id = $1', g.rudel],
    ['DELETE FROM rudel WHERE id = $1', g.rudel],
  ] as const)
    await ownerSql(sql, [p]).catch(() => undefined);
}

const card = (page: Page, occ: string) => page.getByTestId(`preview-${occ}`);

test('Vorschau: gekennzeichnet, Detail ohne Ort, Schalter blendet aus und bleibt', async ({ browser }) => {
  const g = await makePreviewGroup(String(Date.now()));
  try {
    const eva = await openApp(browser, 'eva');
    const page = eva.page;
    await expect(card(page, g.occ)).toBeVisible({ timeout: 60_000 });
    await expect(card(page, g.occ)).toContainText('Vorschau');
    await expect(card(page, g.occ)).toContainText(g.title);
    await expect(card(page, g.occ)).not.toContainText(PLACE);
    await expect(page.getByTestId(`occ-${g.occ}`)).toHaveCount(0);
    await expect(page.getByTestId('calendar-groups-text')).toContainText('Vorschau');
    // Zeilen eines Tages nach der Uhrzeit, Vorschauen eingereiht (8 Uhr steht vor den Trainings am Abend)
    const day = page.locator('[data-testid^="day-2"]').filter({ has: card(page, g.occ) });
    const times = (await day.locator('[role="button"]').allInnerTexts()).map((x) => x.match(/\d{2}:\d{2}/)?.[0]).filter((x): x is string => !!x);
    expect(times).toEqual([...times].sort());

    // Detail: Titel, Zeit, Gruppe, der Hinweis auf Ort und Details, Beitreten; kein Ort
    await card(page, g.occ).click();
    await expect(page.getByTestId('preview-screen')).toBeVisible();
    await expect(page.getByTestId('preview-note')).toContainText('Ort und Details');
    await expect(page.getByTestId(`preview-join-${g.rudel}`)).toHaveText('Beitreten');
    await expect(page.getByText(PLACE)).toHaveCount(0);
    await page.goto('/calendar');

    // Schalter im Kalender: aus, bleibt nach dem Neuladen aus, wieder an
    await expect(page.getByTestId('calendar-previews-toggle')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('calendar-previews-toggle').click();
    await expect(card(page, g.occ)).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
    await expect(page.getByTestId('calendar-previews-toggle')).toBeVisible();
    await expect(card(page, g.occ)).toHaveCount(0);
    await page.getByTestId('calendar-previews-toggle').click();
    await expect(card(page, g.occ)).toBeVisible();
    await eva.ctx.close();
  } finally {
    await dropGroup(g);
  }
});

test('Vorschau: Beitreten aus der Vorschau, danach der echte Termin ohne Dublette', async ({ browser }) => {
  const g = await makePreviewGroup(String(Date.now()));
  try {
    const mia = await openApp(browser, 'mia');
    const page = mia.page;
    await expect(card(page, g.occ)).toBeVisible({ timeout: 60_000 });
    await card(page, g.occ).click();
    await page.getByTestId(`preview-join-${g.rudel}`).click();
    await expect(page.getByTestId(`preview-joined-${g.rudel}`)).toBeVisible();
    // Sobald der echte Termin da ist, wechselt die Seite dorthin, jetzt mit Ort
    await expect(page.getByTestId('occurrence')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(PLACE).first()).toBeVisible({ timeout: 30_000 });
    await page.goto('/calendar');
    await expect(page.getByTestId(`occ-${g.occ}`)).toBeVisible({ timeout: 60_000 });
    await expect(card(page, g.occ)).toHaveCount(0);
    await mia.ctx.close();
  } finally {
    await dropGroup(g);
  }
});

test('Vorschau: Gruppen-Admin schaltet sie aus, sie verschwindet beim anderen Mitglied', async ({ browser }) => {
  const g = await makePreviewGroup(String(Date.now()));
  try {
    const eva = await openApp(browser, 'eva');
    await expect(card(eva.page, g.occ)).toBeVisible({ timeout: 60_000 });
    const tom = await openApp(browser, 'tom');
    await tom.page.goto(`/groups/${g.rudel}`);
    await tom.page.getByTestId('tab-info').click();
    await expect(tom.page.getByTestId('preview-setting')).toContainText('nicht Ort und Details');
    await tom.page.getByTestId('preview-setting-toggle').click();
    await expect.poll(async () => (await ownerSql<{ p: boolean }>('SELECT preview_events AS p FROM rudel WHERE id = $1', [g.rudel]))[0].p, { timeout: 30_000 }).toBe(false);
    await expect(card(eva.page, g.occ)).toHaveCount(0, { timeout: 60_000 });
    for (const s of [eva, tom]) await s.ctx.close();
  } finally {
    await dropGroup(g);
  }
});
