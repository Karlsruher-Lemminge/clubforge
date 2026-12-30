import { expect, test } from '@playwright/test';

import { fixtureId, openApp, openOccurrence, ownerSql, viaClub } from './helpers';

test('Admin: Begriff „Team“ und Mitfahrten aus → Mitglied sieht den neuen Begriff und keine Mitfahrten', async ({ browser }) => {
  const a = await openApp(browser, 'ada');
  const b = await openApp(browser, 'mia');
  const id = await fixtureId(b.page, 'E2E Mitfahrt');
  await openOccurrence(b.page, id);
  await expect(b.page.getByTestId('rides')).toBeVisible({ timeout: 60_000 });
  // Der Gruppenbegriff steht am Handy unter „Verein“: zweiter Tab neben dem offenen Termin
  const club = await b.ctx.newPage();
  await club.goto('/club');
  await expect(club.getByTestId('nav-rudel')).toContainText('Gruppen', { timeout: 60_000 });

  // Ada: Verein › Verwaltung › Verein: „Team“ statt des Standards „Gruppe“
  await viaClub(a.page, 'club-admin');
  await a.page.getByTestId('admin-verein').click();
  await a.page.getByTestId('club-tab-terms').click();
  await a.page.getByTestId('term-group-edit').click();
  await a.page.getByTestId('term-group-one').fill('Team');
  await a.page.getByTestId('term-group-other').fill('Teams');
  await a.page.getByTestId('term-group-gender-n').click();
  await a.page.getByTestId('terms-save').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Begriffe gespeichert.');

  // Module: Mitfahrten aus
  await a.page.goBack();
  await a.page.getByTestId('admin-module').click();
  await a.page.getByTestId('module-rides').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Ausgeschaltet.');
  // Schnell hintereinander, ohne auf den Sync zu warten: jedes Tippen kehrt den gesendeten Stand um
  await a.page.getByTestId('module-rides').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Eingeschaltet.');
  await a.page.getByTestId('module-rides').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Ausgeschaltet.');

  // Mia bekommt beides per Sync, ohne neu zu laden
  await expect(club.getByTestId('nav-rudel')).toContainText('Teams', { timeout: 60_000 });
  await expect(b.page.getByTestId('rides')).toHaveCount(0, { timeout: 30_000 });

  // Aufräumen: Mitfahrten wieder an, Begriffe auf den Startwert
  await a.page.getByTestId('module-rides').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Eingeschaltet.');
  await a.page.goBack();
  await a.page.getByTestId('admin-verein').click();
  await a.page.getByTestId('club-tab-terms').click();
  await a.page.getByTestId('terms-reset').click();
  await a.page.getByTestId('terms-reset-confirm').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Begriffe zurückgesetzt.');
  await expect(b.page.getByTestId('rides')).toBeVisible({ timeout: 60_000 });
  await expect(club.getByTestId('nav-rudel')).toContainText('Gruppen');

  // Protokoll (F-ADM-09): die Änderungen stehen mit Person und Zeit drin
  await a.page.goBack();
  await a.page.getByTestId('admin-audit').click();
  await a.page.getByTestId('audit-area').click();
  await a.page.getByTestId('audit-area-config').click();
  await expect(a.page.getByTestId('admin-audit').getByText('Einstellung zurückgesetzt').first()).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByTestId('admin-audit').getByText(/Ada/).first()).toBeVisible();

  // Mitglieder (F-ADM-05): sperren mit Grund, entsperren nach Rückfrage mit der Liste der offenen Sperren
  await a.page.goBack();
  await a.page.getByTestId('admin-mitglieder').click();
  await a.page.getByTestId('member-search').fill('sina.sperrprobe');
  const sina = a.page.locator('[data-testid^="member-"]').filter({ hasText: 'Sina Sperrprobe' }).first();
  await sina.click();
  await sina.getByTestId('member-block-reason').fill('E2E Sperre');
  await sina.getByTestId('member-block').click();
  await expect(sina.getByTestId('member-block-confirm')).toHaveText('Sina Sperrprobe sperren');
  await sina.getByTestId('member-block-confirm').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Gesperrt: keine Anmeldung, kein Sync.');
  await expect(sina.getByText('gesperrt', { exact: true })).toBeVisible();
  await sina.getByTestId('member-unblock').click();
  const confirm = sina.getByTestId('member-unblock-confirm');
  await expect(confirm).toContainText('Diese Sperre wird aufgehoben');
  await expect(confirm).toContainText('E2E Sperre');
  await sina.getByTestId('member-unblock-yes').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Entsperrt.');
  await expect(sina.getByTestId('member-block-reason')).toBeVisible();
  await expect(sina.getByText('gesperrt', { exact: true })).toHaveCount(0);

  // Alle Sitzungen beenden: selbst verknüpfte Anmeldewege stehen in der Rückfrage und bleiben ohne Auswahl
  const sinaId = (await ownerSql<{ id: string }>("SELECT id FROM member WHERE email = 'sina.sperrprobe@example.org'"))[0].id;
  const ways = () => ownerSql<{ n: number }>("SELECT count(*)::int AS n FROM member_identity WHERE member_id = $1 AND origin = 'login'", [sinaId]);
  await ownerSql(`INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                  SELECT gen_random_uuid(), $1, 'sina.sperrprobe@example.org', 'primary', 1
                  WHERE NOT EXISTS (SELECT 1 FROM member_email WHERE member_id = $1)`, [sinaId]);
  await ownerSql("INSERT INTO member_identity (id, provider, subject, member_id, origin) VALUES (gen_random_uuid(), 'zitadel', 'e2e-' || gen_random_uuid(), $1, 'login')", [sinaId]);
  await a.page.getByTestId('member-search').fill('sina.sperr');
  await expect(sina.getByTestId('member-end-sessions')).toBeEnabled({ timeout: 30_000 });
  await sina.getByTestId('member-end-sessions').click();
  const end = sina.getByTestId('member-end-confirm');
  await expect(end).toContainText('1 selbst verknüpfter Anmeldeweg');
  await expect(end).toContainText('Kalender-Link bleibt gültig');
  await end.getByTestId('member-end-yes').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Sitzungen beendet; die Person muss sich neu anmelden.');
  expect((await ways())[0].n).toBe(1);
  await sina.getByTestId('member-end-sessions').click();
  await end.getByTestId('member-end-unlink').click();
  await end.getByTestId('member-end-yes').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Sitzungen beendet, selbst verknüpfte Anmeldewege gelöst.');
  expect((await ways())[0].n).toBe(0);
  await expect(sina.getByTestId('member-end-sessions')).toBeDisabled();

  // Suche neu indizieren: Auftrag an den Worker, die Seite zeigt den Stand
  await a.page.goBack();
  await a.page.getByTestId('admin-suche').click();
  await a.page.getByTestId('reindex-run').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Auftrag angenommen.');
  await expect(a.page.getByTestId('reindex-status')).toContainText('Zuletzt neu indiziert', { timeout: 30_000 });
  await a.ctx.close();
  await b.ctx.close();
});

