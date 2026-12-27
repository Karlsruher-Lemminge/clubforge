/**
 * Offline zugesagt, und beim Übertragen passt die Antwort nicht mehr (Issue #7): Der Hinweis nennt Termin und Grund und
 * bleibt, bis die Person ihn schließt; mehrere werden zu einem. Je Grund ein eigener Termin, je Durchgang eine andere
 * Lage der App.
 */
import { randomUUID } from 'node:crypto';

import { expect, type Page, test } from '@playwright/test';

import { answer, expectLayout, openApp, openChats, openOccurrence, ownerSql, PERSONAS, synced } from './helpers';

const MODES = ['Termin offen', 'anderer Bildschirm', 'App beendet', 'mehrere'] as const;
type Mode = (typeof MODES)[number];

/** Was sich ändert, während Mia offline ist, und was sie danach liest */
const CASES = {
  voll: { event: 'capacity = 1, waitlist = false', text: 'inzwischen voll. Deine Zusage kam zu spät, du bist nicht dabei.' },
  warteliste: { event: 'capacity = 1, waitlist = true', text: 'du stehst auf der Warteliste (Platz 1)' },
  frist: { event: '', text: 'Die Anmeldefrist ist abgelaufen. Deine Antwort kam zu spät' },
  abgesagt: { event: '', text: 'wurde abgesagt, deine Antwort wurde nicht übernommen.' },
  weg: { event: '', text: 'gelöscht oder für dich nicht mehr sichtbar' },
  gast: { event: 'capacity = 2, allow_guests = true, max_guests = 2', text: 'Du bist weiter dabei, die neuen Gäste nicht.' },
} as const;
type Case = keyof typeof CASES;
const KEYS = Object.keys(CASES) as Case[];

const title = (mode: Mode, c: Case) => `E2E Zu spät ${MODES.indexOf(mode)} ${c}`;
type Ids = Record<Case, { event: string; occ: string }>;
const events = {} as Record<Mode, Ids>;

test.beforeAll(async () => {
  // Gruppe und Rahmen wie die übrigen E2E-Termine (seed.py e2e)
  const [base] = await ownerSql<{ rudel_id: string; created_by: string }>(
    `SELECT er.rudel_id, e.created_by FROM event e JOIN event_rudel er ON er.event_id = e.id
     WHERE e.title LIKE 'E2E Latenz %' AND e.deleted_at IS NULL LIMIT 1`,
  );
  for (const mode of MODES) {
    events[mode] = {} as Ids;
    for (const c of KEYS) {
      const event = randomUUID();
      const occ = randomUUID();
      events[mode][c] = { event, occ };
      await ownerSql(
        `INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
         VALUES ($1, $2, date_trunc('hour', now() AT TIME ZONE 'UTC') + interval '7 days', 60, 'rudel', $3)`,
        [event, title(mode, c), base.created_by],
      );
      if (CASES[c].event) await ownerSql(`UPDATE event SET ${CASES[c].event} WHERE id = $1`, [event]);
      await ownerSql('INSERT INTO event_rudel (id, event_id, rudel_id) VALUES ($1, $2, $3)', [randomUUID(), event, base.rudel_id]);
      await ownerSql(
        `INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
         SELECT $1, id, local_start::date, local_start AT TIME ZONE 'UTC', local_start AT TIME ZONE 'UTC' + interval '1 hour' FROM event WHERE id = $2`,
        [occ, event],
      );
      await ownerSql('INSERT INTO occurrence_stats (id) VALUES ($1)', [occ]);
    }
  }
});

test.afterAll(async () => {
  await ownerSql("UPDATE event SET deleted_at = now() WHERE title LIKE 'E2E Zu spät %' AND deleted_at IS NULL");
});

/** Während Mia offline ist: Ole nimmt den letzten Platz, Frist, Absage oder Löschen kommt dazwischen. */
async function meanwhile(c: Case, { event, occ }: Ids[Case]) {
  if (c === 'frist') await ownerSql('UPDATE event SET rsvp_deadline_min = 10 * 24 * 60 WHERE id = $1', [event]);
  else if (c === 'abgesagt') await ownerSql('UPDATE occurrence SET cancelled_at = now() WHERE id = $1', [occ]);
  else if (c === 'weg') await ownerSql('UPDATE event SET deleted_at = now() WHERE id = $1', [event]);
  else
    await ownerSql(
      `INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
       SELECT $1, $2, member_id, 'going', member_id FROM member_email WHERE email_normalized = $3 LIMIT 1`,
      [randomUUID(), occ, PERSONAS.ole],
    );
}

