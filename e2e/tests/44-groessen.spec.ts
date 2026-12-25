/**
 * Bildschirmgrößen und große Schrift (NF-UX-01, NF-A11Y-01, SPEC-darstellung § 1.1): Stichprobe der Kernabläufe in den
 * Projekten der Größen (playwright.config.ts). Jede besuchte Seite darf nicht waagerecht scrollen, Tippflächen haben
 * mindestens 44 px. Ab Tablet-Breite (700 px) zusätzlich: Woche als Standard im Kalender, Liste und Seite nebeneinander.
 *
 * Fenster, Gerät und Schriftgröße kommen aus dem Projekt (`openApp` legt einen eigenen Kontext an und übernimmt sie
 * sonst nicht). Das Projekt `groesse-320` prüft nur die Darstellung (`@darstellung`).
 */
import { expect, type Page, test } from '@playwright/test';

import { answer, chatRow, type DeviceOptions, expectLayout, gotoCalendar, gotoHome, openApp, openChannel, openChats, ownerSql, type Persona, say, viaClub } from './helpers';

test.describe.configure({ timeout: 300_000 });
test.use({ actionTimeout: 30_000 });

const TABLET = 700;
/** Zweispaltig ab 700 px neben der Seitenleiste (Seitenleiste ab 900 px, 276 px breit; core `splitAvailable`). */
const split = (width: number) => (width >= 900 ? width - 276 : width) >= 700;

function device(): { viewport: { width: number; height: number }; opts: DeviceOptions; minTarget: number } {
  const p = test.info().project;
  const use = p.use;
  const meta = (p.metadata ?? {}) as { rootFontPx?: number; minTarget?: number };
  return {
    viewport: use.viewport ?? { width: 390, height: 844 },
    opts: { deviceScaleFactor: use.deviceScaleFactor, isMobile: use.isMobile, hasTouch: use.hasTouch, rootFontPx: meta.rootFontPx },
    minTarget: meta.minTarget ?? 44,
  };
}

async function open(browser: Parameters<typeof openApp>[0], persona: Persona) {
  const d = device();
  const s = await openApp(browser, persona, d.viewport, false, d.opts);
  return { ...s, width: d.viewport.width, check: (where: string) => expectLayout(s.page, where, d.minTarget) };
}

/** Ab Tablet-Breite steht die Seite rechts neben ihrer Liste; die Liste bleibt dabei stehen. */
async function expectSplit(page: Page, width: number, list: string) {
  if (!split(width)) {
    await expect(page.getByTestId('split-list')).toHaveCount(0);
    return;
  }
  await expect(page.getByTestId('split-list')).toBeVisible();
  await expect(page.getByTestId('split-list').getByTestId(list)).toBeVisible();
}

test('@darstellung Start, Kalender, Chats, Gruppen, Mitglieder und Profil passen ins Fenster', async ({ browser }) => {
  const { ctx, page, width, check } = await open(browser, 'mia');
  await gotoHome(page);
  await check('Heute');
  if (width < 900) {
    await page.getByTestId('nav-verein').click();
    await expect(page.getByTestId('club-page')).toBeVisible();
    await check('Verein');
  }
  await gotoCalendar(page);
  // Kalender: am Handy Wochenleiste und Liste, ab Tablet die Woche als Standard
  if (width >= TABLET) {
    await expect(page.getByTestId('week-view')).toBeVisible();
    await expect(page.getByTestId('mode-week')).toHaveAttribute('aria-selected', 'true');
  } else {
    await expect(page.getByTestId('week-strip')).toBeVisible();
  }
  await check('Kalender');
  if (width >= TABLET) {
    await page.getByTestId('mode-list').click();
    await expect(page.getByTestId('week-strip')).toBeVisible();
    await check('Kalender (Liste)');
    await page.getByTestId('mode-month').click();
    await expect(page.getByTestId('month-view')).toBeVisible();
    await check('Kalender (Monat)');
  }

  await openChats(page);
  // Rechts steht die zuletzt gelesene Unterhaltung, bei jemandem ohne gelesene der leere Platz
  if (split(width)) await expect(page.getByTestId('chat-resting').or(page.getByTestId('split-empty')).first()).toBeVisible();
  await check('Chats');

  await viaClub(page, 'nav-rudel');
  await expect(page.getByTestId('rudel-list')).toBeVisible();
  await check('Gruppen');

  await viaClub(page, 'nav-verzeichnis');
  await expect(page.getByTestId('directory')).toBeVisible();
  await check('Mitglieder');

  await page.getByTestId('nav-profil').click();
  await expect(page.getByTestId('profile')).toBeVisible();
  await check('Profil');
  await ctx.close();
});

