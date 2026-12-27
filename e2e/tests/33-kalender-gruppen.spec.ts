import { expect, test } from '@playwright/test';

import { openApp, ownerSql, PERSONAS, viaClub } from './helpers';

/**
 * Kalender und Gruppen: Der Kalender erklärt, dass er nur Termine des Vereins und der eigenen Gruppen zeigt, und lässt
 * direkt dort beitreten. Eine eigene offene Gruppe mit einem Termin; ein Link auf den Termin erklärt, warum er fehlt;
 * Mia tritt aus dem Kalender bei, danach erscheint der Termin. Wegklicken bleibt nach dem Neuladen. Wer in allen
 * beitretbaren Gruppen ist, sieht keinen Hinweis.
 */
const memberId = async (email: string) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]))[0].id;

async function makeGroupWithEvent(stamp: string) {
  const tom = await memberId(PERSONAS.tom);
  const [{ id: rudel }] = await ownerSql<{ id: string }>(
    `INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind)
     VALUES (gen_random_uuid(), $1, $2, 'Fiktive Gruppe für den E2E-Test', '#3a9a5b', 'laufen', 'open', 'normal') RETURNING id`,
    [`E2E Kalender ${stamp}`, `e2e-kalender-${stamp}`],
  );
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setUTCHours(16, 0, 0, 0);
  // lokale Vereinszeit wie im Termin-Formular (sv-SE liefert „YYYY-MM-DD HH:mm:ss“)
  const local = start.toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' });
  const [{ id: event }] = await ownerSql<{ id: string }>(
    `INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
     VALUES (gen_random_uuid(), $1, $2, 60, 'rudel', $3) RETURNING id`,
    [`E2E Gruppentermin ${stamp}`, local, tom],
  );
  await ownerSql('INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (gen_random_uuid(), $1, $2)', [event, rudel]);
  const [{ id: occ }] = await ownerSql<{ id: string }>(
    `INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, true) RETURNING id`,
    [event, local.slice(0, 10), start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString()],
  );
  await ownerSql('INSERT INTO occurrence_stats (id) VALUES ($1)', [occ]);
  return { rudel, event, occ };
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

// Weggeklickt merkt sich der Server je Person (member_setting.dismissed_hints); vor und nach dem Test zurücksetzen
const resetHints = async (member: string) =>
  ownerSql(`UPDATE member_setting SET dismissed_hints = '[]'::jsonb WHERE member_id = $1`, [member]);

test('Kalender: Hinweis auf die eigenen Gruppen, Beitreten aus dem Kalender, Wegklicken bleibt', async ({ browser }) => {
  const stamp = String(Date.now());
  const g = await makeGroupWithEvent(stamp);
  const mid = await memberId(PERSONAS.mia);
  await resetHints(mid);
  try {
    const mia = await openApp(browser, 'mia');
    const page = mia.page;
    // vor dem Beitritt: Hinweis da, der Gruppentermin nicht
    await expect(page.getByTestId('calendar-groups-hint')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('calendar-groups-text')).toContainText(/deiner .+ \(\d+\)/);
    await expect(page.getByTestId(`occ-${g.occ}`)).toHaveCount(0);
    // erreichbar, aber nie über den Terminen
    const firstRow = (await page.locator('[data-testid^="occ-"][role="button"]').first().boundingBox())!;
    expect((await page.getByTestId('calendar-groups-hint').boundingBox())!.y).toBeGreaterThan(firstRow.y);

    // geteilter Link auf den Termin: Erklärung statt nur „gibt es nicht“, Beitreten wird angeboten
    await page.goto(`/events/${g.occ}`);
    await expect(page.getByTestId('occurrence-missing')).toContainText('nach dem Beitritt', { timeout: 60_000 });
    await expect(page.getByTestId('occurrence-missing-discover')).toBeVisible();
    await page.goto('/calendar');
    await expect(page.getByTestId('calendar-groups-hint')).toBeVisible({ timeout: 60_000 });

    // Beitreten aus dem Kalender, ohne Tab-Wechsel; die Zeile bleibt mit „beigetreten“
    await page.getByTestId('calendar-groups-discover').click();
    await expect(page.getByTestId('groups-sheet')).toBeVisible();
    await page.getByTestId(`sheet-join-${g.rudel}`).click();
    await expect(page.getByTestId(`sheet-joined-${g.rudel}`)).toBeVisible();
    await expect(page.getByTestId('groups-sheet-sync')).toBeVisible();
    await page.getByTestId('groups-sheet-close').click();
    await expect(page.getByTestId('groups-sheet')).toHaveCount(0);
    // nach dem Sync erscheint der Termin der Gruppe
    await expect(page.getByTestId(`occ-${g.occ}`)).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => (await ownerSql('SELECT 1 FROM rudel_membership WHERE rudel_id = $1', [g.rudel])).length).toBe(1);

    // Wegklicken bleibt, auch nach dem Neuladen; der Server merkt es sich für alle Geräte und neue Anmeldungen
    await page.getByTestId('calendar-groups-dismiss').click();
    await expect(page.getByTestId('calendar-groups-hint')).toHaveCount(0);
    await expect
      .poll(async () => (await ownerSql<{ h: string[] }>('SELECT dismissed_hints AS h FROM member_setting WHERE member_id = $1', [mid]))[0]?.h)
      .toContain('hint:calendar-groups');
    await page.reload();
    await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
    await expect(page.getByTestId(`occ-${g.occ}`)).toBeVisible();
    await expect(page.getByTestId('calendar-groups-hint')).toHaveCount(0);
    await mia.ctx.close();

    // neues Gerät (leere lokale Datenbank, nichts im Browser gemerkt): weggeklickt kommt per Sync mit
    const fresh = await openApp(browser, 'mia');
    await expect(fresh.page.getByTestId(`occ-${g.occ}`)).toBeVisible({ timeout: 60_000 });
    await expect(fresh.page.getByTestId('calendar-groups-hint')).toHaveCount(0);
    await fresh.ctx.close();
  } finally {
    await dropGroup(g);
    await resetHints(mid);
  }
});