async function open(page: Page, occ: string) {
  await page.getByTestId('nav-kalender').click();
  await openOccurrence(page, occ);
}

/** Offline antworten; beim Gast ist Mia schon dabei und bringt offline jemanden mit. */
async function answerOffline(page: Page, c: Case, occ: string) {
  await open(page, occ);
  if (c === 'gast') {
    await page.getByTestId('guest-open').click();
    await page.getByTestId('guest-name').fill('Otto Beispiel');
    await page.getByTestId('guest-add').click();
    await expect(page.getByTestId('my-guest-0')).toContainText('Otto Beispiel');
  } else await page.getByTestId('rsvp-going').click();
  await expect(page.getByTestId('pending')).toBeVisible();
}

/** Glocke: genau ein Eintrag, gelesen, weil der Hinweis auf dem Schirm war. */
const expectBell = (c: Case, occ: string) =>
  expect
    .poll(
      () =>
        ownerSql(
          `SELECT n.read_at IS NOT NULL AS read FROM notification n JOIN member_email m ON m.member_id = n.member_id
           WHERE n.target_url = $1 AND m.email_normalized = $2 AND n.type = 'commitment_rejected'`,
          [`/events/${occ}`, PERSONAS.mia],
        ),
      { message: c, timeout: 60_000 },
    )
    .toEqual([{ read: true }]);

/** Neu laden mit anderer Darstellung (Profil › Darstellung); der Hinweis muss das überstehen. */
async function display(page: Page, value: object) {
  await page.evaluate((v) => localStorage.setItem('cf-display', JSON.stringify(v)), value);
  await page.reload();
  await expect(page.getByTestId('toast')).toBeVisible({ timeout: 60_000 });
}

/** Der Hinweis bleibt in der unteren Hälfte und über der Navigation. */
async function expectClear(page: Page) {
  const box = (await page.getByTestId('toast').boundingBox())!;
  const nav = (await page.getByTestId('nav-kalender').boundingBox())!;
  expect(box.y).toBeGreaterThan(page.viewportSize()!.height * 0.4);
  expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
}

/** Merkt sich, ob die Antwort nach der Ablehnung auch nur kurz wie eine gültige Zusage aussah. */
const watched = (mode: Mode, c: Case) => mode === 'Termin offen' && (c === 'voll' || c === 'warteliste');
const watchFalseYes = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __falseYes: boolean };
    w.__falseYes = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="my-status"]')?.textContent === 'Dabei') w.__falseYes = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });

const STANDARD = { scheme: 'light', readable: false };

