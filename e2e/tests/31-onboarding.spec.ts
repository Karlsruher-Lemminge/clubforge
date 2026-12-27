import { expect, test } from '@playwright/test';

import { authFile, ownerSql, PERSONAS } from './helpers';

/** 1 × 1 Pixel PNG; der Server kodiert es als WebP neu (wie in 25-anhaenge). */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const setting = async () =>
  (await ownerSql<{ onboarded_at: Date | null; digest: string }>(
    'SELECT s.onboarded_at, s.digest FROM member_setting s JOIN member m ON m.id = s.member_id WHERE m.email = $1',
    [PERSONAS.ole],
  ))[0];

const shownName = async () => (await ownerSql<{ display_name: string }>('SELECT display_name FROM member WHERE email = $1', [PERSONAS.ole]))[0]?.display_name;

test('Onboarding: beim ersten Login einmal, jeder Schritt überspringbar, im Profil erneut aufrufbar', async ({ browser }) => {
  // Ole gilt als neu: Merker zurücksetzen (der Seed setzt ihn für alle)
  await ownerSql(
    `UPDATE member_setting SET onboarded_at = NULL, digest = 'weekly' WHERE member_id = (SELECT id FROM member WHERE email = $1)`,
    [PERSONAS.ole],
  );
  const before = await shownName();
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

    // Nach dem ersten Sync geht es zur Begrüßung mit Namen
    await expect(page.getByTestId('onboarding')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('onboarding-hello')).toContainText('Willkommen');
    await expect(page.getByTestId('onboarding-name')).not.toHaveValue('');
    // „Weiter“ ohne „Namen speichern“ behält den geänderten Namen
    await page.getByTestId('onboarding-name').fill('Ole Test');
    await page.getByTestId('onboarding-next').click();
    await expect.poll(shownName, { timeout: 30_000 }).toBe('Ole Test');
    await page.getByTestId('onboarding-step-hello').click();
    await expect(page.getByTestId('onboarding-name')).toHaveValue('Ole Test');
    await page.getByTestId('onboarding-name').fill(before!);
    await page.getByTestId('onboarding-next').click();
    await expect.poll(shownName, { timeout: 30_000 }).toBe(before);

    // Profilbild (AK2, nur mit Anhängen): hochladen, danach lässt es sich ändern oder entfernen
    await expect(page.getByTestId('onboarding-photo')).toBeVisible();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('profile-photo-upload').click();
    await (await chooser).setFiles({ name: 'ole.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByTestId('profile-photo-remove')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('onboarding-next').click();

    // Rudel entdecken: Vorschläge mit „Beitreten“ bzw. „Anfragen“, passende Abteilung zuerst
    await expect(page.getByTestId('onboarding-rudel')).toBeVisible();
    await expect(page.locator('[data-testid^="onboarding-join-"]').first()).toBeVisible();
    await page.getByTestId('onboarding-next').click();

    // Benachrichtigungen: Knopf oder Hinweis, überspringbar
    await expect(page.getByTestId('onboarding-push')).toBeVisible();
    await page.getByTestId('onboarding-next').click();

    // Mail-Zusammenfassung wählen, fertig
    await expect(page.getByTestId('onboarding-mail')).toBeVisible();
    await page.getByTestId('digest-daily').click();
    await page.getByTestId('onboarding-next').click();
    await expect(page.getByTestId('home')).toBeVisible();
    await expect.poll(async () => (await setting())?.digest, { timeout: 30_000 }).toBe('daily');
    // eigener Command nach der Wahl; kommt ggf. etwas später an als `notification_digest.set`
    await expect.poll(async () => (await setting())?.onboarded_at ?? null, { timeout: 30_000 }).not.toBeNull();

    // Einmalig: neu laden führt nicht wieder hin
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
    await expect(page.getByTestId('onboarding')).toHaveCount(0);

    // Im Profil erneut aufrufbar und mit einem Tipp übersprungen
    await page.getByTestId('nav-profil').click();
    await page.getByTestId('profile-onboarding-open').click();
    await expect(page.getByTestId('onboarding-hello')).toBeVisible();
    await page.getByTestId('onboarding-skip-all').click();
    await expect(page.getByTestId('home')).toBeVisible();
  } finally {
    await ownerSql('UPDATE member SET display_name = $2 WHERE email = $1', [PERSONAS.ole, before]);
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
