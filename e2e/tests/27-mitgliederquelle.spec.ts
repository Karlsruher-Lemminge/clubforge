import { expect, test } from '@playwright/test';

import { openApp, ownerSql } from './helpers';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

// Einrichtung im Web (F-ADM-03): Ada wählt CSV, ordnet Spalten und Gruppen zu, der Worker rechnet die Vorschau. Gegen den
// Testverein greift der Löschschutz (fast alle fehlen in der Datei): Übernehmen geht erst mit Bestätigung. Der Test übernimmt
// nichts und stellt die Quelle danach wieder her.
const keepSource = async () => {
  const [before] = await ownerSql<{ kind: string; config: string; changed: string; now: string }>(
    `SELECT kind, config::text AS config, config_changed_at::text AS changed, now()::text AS now FROM member_source`,
  );
  return async () => {
    await ownerSql(`UPDATE member_source SET kind = $1, config = $2::jsonb, enabled = false, config_changed_at = $3 WHERE id = 1`, [
      before.kind,
      before.config,
      before.changed,
    ]);
    await ownerSql(`DELETE FROM sync_run WHERE created_at >= $1`, [before.now]);
  };
};

test('Mitgliederquelle: Ada richtet eine CSV mit eigenen Überschriften ein, Mia sieht die Seite nicht', async ({ browser }) => {
  const restore = await keepSource();
  // Noch nie übernommen: Die Seite beginnt mit der Einrichtung
  await ownerSql(`UPDATE member_source SET kind = 'none', config = '{}'::jsonb WHERE id = 1`);
  const ada = await openApp(browser, 'ada', { width: 1280, height: 900 });
  const p = ada.page;
  try {
    await p.goto('/admin');
    await p.getByTestId('admin-quelle').click();
    await expect(p.getByTestId('ms-source')).toBeVisible();
    await p.getByTestId('ms-kind-csv').click();
    await expect(p.getByTestId('ms-next')).toBeDisabled();
    await p.getByTestId('ms-csv').fill('Mitgliedsnummer;Vorname;Nachname;Kontakt;Sparte\nE2E-1;Erika;Beispiel;erika.e2e@example.org;Triathlon\n');
    await p.getByTestId('ms-next').click();

    // Drei Spalten erkennt der Server, die Adresse ordnet Ada zu
    await expect(p.getByTestId('ms-column-externe_id')).toContainText('Mitgliedsnummer');
    await expect(p.getByTestId('ms-column-email')).toContainText('fehlt');
    await expect(p.getByTestId('ms-next')).toBeDisabled();
    await p.getByTestId('ms-column-email').click();
    await p.getByTestId('ms-column-email-Kontakt').click();
    if (!(await p.getByTestId('ms-column-abteilungen').innerText()).includes('Sparte')) {
      await p.getByTestId('ms-column-abteilungen').click();
      await p.getByTestId('ms-column-abteilungen-Sparte').click();
    }
    await p.getByTestId('ms-next').click();

    await expect(p.getByTestId('ms-group-0')).toContainText('Triathlon', { timeout: 90_000 });
    await p.getByTestId('ms-next').click();

    await expect(p.getByTestId('ms-preview')).toBeVisible({ timeout: 90_000 });
    await expect(p.getByTestId('ms-number-new')).toContainText('1');
    await expect(p.getByTestId('ms-apply')).toBeDisabled();
    await expect(p.getByTestId('ms-confirm')).toBeVisible();
    await p.getByTestId('ms-details').click();
    await expect(p.getByTestId('ms-report-guard')).toContainText('Löschschutz');
    await expect(p.getByTestId('ms-report-new')).toContainText('Erika Beispiel');
    await p.getByTestId('ms-back').click();
    await expect(p.getByTestId('ms-groups')).toBeVisible();
  } finally {
    await restore();
    await ada.ctx.close();
  }

  const mia = await openApp(browser, 'mia');
  await mia.page.goto('/admin/mitgliederquelle');
  await expect(mia.page.getByTestId('member-source-admin')).toContainText('nur für Vereins-Admins');
  await mia.ctx.close();
});

