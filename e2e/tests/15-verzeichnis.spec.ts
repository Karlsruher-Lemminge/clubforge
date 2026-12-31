import { expect, type Page, test } from '@playwright/test';

import { chatRow, openApp, openChats, openField, ownerSql, say, synced, viaClub } from './helpers';

test.describe.configure({ timeout: 300_000 });
test.use({ actionTimeout: 30_000 });

const stamp = () => String(Date.now());
const memberId = async (email: string) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]))[0].id;

/** Profil der Person öffnen; gesucht wird nach dem Nachnamen (Anzeigenamen wie „Mia“ gibt es mehrfach). */
async function openProfile(page: Page, lastName: string) {
  await viaClub(page, 'nav-verzeichnis');
  await expect(page.getByTestId('directory')).toBeVisible();
  await page.getByTestId('dir-search').fill(lastName);
  await expect(page.locator('[data-testid^="dir-member-"]')).toHaveCount(1, { timeout: 20_000 });
  await page.locator('[data-testid^="dir-member-"]').click();
  await expect(page.getByTestId('member-profile')).toBeVisible();
}

/** Eigenes Feld ändern: Wert eintragen, Freigabe wählen, speichern. */
async function setField(page: Page, field: string, value: string, visibility: 'nobody' | 'members' | 'my_rudel') {
  await page.getByTestId('nav-profil').click();
  await page.getByTestId('profile-edit-open').click();
  await expect(page.getByTestId('profile-edit')).toBeVisible();
  await openField(page, field);
  await page.getByTestId(`pf-${field}-input`).fill(value);
  await page.getByTestId(`pf-${field}-vis-${visibility}`).click();
  await page.getByTestId(`pf-${field}-save`).click();
  await expect(page.getByTestId(`pf-${field}-saved`)).toBeVisible();
  await synced(page);
}

async function setVisibility(page: Page, field: string, visibility: 'nobody' | 'members' | 'my_rudel') {
  await page.getByTestId('nav-profil').click();
  await page.getByTestId('profile-edit-open').click();
  await openField(page, field);
  await page.getByTestId(`pf-${field}-vis-${visibility}`).click();
  await synced(page);
}