test('Termin anlegen und zusagen', async ({ browser }) => {
  const tom = await open(browser, 'tom');
  const t = tom.page;
  const title = `E2E Größe ${test.info().project.name} ${Date.now()}`;
  const date = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

  await t.getByTestId('event-new-btn').click();
  await expect(t.getByTestId('event-form')).toBeVisible();
  await t.getByTestId('ev-title').fill(title);
  // Tag und Uhrzeit genau eingeben: die Felder stehen hinter „Andere Zeit“
  await t.getByTestId('ev-timechip-other').click();
  await t.getByTestId('ev-date').fill(date);
  await t.getByTestId('ev-time').fill('18:30');
  await t.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await tom.check('Termin anlegen');
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('calendar')).toBeVisible();

  // Ab Tablet steht die Woche da; die Karten der Liste tragen die IDs
  if (tom.width >= TABLET) await t.getByTestId('mode-list').click();
  const card = t.locator('[data-testid^="occ-"]', { hasText: title }).first();
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.click();
  await expect(t.getByTestId('occurrence')).toBeVisible();
  await answer(t, 'going');
  await expect(t.getByTestId('my-status')).toHaveText('Dabei');
  await tom.check('Termin');

  await t.getByTestId('occ-edit').click();
  await expect(t.getByTestId('edit-single')).toBeVisible({ timeout: 30_000 });
  await tom.check('Termin bearbeiten');
  await tom.ctx.close();
  // Aufräumen in der Datenbank: Löschen in der App geht nur ohne Zusagen, und Tom hat eben zugesagt
  const ids = await ownerSql<{ id: string }>('SELECT id FROM event WHERE title = $1', [title]);
  for (const { id } of ids)
    for (const sql of [
      'DELETE FROM commitment WHERE occurrence_id IN (SELECT id FROM occurrence WHERE event_id = $1)',
      'DELETE FROM occurrence_stats WHERE id IN (SELECT id FROM occurrence WHERE event_id = $1)',
      'DELETE FROM occurrence WHERE event_id = $1',
      'DELETE FROM event_rudel WHERE event_id = $1',
      'DELETE FROM event WHERE id = $1',
    ])
      await ownerSql(sql, [id]).catch(() => undefined);
});

test('Gruppe, Chat und Mitglied: ab Tablet mit der Liste daneben', async ({ browser }) => {
  const { ctx, page, width, check } = await open(browser, 'mia');
  const text = `E2E Größe ${test.info().project.name} ${Date.now()}`;

  // Gruppe: Kanal schreiben
  await openChannel(page, 'Schwimmen Frühgruppe');
  await expectSplit(page, width, 'rudel-list');
  await say(page, text);
  await check('Gruppe');

  // Chat: dieselbe Unterhaltung über die Chat-Liste; die Adresse bleibt /chats/<id>
  await openChats(page);
  await chatRow(page, text).first().click();
  await expect(page.getByTestId('conversation-page')).toBeVisible();
  await expect(page).toHaveURL(/\/chats\/[0-9a-f-]{36}/);
  await expect(page.getByTestId('message').filter({ hasText: text }).first()).toBeVisible();
  await expectSplit(page, width, 'chats-list');
  await check('Chat');

  // Mitglied: Profil aus dem Verzeichnis (nach Nachnamen, das eigene Profil öffnet stattdessen „Profil bearbeiten“)
  await viaClub(page, 'nav-verzeichnis');
  await expect(page.getByTestId('directory')).toBeVisible();
  await page.getByTestId('dir-search').fill('Trainer');
  await page.locator('[data-testid^="dir-member-"]').first().click();
  await expect(page.getByTestId('member-profile')).toBeVisible();
  await expect(page).toHaveURL(/\/verzeichnis\/[0-9a-f-]{36}/);
  await expectSplit(page, width, 'directory');
  await check('Mitglied');
  await ctx.close();
});

test('Verwaltung', async ({ browser }) => {
  const { ctx, page, width, check } = await open(browser, 'ada');
  // Am Desktop in der Seitenleiste, sonst unter „Verein“
  if (width >= 900) await page.getByTestId('nav-admin').click();
  else {
    await viaClub(page, 'club-admin');
  }
  await expect(page.getByTestId('admin-home')).toBeVisible();
  await check('Verwaltung');
  await ctx.close();
});