test('Mitgliederquelle im Alltag: Zahlen, Aufgaben und Adresse prüfen', async ({ browser }) => {
  const restore = await keepSource();
  await ownerSql(`UPDATE member_source SET kind = 'csv', config = '{}'::jsonb WHERE id = 1`);
  await ownerSql(`INSERT INTO sync_run (id, source, dry_run, trigger, status, started_at, finished_at, stats)
                  VALUES (gen_random_uuid(), 'csv', false, 'manual', 'ok', now(), now(), '{"unchanged": 3}')`);
  const ada = await openApp(browser, 'ada', { width: 390, height: 844 });
  const p = ada.page;
  try {
    await p.goto('/admin/mitgliederquelle');
    await expect(p.getByTestId('ms-state')).toContainText('CSV');
    await expect(p.getByTestId('ms-access')).toContainText('waren schon da');
    await p.getByTestId('ms-probe').fill('ada.admin@example.org');
    await p.getByTestId('ms-probe-go').click();
    await expect(p.getByTestId('ms-probe-result')).toContainText('Ja: Ada');
    await p.getByTestId('ms-probe').fill('niemand@example.org');
    await p.getByTestId('ms-probe-go').click();
    await expect(p.getByTestId('ms-probe-result')).toContainText('bei keinem Mitglied');
    await p.getByTestId('ms-edit').click();
    await expect(p.getByTestId('ms-source')).toBeVisible();
    await p.getByTestId('ms-cancel').click();
    await expect(p.getByTestId('ms-everyday')).toBeVisible();
  } finally {
    await restore();
    await ada.ctx.close();
  }
});

test('Geteilte Adresse: Ada legt fest, wer sie benutzt, und hebt es wieder auf', async ({ browser }) => {
  const restore = await keepSource();
  const email = 'familie.beispiel@example.org';
  await ownerSql(`UPDATE member_source SET kind = 'csv', config = '{}'::jsonb WHERE id = 1`);
  await ownerSql(`INSERT INTO sync_run (id, source, dry_run, trigger, status, started_at, finished_at, stats)
                  VALUES (gen_random_uuid(), 'csv', false, 'manual', 'ok', now(), now(), '{"unchanged": 3}')`);
  await ownerSql(`DELETE FROM email_owner WHERE email_normalized = $1`, [email]);
  const [c] = await ownerSql<{ id: string; member: string }>(
    `UPDATE sync_conflict SET resolved_at = NULL, resolution = NULL WHERE kind = 'duplicate_email' AND key = $1
     RETURNING id, member_ids[1] AS member`,
    [email],
  );
  const ada = await openApp(browser, 'ada', { width: 1280, height: 900 });
  const p = ada.page;
  try {
    // Der Weg dorthin über die Suche im Menü
    await p.goto('/admin/module');
    await p.getByTestId('admin-nav-search').fill('mitgliederq');
    await p.getByTestId('admin-nav-mitgliederquelle').click();
    const row = p.getByTestId(`ms-conflict-${c.id}`);
    await expect(row).toContainText(email);
    await row.getByTestId(`ms-shared-open-${c.id}`).click();
    await expect(row.getByTestId(`ms-shared-save-${c.id}`)).toBeDisabled();
    await row.getByTestId(`ms-shared-pick-${c.member}`).click();
    await row.getByTestId(`ms-shared-save-${c.id}`).click();
    await expect(row).toHaveCount(0);
    await expect(p.getByTestId(`ms-owner-${c.member}`)).toContainText(email);
    await p.getByTestId('ms-probe').fill(email);
    await p.getByTestId('ms-probe-go').click();
    await expect(p.getByTestId('ms-probe-result')).toContainText('Ja:');
    await p.getByTestId(`ms-owner-undo-${c.member}`).click();
    await expect(row).toBeVisible();
    await expect(p.getByTestId('ms-owners')).toHaveCount(0);
  } finally {
    await ownerSql(`DELETE FROM email_owner WHERE email_normalized = $1`, [email]);
    await restore();
    await ada.ctx.close();
  }
});