test('Admin: Warnung, solange nur eine Person den Verein verwaltet', async ({ browser }) => {
  const tom = (await ownerSql<{ id: string }>("SELECT id FROM member WHERE email = 'tom.trainer@example.org'"))[0].id;
  const a = await openApp(browser, 'ada');
  try {
    // Im Testverein ist Ada die einzige Vereins-Admin-Person
    await viaClub(a.page, 'club-admin');
    const warning = a.page.getByTestId('single-admin-warning');
    const todo = a.page.getByTestId('admin-setup-second_admin');
    await expect(todo).toBeVisible({ timeout: 30_000 });

    // Mitgliederquelle: echter Eintrag mit Stand statt Platzhalter, führt auf ihre Seite
    const source = a.page.getByTestId('admin-quelle');
    await expect(source).toContainText(/von Hand angelegt|Abgleich|Abgeglichen/, { timeout: 30_000 });
    await expect(source).not.toContainText('eigene Funktion');
    await source.click();
    await expect(a.page.getByTestId('member-source-admin')).toBeVisible();
    await a.page.goBack();
    await a.page.getByTestId('admin-mitglieder').click();
    await expect(warning).toContainText('mindestens zwei Vereins-Admins');

    // Tom wird Vereins-Admin: die Warnung verschwindet hier und in der Übersicht
    await a.page.getByTestId('member-search').fill('tom.trainer');
    const card = a.page.getByTestId(`member-${tom}`);
    await card.click();
    await card.getByTestId('member-admin').click();
    await card.getByTestId('member-admin-yes').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Ist jetzt Vereins-Admin.');
    await expect(warning).toHaveCount(0);
    await a.page.goBack();
    await expect(a.page.getByTestId('admin-home')).toBeVisible();
    await expect(a.page.getByTestId('admin-areas')).toBeVisible();
    await expect(todo).toHaveCount(0);

    // Recht wieder entziehen: die Warnung ist zurück
    await a.page.getByTestId('admin-mitglieder').click();
    await a.page.getByTestId('member-search').fill('tom.trainer');
    await card.click();
    await card.getByTestId('member-admin').click();
    await card.getByTestId('member-admin-yes').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Ist kein Vereins-Admin mehr.');
    await expect(warning).toBeVisible();
  } finally {
    await ownerSql('UPDATE member SET is_club_admin = false WHERE id = $1', [tom]);
    await a.ctx.close();
  }
});

