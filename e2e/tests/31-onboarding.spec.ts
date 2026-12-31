import { expect, test } from '@playwright/test';

import { authFile, openApp, ownerSql, PERSONAS } from './helpers';

/** 1 × 1 Pixel PNG; der Server kodiert es als WebP neu (wie in 25-anhaenge). */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const setting = async () =>
  (await ownerSql<{ onboarded_at: Date | null; digest: string; dismissed_hints: string[] }>(
    'SELECT s.onboarded_at, s.digest, s.dismissed_hints FROM member_setting s JOIN member m ON m.id = s.member_id WHERE m.email = $1',
    [PERSONAS.ole],
  ))[0];

const shownName = async () => (await ownerSql<{ display_name: string }>('SELECT display_name FROM member WHERE email = $1', [PERSONAS.ole]))[0]?.display_name;

const memberships = (rudel: string) => ownerSql(`SELECT 1 FROM rudel_membership WHERE rudel_id = $1 AND member_id = (SELECT id FROM member WHERE email = $2)`, [rudel, PERSONAS.ole]);
const setHints = (hints: string[]) => ownerSql(`UPDATE member_setting SET dismissed_hints = $2::jsonb WHERE member_id = (SELECT id FROM member WHERE email = $1)`, [PERSONAS.ole, JSON.stringify(hints)]);