test('Freigabe pro Feld: Mia gibt Telefon und Strava frei, Tom und Pia sehen genau, was sie sehen dürfen', async ({ browser }) => {
  // Ausgangslage: beide Felder vorhanden und unsichtbar (Läufe vorher können sie verändert haben)
  const mia = await memberId('mia.mitglied@example.org');
  await ownerSql(`UPDATE member_profile_field SET visibility = 'nobody' WHERE member_id = $1 AND field IN ('phone', 'strava')`, [mia]);
  const phone = `+49 170 ${String(Date.now()).slice(-7)}`;

  const [m, tom, pia] = [await openApp(browser, 'mia'), await openApp(browser, 'tom'), await openApp(browser, 'pia')];
  await openProfile(tom.page, 'Mitglied');
  await openProfile(pia.page, 'Mitglied');
  // Immer sichtbare Angaben (F-MEM-02 AK1); „Über mich“ ist im Seed für alle Mitglieder freigegeben, Telefon und Strava nicht
  for (const s of [tom, pia]) {
    await expect(s.page.getByTestId('profile-fullname')).toHaveText('Mia Mitglied');
    await expect(s.page.getByTestId('profile-since')).toContainText('Mitglied seit 2019');
    await expect(s.page.getByTestId('profile-field-about')).toBeVisible();
    await expect(s.page.getByTestId('profile-field-phone')).toHaveCount(0);
    await expect(s.page.getByTestId('profile-field-strava')).toHaveCount(0);
  }

  // Strava „nur meine Rudel“, danach Telefon „alle Mitglieder“ (Reihenfolge: Pia wartet auf das Telefon und weiß dann, dass die erste Änderung durch ist)
  await setField(m.page, 'strava', 'https://www.strava.com/athletes/777', 'my_rudel');
  await setField(m.page, 'phone', phone, 'members');

  await expect(tom.page.getByTestId('profile-field-phone-value')).toHaveText(phone, { timeout: 60_000 });
  await expect(tom.page.getByTestId('profile-field-strava-value')).toContainText('strava.com/athletes/777', { timeout: 60_000 });
  await expect(pia.page.getByTestId('profile-field-phone-value')).toHaveText(phone, { timeout: 60_000 });
  await expect(pia.page.getByTestId('profile-field-strava')).toHaveCount(0);

  // Mias Nachweis (F-MEM-03 AK4)
  await m.page.getByTestId('nav-profil').click();
  await m.page.getByTestId('profile-edit-open').click();
  await m.page.getByTestId('consent-open').click();
  await expect(m.page.getByTestId('consent-entry').filter({ hasText: 'Strava: Niemand → Nur meine Gruppen' }).first()).toBeVisible({ timeout: 30_000 });
  await expect(m.page.getByTestId('consent-entry').filter({ hasText: 'Telefon: Niemand → Alle Mitglieder' }).first()).toBeVisible();
  await m.page.goBack();

  // Zurück auf „Niemand“: beide Felder verschwinden bei Tom, ohne dass er neu lädt
  await setVisibility(m.page, 'strava', 'nobody');
  await expect(tom.page.getByTestId('profile-field-strava')).toHaveCount(0, { timeout: 60_000 });
  await expect(tom.page.getByTestId('profile-field-phone-value')).toHaveText(phone);
  await setVisibility(m.page, 'phone', 'nobody');
  await expect(tom.page.getByTestId('profile-field-phone')).toHaveCount(0, { timeout: 60_000 });
  await expect(pia.page.getByTestId('profile-field-phone')).toHaveCount(0, { timeout: 60_000 });
  await expect(tom.page.getByTestId('profile-field-about')).toBeVisible();
  for (const s of [m, tom, pia]) await s.ctx.close();
});

test('Profil → „Nachricht“ öffnet die Direktnachricht', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  await openProfile(tom.page, 'Mitglied');
  await tom.page.getByTestId('profile-message').click();
  await expect(tom.page.getByTestId('conversation-page')).toBeVisible();
  // Text pro Lauf eindeutig: die Unterhaltung besteht über Läufe fort
  const text = `Hallo aus dem Profil ${stamp()}`;
  await say(tom.page, text);
  await openChats(mia.page);
  await expect(chatRow(mia.page, text)).toBeVisible({ timeout: 60_000 });
  await expect(chatRow(mia.page, text).getByTestId('chat-title')).toHaveText('Tom');
  for (const s of [tom, mia]) await s.ctx.close();
});

