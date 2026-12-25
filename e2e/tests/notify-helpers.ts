/** Gemeinsame Bausteine der Benachrichtigungs-Specs (16, 19). */
import { expect, type Page } from '@playwright/test';

import { gotoCalendar, ownerSql } from './helpers';

export const stamp = () => String(Date.now());
export const EMAIL = { tom: 'tom.trainer@example.org', mia: 'mia.mitglied@example.org', ole: 'ole.offline@example.org' } as const;

/** Anzahl Zeilen einer Abfrage, deren erster Parameter die E-Mail der Person ist. */
export const count = async (sql: string, who: keyof typeof EMAIL, ...params: unknown[]) =>
  (await ownerSql(sql, [EMAIL[who], ...params])).length;

export const gotoSettings = async (page: Page) => {
  await page.getByTestId('nav-profil').click();
  await page.getByTestId('profile-notifications-open').click();
  await expect(page.getByTestId('notification-settings-page')).toBeVisible();
};

/** Tabelle der Ereignisse unter „Einzeln anpassen“ öffnen. */
export const openSingle = async (page: Page) => {
  await page.getByTestId('pref-single-toggle').click();
  await expect(page.getByTestId('pref-single')).toBeVisible();
};

/** Alle Bündel der Glocke öffnen: Jeder Eintrag steht danach als eigene Zeile (`notification`) da. */
export async function openBundles(page: Page) {
  const closed = page.locator('[data-testid="notification-group-toggle"][aria-expanded="false"]');
  while (await closed.count()) await closed.first().click();
}

/** Eintrag der Glocke mit diesem Text, auch wenn er in einem Bündel steckt oder erst noch ankommt. */
export async function expectInBell(page: Page, text: string, timeout = 60_000) {
  await expect(async () => {
    await openBundles(page);
    await expect(page.getByTestId('notification').filter({ hasText: text })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout });
}

/** Kein Eintrag mit diesem Text, auch nicht in einem Bündel. */
export async function expectNotInBell(page: Page, text: string) {
  await openBundles(page);
  await expect(page.getByTestId('notification').filter({ hasText: text })).toHaveCount(0);
}

/** Einzeltermin im Rudel „Schwimmen“ anlegen (Tom darf das); danach ist der Kalender offen. */
export async function createEvent(page: Page, title: string, weekly = false) {
  await gotoCalendar(page);
  await page.getByTestId('event-new-btn').click();
  await expect(page.getByTestId('event-form')).toBeVisible();
  await page.getByTestId('ev-title').fill(title);
  // Tag und Uhrzeit genau eingeben: die Felder stehen hinter „Andere Zeit“
  await page.getByTestId('ev-timechip-other').click();
  await page.getByTestId('ev-date').fill(new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10));
  await page.getByTestId('ev-time').fill('18:30');
  if (weekly) {
    await page.getByTestId('ev-row-repeat-toggle').click();
    await page.getByTestId('ev-repeat-weekly').click();
    await page.getByTestId('ev-end-count').click();
    await page.getByTestId('ev-count').fill('3');
  }
  await page.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await page.getByTestId('ev-submit').click();
  await expect(page.getByTestId('calendar')).toBeVisible();
}

