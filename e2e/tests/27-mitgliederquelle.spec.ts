import { expect, test } from '@playwright/test';

import { openApp, ownerSql } from './helpers';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

// Probelauf im Web (F-ADM-03): Ada wählt CSV als Quelle, der Worker rechnet die Vorschau. Gegen den Testverein greift der
// Löschschutz (fast alle fehlen in der Datei): Die Vorschau zeigt das, Übernehmen geht erst mit Bestätigung. Der Test
// übernimmt nichts und stellt die Quelle danach wieder her.
test('Mitgliederquelle: Ada macht einen CSV-Probelauf mit Vorschau, Mia sieht die Seite nicht', async ({ browser }) => {
  const [before] = await ownerSql<{ kind: string; config: string; changed: string; now: string }>(
    `SELECT kind, config::text AS config, config_changed_at::text AS changed, now()::text AS now FROM member_source`,
  );
  const ada = await openApp(browser, 'ada', { width: 1280, height: 900 });
  try {
    await ada.page.goto('/verein');
    await ada.page.getByTestId('profile-admin-member-source').click();
    await expect(ada.page.getByTestId('member-source-admin')).toBeVisible();
    await ada.page.getByTestId('ms-kind-csv').click();
    await ada.page.getByTestId('ms-save').click();
    await expect(ada.page.getByTestId('ms-done')).toContainText('Gespeichert');

    await ada.page.getByTestId('ms-csv').fill(
      'externe_id;vorname;nachname;status;eintrittsjahr;email;email_2;abteilungen\n' +
        'E2E-1;Erika;Beispiel;aktiv;2020;erika.e2e@example.org;;Triathlon\n',
    );
    await ada.page.getByTestId('ms-dry-run').click();
    await expect(ada.page.getByTestId('ms-report')).toBeVisible({ timeout: 90_000 });
    await expect(ada.page.getByTestId('ms-report-summary')).toContainText('fertig');
    await expect(ada.page.getByTestId('ms-report-summary')).toContainText('1 neu');
    await expect(ada.page.getByTestId('ms-report-guard')).toContainText('Löschschutz');
    await expect(ada.page.getByTestId('ms-report-new')).toContainText('Erika Beispiel');
    await expect(ada.page.getByTestId('ms-report-deactivate')).toBeVisible();
    // Übernehmen erst nach Bestätigung der Deaktivierungen
    await expect(ada.page.getByTestId('ms-apply')).toBeDisabled();
    await expect(ada.page.getByTestId('ms-confirm')).toBeVisible();
    await expect(ada.page.getByTestId('ms-runs')).toContainText('Probelauf');
  } finally {
    await ownerSql(`UPDATE member_source SET kind = $1, config = $2::jsonb, enabled = false, config_changed_at = $3 WHERE id = 1`, [
      before.kind,
      before.config,
      before.changed,
    ]);
    await ownerSql(`DELETE FROM sync_run WHERE created_at >= $1`, [before.now]);
    await ada.ctx.close();
  }

  const mia = await openApp(browser, 'mia');
  await mia.page.goto('/admin/mitgliederquelle');
  await expect(mia.page.getByTestId('member-source-admin')).toContainText('nur für Vereins-Admins');
  await mia.ctx.close();
});