test('Onboarding: beim ersten Login einmal, jeder Schritt überspringbar, im Profil erneut aufrufbar', async ({ browser }) => {
  // Ole gilt als neu: Merker zurücksetzen (der Seed setzt ihn für alle)
  await ownerSql(
    `UPDATE member_setting SET onboarded_at = NULL, digest = 'weekly' WHERE member_id = (SELECT id FROM member WHERE email = $1)`,
    [PERSONAS.ole],
  );
  const before = await shownName();
  const [group] = await ownerSql<{ id: string }>(
    `SELECT r.id FROM rudel r WHERE r.visibility = 'open' AND r.kind = 'normal' AND r.archived_at IS NULL AND NOT EXISTS
       (SELECT 1 FROM rudel_membership x WHERE x.rudel_id = r.id AND x.member_id = (SELECT id FROM member WHERE email = $1)) ORDER BY r.name LIMIT 1`,
    [PERSONAS.ole],
  );
  const hints = (await setting())?.dismissed_hints ?? [];
  // Ohne openApp: die Begrüßung kommt direkt nach dem ersten Sync, noch bevor der Kalender „aktuell“ meldet
  const ctx = await browser.newContext({
    storageState: authFile('ole'),
    ignoreHTTPSErrors: true,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    viewport: { width: 390, height: 844 },
    baseURL: process.env.CF_BASE_URL,
  });
  try {
    const page = await ctx.newPage();
    await page.goto('/');

    // Nach dem ersten Sync geht es zur Begrüßung mit Namen, ohne die Navigation der App
    await expect(page.getByTestId('onboarding')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('onboarding-hello')).toContainText('Willkommen');
    await expect(page.getByTestId('nav-chats')).toHaveCount(0);
    const progress = page.getByTestId('onboarding-progress');
    await expect(progress).toHaveAttribute('aria-valuenow', '1');
    await expect(page.getByTestId('onboarding-name')).not.toHaveValue('');

    // Profilbild (AK2, nur mit Anhängen): wählen, zuschneiden, danach lässt es sich entfernen
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('profile-photo-upload').click();
    await (await chooser).setFiles({ name: 'ole.png', mimeType: 'image/png', buffer: PNG });
    await page.getByTestId('image-crop-done').click();
    await expect(page.getByTestId('profile-photo-remove')).toBeVisible({ timeout: 30_000 });

    // „Weiter“ behält den geänderten Namen, „Zurück“ zeigt ihn wieder
    await page.getByTestId('onboarding-name').fill('Ole Test');
    await page.getByTestId('onboarding-next').click();
    await expect.poll(shownName, { timeout: 30_000 }).toBe('Ole Test');
    await page.getByTestId('onboarding-back').click();
    await expect(page.getByTestId('onboarding-name')).toHaveValue('Ole Test');
    await page.getByTestId('onboarding-name').fill(before!);
    await page.getByTestId('onboarding-next').click();
    await expect.poll(shownName, { timeout: 30_000 }).toBe(before);

    // Gruppen: antippen, mit einem Knopf beitreten; wieder abgewählt heißt der Knopf „Weiter“
    await expect(page.getByTestId('onboarding-rudel')).toBeVisible();
    const pick = page.getByTestId(`onboarding-pick-${group.id}`);
    // Lange Listen sind eingeklappt, keine Gruppe fällt weg
    await expect(page.locator('[data-testid^="onboarding-pick-"]').first()).toBeVisible();
    for (const list of ['match', 'rudel']) {
      const all = page.getByTestId(`onboarding-${list}-all`);
      if (await all.isVisible()) await all.click();
    }
    await pick.click();
    await expect(pick).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('onboarding-next')).toHaveText('Beitreten');
    await pick.click();
    await expect(page.getByTestId('onboarding-next')).toHaveText('Weiter');
    await pick.click();
    await page.getByTestId('onboarding-next').click();
    await expect.poll(async () => (await memberships(group.id)).length, { timeout: 30_000 }).toBe(1);

    // Zurück: Die Gruppe steht jetzt unter „Da bist du schon dabei“; dort abgewählt heißt austreten
    await expect(page.getByTestId('onboarding-push')).toBeVisible();
    await page.getByTestId('onboarding-back').click();
    const joined = page.getByTestId('onboarding-joined').getByTestId(`onboarding-pick-${group.id}`);
    await expect(joined).toHaveAttribute('aria-checked', 'true');
    await joined.click();
    await expect(page.getByTestId('onboarding-next')).toHaveText('Übernehmen');
    await page.getByTestId('onboarding-next').click();
    await expect.poll(async () => (await memberships(group.id)).length, { timeout: 30_000 }).toBe(0);

    // Benachrichtigungen: Knopf oder Hinweis, überspringbar
    await expect(page.getByTestId('onboarding-push')).toBeVisible();
    // Der Testbrowser lehnt ab: Hinweis im Klartext, danach geht es nur weiter
    if (await page.getByTestId('onboarding-aside').isVisible()) await page.getByTestId('onboarding-next').click();
    await expect(page.getByTestId('onboarding-push-denied')).toContainText('nicht erlaubt');
    await expect(page.getByTestId('onboarding-aside')).toHaveCount(0);
    await page.getByTestId('onboarding-next').click();

    // Kalender öffnet das Abo gleich hier; Mail-Zusammenfassung wählen, fertig
    await expect(page.getByTestId('onboarding-mail')).toBeVisible();
    await expect(progress).toHaveAttribute('aria-valuenow', '4');
    await page.getByTestId('onboarding-ical').click();
    await expect(page.getByTestId('ical')).toBeVisible();
    await page.getByTestId('onboarding-ical-sheet-close').click();
    await page.getByTestId('digest-daily').click();
    await page.getByTestId('onboarding-next').click();
    await expect(page.getByTestId('home')).toBeVisible();
    await expect.poll(async () => (await setting())?.digest, { timeout: 30_000 }).toBe('daily');
    // eigener Command nach der Wahl; kommt ggf. etwas später an als `notification_digest.set`
    await expect.poll(async () => (await setting())?.onboarded_at ?? null, { timeout: 30_000 }).not.toBeNull();
    // Zu Ende gegangen: „Heute“ erinnert nicht noch einmal
    await expect.poll(async () => (await setting())?.dismissed_hints, { timeout: 30_000 }).toContain('hint:setup');

    // Einmalig: neu laden führt nicht wieder hin
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
    await expect(page.getByTestId('onboarding')).toHaveCount(0);
    await expect(page.getByTestId('home-setup')).toHaveCount(0);

    // Im Profil erneut aufrufbar und mit einem Tipp übersprungen
    await page.getByTestId('nav-profil').click();
    await page.getByTestId('profile-onboarding-open').click();
    await expect(page.getByTestId('onboarding-hello')).toBeVisible();
    await page.getByTestId('onboarding-skip-all').click();
    await expect(page.getByTestId('home')).toBeVisible();
  } finally {
    await ownerSql('UPDATE member SET display_name = $2 WHERE email = $1', [PERSONAS.ole, before]);
    await ownerSql(`DELETE FROM rudel_membership WHERE rudel_id = $1 AND member_id = (SELECT id FROM member WHERE email = $2)`, [group.id, PERSONAS.ole]);
    await setHints(hints);
    // auch bei einem Fehler: Ole wieder als eingeführt, sonst landen spätere Tests mit Ole in der Begrüßung; ohne Bild
    await ownerSql(
      `DELETE FROM attachment WHERE owner_type = 'member' AND owner_id = (SELECT id FROM member WHERE email = $1)`,
      [PERSONAS.ole],
    );
    await ownerSql(
      `UPDATE member_setting SET digest = 'weekly', onboarded_at = coalesce(onboarded_at, now())
       WHERE member_id = (SELECT id FROM member WHERE email = $1)`,
      [PERSONAS.ole],
    );
    await ctx.close();
  }
});