test('Verzeichnis: Suche, Filter nach Rudel, Abteilung und Rolle, Mitglieder des Rudels mit Admin-Markierung', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const p = mia.page;
  await viaClub(p, 'nav-verzeichnis');
  await expect(p.getByTestId('directory')).toBeVisible();
  // Die Liste ist vollständig, nach Anfangsbuchstaben des Nachnamens; die Leiste springt dorthin
  await expect(p.getByTestId('dir-count')).toHaveText(/^\d{3,} Mitglieder$/, { timeout: 30_000 });
  await p.getByTestId('dir-letter-T').click();
  await expect(p.getByTestId('dir-section-T')).toBeInViewport();

  // Namenssuche
  await p.getByTestId('dir-search').fill('Trainer');
  await expect(p.getByTestId('dir-count')).toHaveText('1 Mitglied', { timeout: 20_000 });
  await p.getByTestId('dir-search').fill('');

  // Rolle: Vorstand ist Ada
  await p.getByTestId('dir-filter-rolle').click();
  await p.locator('button[data-testid^="dir-filter-rolle-"]').filter({ hasText: 'Vorstand' }).click();
  await p.getByTestId('dir-search').fill('Admin');
  await expect(p.locator('[data-testid^="dir-member-"]')).toHaveCount(1, { timeout: 20_000 });
  await p.getByTestId('dir-reset').click();

  // Rudel „Triathlon allgemein“ (Tom ist Admin, Mia Mitglied; Pia gehört nicht dazu)
  await p.getByTestId('dir-filter-rudel').click();
  await p.locator('button[data-testid^="dir-filter-rudel-"]').filter({ hasText: 'Triathlon allgemein' }).click();
  await p.getByTestId('dir-search').fill('Trainer');
  await expect(p.locator('[data-testid^="dir-member-"]')).toHaveCount(1, { timeout: 20_000 });
  await p.getByTestId('dir-search').fill('Privat');
  await expect(p.getByText('Niemand gefunden')).toBeVisible();
  await p.getByTestId('dir-reset').click();

  // Abteilung: Tom und Mia stehen in „Triathlon“ (Abteilungs-Rudel)
  await p.getByTestId('dir-filter-abteilung').click();
  await p.locator('button[data-testid^="dir-filter-abteilung-"]').filter({ hasText: 'Triathlon' }).click();
  await p.getByTestId('dir-search').fill('Trainer');
  await expect(p.locator('[data-testid^="dir-member-"]')).toHaveCount(1, { timeout: 20_000 });
  await p.getByTestId('dir-reset').click();

  // Mitgliederliste des Rudels: Admins sind markiert (F-MEM-01 AK2), der Name führt zum Profil
  await viaClub(p, 'nav-rudel');
  await p.getByTestId('rudel-list').getByText('Triathlon allgemein', { exact: true }).click();
  await p.getByTestId('tab-mitglieder').click();
  await expect(p.locator('[data-testid^="admin-pill-"]')).toHaveCount(1);
  await p.locator('[data-testid^="profile-link-"]').filter({ has: p.locator('[data-testid^="admin-pill-"]') }).click();
  await expect(p.getByTestId('member-profile')).toBeVisible();
  await expect(p.getByTestId('profile-fullname')).toHaveText('Tom Trainer');
  await expect(p.getByTestId('profile-role')).toHaveText('Trainer:in');
  await expect(p.getByTestId('profile-rudel')).toContainText('Triathlon allgemein');
  await mia.ctx.close();
});

test('Eigenes Profil: Hinweis zur Mitgliederverwaltung, Anzeigename ändern, Eingaben werden geprüft', async ({ browser }) => {
  const ole = await openApp(browser, 'ole');
  const tom = await openApp(browser, 'tom');
  await ole.page.getByTestId('nav-profil').click();
  await ole.page.getByTestId('profile-edit-open').click();
  await expect(ole.page.getByTestId('profile-ev-name')).toHaveText('Ole Offline');
  await expect(ole.page.getByTestId('profile-ev-hint')).toHaveText('Änderungen bitte an die Mitgliederverwaltung.');
  // Prüfung auf dem Gerät: ungültige Telefonnummer und zu langer Text werden nicht gesendet
  await openField(ole.page, 'phone');
  await ole.page.getByTestId('pf-phone-input').fill('abc');
  await ole.page.getByTestId('pf-phone-save').click();
  await expect(ole.page.getByTestId('pf-phone-error')).toBeVisible();
  await openField(ole.page, 'display-name');
  await ole.page.getByTestId('pf-display-name-input').fill('X');
  await ole.page.getByTestId('pf-display-name-save').click();
  await expect(ole.page.getByTestId('pf-display-name-error')).toBeVisible();

  const name = `Ole ${String(Date.now()).slice(-5)}`;
  await ole.page.getByTestId('pf-display-name-input').fill(name);
  await ole.page.getByTestId('pf-display-name-save').click();
  await synced(ole.page);
  await openProfile(tom.page, 'Offline');
  await expect(tom.page.getByTestId('profile-name')).toHaveText(name, { timeout: 60_000 });
  // zurück
  await ole.page.getByTestId('pf-display-name-input').fill('Ole');
  await ole.page.getByTestId('pf-display-name-save').click();
  await expect(tom.page.getByTestId('profile-name')).toHaveText('Ole', { timeout: 60_000 });
  for (const s of [ole, tom]) await s.ctx.close();
});
