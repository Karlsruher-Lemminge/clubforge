import { expect, test } from '@playwright/test';

import { authFile, gotoCalendar, ownerSql, PERSONAS, synced } from './helpers';

test.describe.configure({ timeout: 240_000 });

/**
 * Erster Start auf einem neuen Gerät: Bis zur ersten vollständigen Synchronisation zeigt der Kalender einen Ladezustand
 * (statt „keine Termine“ und „noch in keiner Gruppe“). Danach bleibt, wer das Onboarding erledigt hat, im Kalender; die
 * Begrüßung kam früher gelegentlich trotzdem, weil die beobachtete Abfrage nach dem Sync noch das leere Ergebnis hatte
 * (am häufigsten bei kleinem Sync). Pia hier ganz ohne Gruppen: auch ohne Gruppen-Buckets wird der Sync „aktuell“.
 */
test('Erster Start: Ladezustand bis zum ersten Sync, ohne Gruppen „aktuell“, keine Begrüßung bei erledigtem Onboarding', async ({ browser }) => {
  const [{ id: pia }] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.pia]);
  const [{ done }] = await ownerSql<{ done: boolean }>('SELECT onboarded_at IS NOT NULL AS done FROM member_setting WHERE member_id = $1', [pia]);
  expect(done, 'Seed: Onboarding für Pia erledigt (seed onboarding)').toBe(true);
  const saved = await ownerSql('DELETE FROM rudel_membership WHERE member_id = $1 RETURNING *', [pia]);
  try {
    // mehrere frische Geräte, denn der frühere Fehler trat nur in einem Teil der Starts auf
    for (let run = 0; run < 4; run++) {
      const ctx = await browser.newContext({
        storageState: authFile('pia'),
        ignoreHTTPSErrors: true,
        locale: 'de-DE',
        timezoneId: 'Europe/Berlin',
        viewport: { width: 390, height: 844 },
        baseURL: process.env.CF_BASE_URL,
      });
      const page = await ctx.newPage();
      // Beim ersten Gerät den Token zurückhalten: Der Sync startet erst danach, der Ladezustand ist sicher zu sehen
      let release = () => {};
      if (run === 0) {
        const held = new Promise<void>((r) => (release = r));
        await page.route('**/api/v1/auth/token', async (route) => {
          await held;
          await route.continue();
        });
      }
      await page.goto('/');
      if (run === 0) {
        await expect(page.getByTestId('first-sync')).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId('first-sync-text')).toContainText('Deine Daten werden geladen');
        await expect(page.getByTestId('calendar-groups-hint')).toHaveCount(0);
        release();
      }
      await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
      await synced(page);
      await expect(page.getByTestId('first-sync')).toHaveCount(0);
      expect(new URL(page.url()).pathname).toBe('/');
      await gotoCalendar(page);
      // ohne Gruppen: die Erklärung im Kalender statt der Begrüßung
      await expect(page.getByTestId('calendar-groups-hint')).toBeVisible();
      await page.waitForTimeout(3000);
      expect(new URL(page.url()).pathname, `Durchlauf ${run + 1}`).toBe('/kalender');
      await expect(page.getByTestId('onboarding')).toHaveCount(0);
      await ctx.close();
    }
  } finally {
    for (const r of saved)
      await ownerSql('INSERT INTO rudel_membership SELECT * FROM json_populate_record(NULL::rudel_membership, $1) ON CONFLICT DO NOTHING', [
        JSON.stringify(r),
      ]);
  }
});
