/** Ich › Anmeldewege: Verknüpfen verlangt eine frische Anmeldung (SPEC-anmeldung § 4.1). */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, PERSONAS, signInAgain } from './helpers';

test('Anmeldewege: Ein Konto verknüpfen geht erst nach einer neuen Anmeldung', async ({ browser }) => {
  const id = 'e2e-konto';
  await ownerSql('DELETE FROM auth_provider WHERE id = $1', [id]);
  await ownerSql(
    `INSERT INTO auth_provider (id, type, template, label, issuer, client_id, enabled)
     VALUES ($1, 'oidc', 'generic', 'E2E-Konto', 'https://idp.example.org', 'cid', true)`,
    [id],
  );
  const a = await openApp(browser, 'ada');
  const p = a.page;
  try {
    const age = (sql: string) => ownerSql(`UPDATE session SET created_at = ${sql}, idp_auth_at = NULL WHERE member_id = (SELECT id FROM member WHERE email = $1)`, [PERSONAS.ada]);
    // Die Anmeldung veraltet, während die Seite offen ist: Der Satz des Servers bleibt stehen, darunter geht es weiter
    await age('now()');
    await expect(async () => {
      await p.goto('/profil/anmeldewege');
      await expect(p.getByTestId(`identity-link-${id}`)).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 60_000 });
    await age("now() - interval '1 hour'");
    await p.getByTestId(`identity-link-${id}`).click();
    await expect(p.getByTestId('identities-sign-in')).toBeVisible();
    await expect(p.getByTestId('identities-error')).toHaveText('Melde dich dafür neu an. Klappt es danach nicht, melde dich mit dem Link per Mail an oder aktualisiere die App.');

    // so kommt ein gescheitertes Verknüpfen im Web zurück
    await p.goto('/profil/anmeldewege?fehler=login_required');
    await expect(p.getByTestId('identities-sign-in')).toBeVisible();
    await expect(p.getByTestId('identities-error')).toContainText('Deine Anmeldung ist dafür zu alt.');
    await expect(p.getByTestId(`identity-link-${id}`)).toHaveCount(0);
    await expectLayout(p, 'Ich › Anmeldewege');

    await signInAgain(p, 'identities-sign-in', 'identities-linkable');
    await expect(p).toHaveURL(/\/profil\/anmeldewege/);
    await expect(p.getByTestId(`identity-link-${id}`)).toBeVisible();
    await expect(p.getByTestId('identities-sign-in')).toHaveCount(0);
    await expect(p.getByTestId('identities-error')).toHaveCount(0); // die alte Meldung ist erledigt
  } finally {
    await ownerSql('DELETE FROM auth_provider WHERE id = $1', [id]);
    await a.ctx.close();
  }
});