test('Kalender: ohne beitretbare Gruppen kein Hinweis', async ({ browser }) => {
  const pia = await memberId(PERSONAS.pia);
  // Zu allen übrigen Gruppen hat Pia vorübergehend eine offene Anfrage: Es bleibt nichts zum Beitreten. (Mitgliedschaften
  // in allen Gruppen gingen auch, machen den ersten Sync aber so groß, dass der Test unter Last zu lange braucht.)
  const added = await ownerSql<{ id: string }>(
    `INSERT INTO rudel_join_request (id, rudel_id, member_id, status)
     SELECT gen_random_uuid(), r.id, $1, 'pending' FROM rudel r
     WHERE r.visibility IN ('open', 'request') AND r.kind = 'normal' AND r.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM rudel_membership m WHERE m.rudel_id = r.id AND m.member_id = $1)
       AND NOT EXISTS (SELECT 1 FROM rudel_join_request q WHERE q.rudel_id = r.id AND q.member_id = $1)
     RETURNING id`,
    [pia],
  );
  try {
    const s = await openApp(browser, 'pia');
    // erst wenn die Gruppenliste synchronisiert ist, ist das Fehlen des Hinweises aussagekräftig
    await viaClub(s.page, 'nav-rudel');
    await expect(s.page.getByTestId('rudel-list')).toBeVisible();
    await s.page.getByTestId('rudel-tab-discover').click();
    await expect(s.page.locator('[data-testid^="requested-"]').first()).toBeVisible({ timeout: 60_000 });
    await expect(s.page.locator('[data-testid^="join-"]')).toHaveCount(0);
    await s.page.getByTestId('nav-kalender').click();
    await expect(s.page.getByTestId('calendar')).toBeVisible();
    await expect(s.page.getByTestId('calendar-groups-hint')).toHaveCount(0);
    await s.ctx.close();
  } finally {
    await ownerSql('DELETE FROM rudel_join_request WHERE id = ANY($1)', [added.map((a) => a.id)]);
  }
});