test('Admin: Ort löschen fragt nach; „Abbrechen“ lässt ihn stehen, Bestätigen löscht ihn', async ({ browser }) => {
  const name = `E2E Ort ${Date.now()}`;
  const a = await openApp(browser, 'ada');
  try {
    await viaClub(a.page, 'club-admin');
    await a.page.getByTestId('admin-orte').click();
    await a.page.getByTestId('place-add').click();
    await a.page.getByTestId('place-name').fill(name);
    await a.page.getByTestId('place-save').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Ort gespeichert.');
    const row = a.page.locator('[data-testid^="place-"]', { hasText: name });
    await expect(row).toHaveCount(1, { timeout: 30_000 });

    // Erster Tipp löscht nicht, sondern fragt; „Abbrechen“ lässt den Ort stehen
    await row.click();
    await a.page.getByTestId('place-delete').click();
    await expect(a.page.getByTestId('place-delete-confirm')).toHaveText('Ort endgültig löschen');
    await a.page.getByTestId('place-delete-cancel').click();
    await expect(a.page.getByTestId('place-delete-confirm')).toHaveCount(0);
    await expect(a.page.getByTestId('place-delete')).toBeVisible();
    await expect(row).toHaveCount(1);
    expect(await ownerSql(`SELECT 1 FROM place WHERE name = $1`, [name])).toHaveLength(1);

    // Bestätigen löscht ihn
    await a.page.getByTestId('place-delete').click();
    await a.page.getByTestId('place-delete-confirm').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Ort gelöscht.');
    await expect(row).toHaveCount(0, { timeout: 30_000 });
    expect(await ownerSql(`SELECT 1 FROM place WHERE name = $1`, [name])).toHaveLength(0);
  } finally {
    await ownerSql(`DELETE FROM place WHERE name = $1`, [name]);
    await a.ctx.close();
  }
});

test('Anmeldung: Mit aktivem Google lässt sich der Link per Mail nicht abschalten', async ({ browser }) => {
  const id = 'e2e-google';
  await ownerSql('DELETE FROM auth_provider WHERE id = $1', [id]);
  await ownerSql(
    `INSERT INTO auth_provider (id, type, template, label, issuer, client_id, enabled)
     VALUES ($1, 'oidc', 'google', 'Google', 'https://accounts.google.com', 'cid', true)`,
    [id],
  );
  const a = await openApp(browser, 'ada');
  try {
    await a.page.goto('/admin/sign-in');
    await expect(a.page.getByTestId('auth-email')).toContainText('Google oder Microsoft ist aktiv', { timeout: 60_000 });
    await expect(a.page.getByTestId('auth-email').getByRole('switch').first()).toBeDisabled();
    await expect(a.page.getByTestId('auth-email-social-no-smtp')).toHaveCount(0);

    // ohne Mailversand (der Stack hat einen): deutliche Warnung statt des kleinen Hinweises
    await a.page.route('**/api/v1/admin/auth-providers', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), smtp: false } });
    });
    await a.page.reload();
    await expect(a.page.getByTestId('auth-email-social-no-smtp')).toContainText('verschickt keine Mails', { timeout: 60_000 });
    await expect(a.page.getByTestId('auth-email-no-smtp')).toHaveCount(0);
  } finally {
    await ownerSql('DELETE FROM auth_provider WHERE id = $1', [id]);
    await a.ctx.close();
  }
});

test('Speicher pro Person: Ada stellt ihn ein, Ungültiges lässt sich nicht speichern', async ({ browser }) => {
  const saved = () => ownerSql<{ value: unknown }>(`SELECT value FROM club_setting WHERE key = 'files'`).then((r) => r[0]?.value);
  await ownerSql(`DELETE FROM club_setting WHERE key = 'files'`);
  const { ctx, page } = await openApp(browser, 'ada');
  await page.goto('/admin/defaults');
  await page.getByTestId('def-topic-files-toggle').click({ timeout: 60_000 });
  const field = page.getByTestId('def-person-gb');
  await expect(field).toHaveValue('2', { timeout: 60_000 });
  for (const bad of ['', '0', '1001', '2,5']) {
    await field.fill(bad);
    await expect(page.getByTestId('def-person-gb-error')).toContainText('von 1 bis 1000');
    await expect(page.getByTestId('def-person-gb-save')).toBeDisabled();
  }
  await field.fill('5');
  await page.getByTestId('def-person-gb-save').click();
  await expect(page.getByTestId('admin-done')).toHaveText('Speicher pro Person: 5 GB.');
  await expect.poll(saved).toEqual({ person_gb: 5 });
  await ownerSql(`DELETE FROM club_setting WHERE key = 'files'`);
  await ctx.close();
});
