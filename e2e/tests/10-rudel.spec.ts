import { expect, type Page, test } from '@playwright/test';

import { fromHeader, openApp, synced, viaClub } from './helpers';

/** Neuestes Fixture-Rudel (Name endet auf Zeitstempel, siehe seed.py e2e) in der Entdecken-Liste: liefert die ID. */
async function discoverId(page: Page, prefix: string): Promise<string> {
  // „discover-list“ ist der Container, die Karten heißen „discover-<uuid>“
  await page.getByTestId('rudel-tab-discover').click();
  const cards = page.locator('[data-testid^="discover-"]', { hasText: prefix }).filter({ hasNotText: 'Keine weiteren' });
  await expect(cards.first()).toBeVisible({ timeout: 60_000 });
  const rows = (
    await cards.evaluateAll((els) =>
      els.map((e) => ({ id: e.getAttribute('data-testid')!.slice('discover-'.length), text: (e as HTMLElement).innerText })),
    )
  ).filter((r) => /^[0-9a-f-]{36}$/.test(r.id));
  rows.sort((a, b) => (b.text.match(/\d{14}/)?.[0] ?? '').localeCompare(a.text.match(/\d{14}/)?.[0] ?? ''));
  return rows[0].id;
}

test('Rudel: offenes Rudel entdecken, beitreten, schreiben, verlassen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await viaClub(page, 'nav-rudel');
  const id = await discoverId(page, 'E2E Offen');
  await page.getByTestId(`join-${id}`).click();
  await page.getByTestId('rudel-tab-mine').click();
  // Beitritt erscheint sofort in „Meine Rudel“, der Kanal kommt per Sync
  await expect(page.getByTestId(`rudel-${id}`)).toBeVisible();
  await expect(page.getByTestId(`discover-${id}`)).toHaveCount(0);
  await page.getByTestId(`rudel-${id}`).click();
  await expect(page.getByTestId('channel')).toBeVisible({ timeout: 30_000 });
  const text = `Hallo Gruppe ${Date.now()}`;
  await page.getByTestId('composer').fill(text);
  await page.getByTestId('send').click();
  await expect(page.getByTestId('message').filter({ hasText: text })).toBeVisible();
  await expect(page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });

  await page.getByTestId('tab-info').click();
  await expect(page.getByTestId('cap-CHANNEL_POST')).toContainText('alle Mitglieder');
  await page.getByTestId('rudel-leave').click();
  await page.getByTestId('rudel-leave-confirm').click(); // Rückfrage bestätigen
  await expect(page.getByTestId('rudel-list')).toBeVisible();
  await page.getByTestId('rudel-tab-discover').click();
  await expect(page.getByTestId(`discover-${id}`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('rudel-tab-mine').click();
  await expect(page.getByTestId(`rudel-${id}`)).toHaveCount(0);
  await page.waitForTimeout(1500); // die Anzeige „aktuell“ kann kurz veraltet sein
  await synced(page);
  await ctx.close();
});