for (const mode of MODES.slice(0, 3))
  test(`Zu spät zugesagt, ${mode}: Hinweis nennt Termin und Grund, Antippen führt hin`, async ({ browser }) => {
    test.setTimeout(600_000);
    const mia = await openApp(browser, 'mia', undefined, true);
    let page = mia.page;
    const ids = events[mode];
    await expect(page.getByTestId(`occ-${ids.gast.occ}`)).toBeVisible({ timeout: 90_000 });
    await open(page, ids.gast.occ);
    await answer(page, 'going');

    for (const c of KEYS)
      await test.step(c, async () => {
        const { occ } = ids[c];
        await synced(page);
        mia.setOffline!(true);
        await expect(page.getByTestId('offline-banner')).toBeVisible({ timeout: 60_000 });
        await answerOffline(page, c, occ);
        await meanwhile(c, ids[c]);
        if (watched(mode, c)) await watchFalseYes(page);
        if (mode === 'anderer Bildschirm') await openChats(page);
        if (mode === 'App beendet') {
          await page.close();
          mia.setOffline!(false);
          page = await mia.ctx.newPage();
          await page.goto('/');
        } else mia.setOffline!(false);

        const toast = page.getByTestId('toast');
        await expect(toast).toContainText(title(mode, c), { timeout: 90_000 });
        await expect(toast).toContainText(CASES[c].text);
        await expect(toast).toHaveCount(1);
        await expectBell(c, occ);
        if (c === 'voll') await expectClear(page);
        if (c === 'voll' && mode === 'anderer Bildschirm') {
          await page.screenshot({ path: 'reports/zu-spaet-einer-hell.png' });
          await display(page, { ...STANDARD, scheme: 'dark' });
          await page.screenshot({ path: 'reports/zu-spaet-einer-dunkel.png' });
          await display(page, { ...STANDARD, readable: true });
          await expectClear(page);
          await page.screenshot({ path: 'reports/zu-spaet-einer-gut-lesbar.png' });
          await display(page, STANDARD);
        }

        if (mode === 'App beendet') {
          // Ungelesen weggelegt: steht nach dem nächsten Start noch da; der Knopf schließt, ohne die Seite zu wechseln
          await page.reload();
          await expect(toast).toContainText(title(mode, c), { timeout: 60_000 });
          await synced(page);
          await page.getByRole('button', { name: 'Schließen' }).click();
          await expect(toast).toHaveCount(0);
          await expect(page.getByTestId('home')).toBeVisible();
          await page.reload();
          await synced(page);
          await expect(toast).toHaveCount(0);
          if (c !== 'weg') await open(page, occ);
        } else {
          await synced(page);
          await page.getByTestId('toast-open').click();
          await expect(toast).toHaveCount(0);
          await expect(page).toHaveURL(c === 'weg' ? /\/notifications$/ : new RegExp(`/events/${occ}$`));
        }
        // Die vorläufige Zusage ist zurückgenommen, der eigene Platz beim Gast bleibt
        if (c === 'weg') {
          await page.getByTestId('nav-kalender').click();
          await expect(page.getByTestId(`occ-${ids.gast.occ}`)).toBeVisible();
          await expect(page.getByTestId(`occ-${occ}`)).toHaveCount(0);
          return;
        }
        await expect(page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
        if (watched(mode, c)) expect(await page.evaluate('window.__falseYes'), 'nie „Dabei“ ohne „wird gesendet“').toBe(false);
        if (c === 'warteliste') await expect(page.getByTestId('my-status')).toContainText('Warteliste');
        else if (c === 'gast') {
          await expect(page.getByTestId('my-guest-0')).toHaveCount(0, { timeout: 30_000 });
          await expect(page.getByTestId('my-status')).toHaveText('Dabei');
        } else await expect(page.getByTestId('my-status')).toHaveCount(0, { timeout: 30_000 });
      });
    await mia.ctx.close();
  });

test('Mehrere zu späte Antworten: ein Hinweis führt in die Glocke', async ({ browser }) => {
  test.setTimeout(300_000);
  const ids = events.mehrere;
  const mia = await openApp(browser, 'mia', undefined, true);
  const { page } = mia;
  await expect(page.getByTestId(`occ-${ids.gast.occ}`)).toBeVisible({ timeout: 90_000 });
  await open(page, ids.gast.occ);
  await answer(page, 'going');
  await synced(page);
  mia.setOffline!(true);
  await expect(page.getByTestId('offline-banner')).toBeVisible({ timeout: 60_000 });
  for (const c of KEYS) await answerOffline(page, c, ids[c].occ);
  for (const c of KEYS) await meanwhile(c, ids[c]);
  mia.setOffline!(false);

  const toast = page.getByTestId('toast');
  await expect(toast).toContainText('6 Antworten haben nicht geklappt oder stehen auf der Warteliste.', { timeout: 90_000 });
  await expect(toast).toHaveCount(1);
  for (const c of KEYS) await expectBell(c, ids[c].occ);
  await synced(page);
  for (const [name, value] of [['hell', STANDARD], ['dunkel', { ...STANDARD, scheme: 'dark' }], ['gut-lesbar', { ...STANDARD, readable: true }]] as const) {
    await display(page, value);
    await synced(page);
    await expectClear(page);
    await expectLayout(page, `Hinweis, ${name}`);
    await page.screenshot({ path: `reports/zu-spaet-mehrere-${name}.png` });
  }
  await display(page, STANDARD);
  await page.getByTestId('toast-open').click();
  await expect(page.getByTestId('bell')).toBeVisible();
  await expect(toast).toHaveCount(0);
  await page.screenshot({ path: 'reports/zu-spaet-glocke.png' });
  await page.reload();
  await synced(page);
  await expect(toast).toHaveCount(0);
  await mia.ctx.close();
});