test('Onboarding: nach „Später“ erinnert „Heute“ an das Bild, bis zum Wegtippen; am Rechner eine Karte ohne Seitenleiste', async ({ browser }) => {
  const hints = (await setting())?.dismissed_hints ?? [];
  // Die einmaligen Hinweise davor gelten als gesehen
  await setHints(['hint:home-nav', 'hint:read-receipts']);
  const { ctx, page } = await openApp(browser, 'ole', { width: 1280, height: 800 });
  try {
    await page.goto('/welcome');
    await expect(page.getByTestId('onboarding-card')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('nav-chats')).toHaveCount(0);
    await page.getByTestId('onboarding-skip-all').click();
    await expect(page.getByTestId('home-setup')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('nav-chats')).toBeVisible();
    await page.getByTestId('home-setup-dismiss').click();
    await expect(page.getByTestId('home-setup')).toHaveCount(0);
    await expect.poll(async () => (await setting())?.dismissed_hints, { timeout: 30_000 }).toContain('hint:setup');
  } finally {
    await setHints(hints);
    await ctx.close();
  }
});

test('Klarnamen: der Name kommt aus der Mitgliederverwaltung und ist in Einführung und Profil fest', async ({ browser }) => {
  // Einschalten schreibt die Namen aller um; danach steht wieder, was vorher da war
  const names = await ownerSql<{ id: string; n: string }>('SELECT id, display_name AS n FROM member');
  const admin = await openApp(browser, 'ada');
  const ole = await openApp(browser, 'ole');
  const sw = admin.page.getByTestId('def-real-names');
  try {
    const [me] = await ownerSql<{ full: string }>(`SELECT first_name || ' ' || last_name AS full FROM member WHERE email = $1`, [PERSONAS.ole]);
    await admin.page.goto('/admin/defaults');
    await admin.page.getByTestId('def-topic-members').click();
    await sw.click();
    await expect.poll(shownName, { timeout: 30_000 }).toBe(me.full);

    await ole.page.goto('/welcome');
    await expect(ole.page.getByTestId('onboarding-name-fixed')).toContainText(me.full, { timeout: 60_000 });
    await expect(ole.page.getByTestId('onboarding-name')).toHaveCount(0);
    await ole.page.goto('/profile/edit');
    await ole.page.getByTestId('pf-display-name').click();
    await expect(ole.page.getByTestId('pf-display-name-fixed')).toBeVisible();
  } finally {
    await ownerSql(`DELETE FROM club_setting WHERE key = 'real_names'`);
    for (const m of names) await ownerSql('UPDATE member SET display_name = $2 WHERE id = $1 AND display_name <> $2', [m.id, m.n]);
    await admin.ctx.close();
    await ole.ctx.close();
  }
});

test('Mitgliederverwaltung: Mit hinterlegter Adresse wird das Wort zum Mail-Link', async ({ browser }) => {
  const admin = await openApp(browser, 'ada');
  const ole = await openApp(browser, 'ole');
  const link = ole.page.getByTestId('profile-ev-hint').getByTestId('office-link');
  const field = admin.page.getByTestId('def-office');
  try {
    await ole.page.goto('/profile/edit');
    await expect(ole.page.getByTestId('profile-ev-hint')).toBeVisible();
    await expect(link).toHaveCount(0);

    await admin.page.goto('/admin/defaults');
    await admin.page.getByTestId('def-topic-members').click();
    await field.fill('mitglieder');
    await expect(admin.page.getByTestId('def-office-error')).toBeVisible();
    await field.fill('mitglieder@example.org');
    await admin.page.getByTestId('def-office-save').click();
    await expect(link).toHaveAttribute('href', 'mailto:mitglieder@example.org', { timeout: 30_000 });
    await expect(ole.page.getByTestId('profile-ev-hint')).toHaveText('Änderungen bitte an die Mitgliederverwaltung.');

    // Vor der Anmeldung bleibt es beim Wort, und auch das Manifest verrät die Adresse nicht
    const guest = await browser.newContext();
    const page = await guest.newPage();
    await page.goto('/login?error=not_member');
    await expect(page.getByTestId('login-error')).toContainText('Mitgliederverwaltung');
    await expect(page.getByTestId('office-link')).toHaveCount(0);
    await page.waitForTimeout(6_000); // der Server hält die Konfiguration 5 s im Speicher
    const manifest = await page.request.get('/.well-known/clubforge.json');
    expect(manifest.ok()).toBe(true);
    expect(await manifest.text()).not.toContain('mitglieder@example.org');
    await guest.close();

    // Mit einer Seite zur Selbstbedienung führt der Link dorthin
    await admin.page.getByTestId('def-office-url').fill('https://portal.example.org/ich');
    await admin.page.getByTestId('def-office-save').click();
    await expect(link).toHaveAttribute('href', 'https://portal.example.org/ich', { timeout: 30_000 });
    await expect(ole.page.getByTestId('profile-ev-hint')).toHaveText('Änderungen machst du selbst in der Mitgliederverwaltung.');

    await admin.page.getByTestId('def-office-url').fill('');
    await field.fill('');
    await admin.page.getByTestId('def-office-save').click();
    await expect(link).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await ownerSql(`DELETE FROM club_setting WHERE key = 'member_office'`);
    await admin.ctx.close();
    await ole.ctx.close();
  }
});