test('Rudel: Beitritt auf Anfrage, Rudel-Admin nimmt an, Kanal erscheint ohne Nachladen', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const tom = await openApp(browser, 'tom');
  await viaClub(mia.page, 'nav-rudel');
  const id = await discoverId(mia.page, 'E2E Anfrage');
  await mia.page.getByTestId(`join-${id}`).click();
  await expect(mia.page.getByTestId(`requested-${id}`)).toBeVisible();

  // Tom (Admin) sieht die Anfrage in der Mitgliederliste des Rudels
  await viaClub(tom.page, 'nav-rudel');
  await tom.page.getByTestId(`rudel-${id}`).click();
  await tom.page.getByTestId('tab-mitglieder').click();
  await expect(tom.page.getByTestId('join-requests')).toBeVisible({ timeout: 60_000 });
  await expect(tom.page.getByTestId('join-requests')).toContainText('Mia');
  await tom.page.locator('[data-testid^="request-accept-"]').click();
  await expect(tom.page.getByTestId('join-requests')).toHaveCount(0, { timeout: 30_000 });
  await expect(tom.page.locator('[data-testid^="member-"]', { hasText: 'Mia' })).toBeVisible();

  // Mia: das Rudel wandert von „Entdecken“ nach „Meine Rudel“, der Kanal ist da
  await mia.page.getByTestId('rudel-tab-mine').click();
  await expect(mia.page.getByTestId(`rudel-${id}`)).toBeVisible({ timeout: 60_000 });
  await expect(mia.page.getByTestId(`discover-${id}`)).toHaveCount(0);
  await mia.page.getByTestId(`rudel-${id}`).click();
  await expect(mia.page.getByTestId('channel')).toBeVisible({ timeout: 30_000 });
  // Mia sieht ihre Bestätigung auch in der Glocke
  await fromHeader(mia.page, 'nav-glocke');
  await expect(mia.page.getByText('Beitritt bestätigt').first()).toBeVisible({ timeout: 30_000 });

  // Mia ist kein Admin: keine Verwaltung
  await viaClub(mia.page, 'nav-rudel');
  await mia.page.getByTestId(`rudel-${id}`).click();
  await mia.page.getByTestId('tab-mitglieder').click();
  await expect(mia.page.locator('[data-testid^="role-"]')).toHaveCount(0);

  // Aufräumen, damit die Suite mit denselben Fixtures wiederholbar ist: Mia tritt wieder aus
  await mia.page.getByTestId('tab-info').click();
  await mia.page.getByTestId('rudel-leave').click();
  await mia.page.getByTestId('rudel-leave-confirm').click();
  await mia.page.getByTestId('rudel-tab-discover').click();
  await expect(mia.page.getByTestId(`discover-${id}`)).toBeVisible({ timeout: 30_000 });
  // Tom sieht Mia nicht mehr in der Mitgliederliste: der Command ist beim Server angekommen
  await expect(tom.page.locator('[data-testid^="member-"]', { hasText: 'Mia' })).toHaveCount(0, { timeout: 30_000 });
  for (const s of [mia, tom]) await s.ctx.close();
});

test('Rudel: private Rudel sind unsichtbar, Anlegen nur für Vereins-Admins', async ({ browser }) => {
  const eva = await openApp(browser, 'eva');
  await viaClub(eva.page, 'nav-rudel');
  await eva.page.getByTestId('rudel-tab-discover').click();
  await expect(eva.page.getByTestId('discover-list')).toContainText('Schwimmen Frühgruppe', { timeout: 30_000 });
  await expect(eva.page.getByTestId('discover-list')).not.toContainText('Orga Kasse');
  await expect(eva.page.getByTestId('rudel-create')).toHaveCount(0);
  // Die Abteilungs-Gruppierung steht in der Übersicht
  await eva.page.getByTestId('rudel-tab-mine').click();
  await expect(eva.page.getByTestId('rudel-list')).toContainText('Triathlon');
  await eva.ctx.close();
});

test('Rudel: Vereins-Admin legt ein Rudel an (Kanal, Standard-Capabilities) und ändert eine Capability', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  await viaClub(ada.page, 'nav-rudel');
  await ada.page.getByTestId('rudel-create').click();
  const name = `E2E Neu ${Date.now()}`;
  await ada.page.getByTestId('rudel-name').fill(name);
  await ada.page.getByTestId('rudel-desc').fill('Angelegt im E2E-Test');
  await ada.page.getByTestId('vis-request').click();
  await ada.page.getByTestId('rudel-save').click();

  const card = ada.page.getByTestId('rudel-list').getByText(name, { exact: true });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.click();
  await expect(ada.page.getByTestId('channel')).toBeVisible({ timeout: 30_000 });
  await ada.page.getByTestId('tab-info').click();
  await expect(ada.page.getByTestId('rudel-description')).toHaveText('Angelegt im E2E-Test');
  await expect(ada.page.getByTestId('cap-EVENT_CREATE')).toHaveText('Termine anlegen dürfen: alle Mitglieder');
  await expect(ada.page.getByTestId('cap-NEWS_POST')).toHaveText('Neuigkeiten schreiben dürfen: Gruppen-Admins');

  await ada.page.getByTestId('cap-EVENT_CREATE-all_members').click();
  await expect(ada.page.getByTestId('cap-EVENT_CREATE')).toHaveText('Termine anlegen dürfen: nur Gruppen-Admins', { timeout: 30_000 });
  await ada.page.getByTestId('cap-EVENT_CREATE-role-Trainer:in').click();
  await expect(ada.page.getByTestId('cap-EVENT_CREATE')).toHaveText('Termine anlegen dürfen: Trainer:in', { timeout: 30_000 });
  await ada.ctx.close();
});
