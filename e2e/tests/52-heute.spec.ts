import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';

import { fromHeader, gotoHome, letCommandsPass, login, loginMail, openApp, ownerSql, PERSONAS, swapSession, synced } from './helpers';

/**
 * Startseite „Heute“ und Reiter „Verein“: antworten in der Zeile, „Rückgängig“ ohne Spur auf dem Server, dasselbe ohne Netz
 * und über ein Neuladen hinweg; Filter „Ohne Antwort“ im Kalender; „Verein“ für Vereins-Admin und Mitglied.
 */
const memberId = async (email: string) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]))[0].id;

interface Fixture {
  rudel: string;
  event: string;
  occ: string;
  title: string;
}

const made: Fixture[] = [];

/** Eigene Gruppe mit Mia als Mitglied und einem Termin in wenigen Stunden: steht damit vorn in „Antworten“. */
async function makeEvent(minutes = 90): Promise<Fixture> {
  const stamp = `${Date.now()}`;
  const title = `E2E Antwort ${stamp}`;
  const tom = await memberId(PERSONAS.tom);
  const mia = await memberId(PERSONAS.mia);
  const [{ id: rudel }] = await ownerSql<{ id: string }>(
    `INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind)
     VALUES (gen_random_uuid(), $1, $2, 'Fiktive Gruppe für den E2E-Test', '#3a9a5b', 'laufen', 'open', 'normal') RETURNING id`,
    [`E2E Heute ${stamp}`, `e2e-heute-${stamp}`],
  );
  await ownerSql(`INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (gen_random_uuid(), $1, $2, 'member')`, [rudel, mia]);
  const start = new Date(Date.now() + minutes * 60_000);
  start.setUTCSeconds(0, 0);
  const local = start.toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' });
  const [{ id: event }] = await ownerSql<{ id: string }>(
    `INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
     VALUES (gen_random_uuid(), $1, $2, 60, 'rudel', $3) RETURNING id`,
    [title, local, tom],
  );
  await ownerSql('INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (gen_random_uuid(), $1, $2)', [event, rudel]);
  const [{ id: occ }] = await ownerSql<{ id: string }>(
    `INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, true) RETURNING id`,
    [event, local.slice(0, 10), start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString()],
  );
  await ownerSql('INSERT INTO occurrence_stats (id) VALUES ($1)', [occ]);
  const f = { rudel, event, occ, title };
  made.push(f);
  return f;
}

async function drop(f: Fixture) {
  for (const [sql, p] of [
    ['DELETE FROM commitment WHERE occurrence_id = $1', f.occ],
    ['DELETE FROM occurrence_stats WHERE id = $1', f.occ],
    ['DELETE FROM occurrence WHERE event_id = $1', f.event],
    ['DELETE FROM event_rudel WHERE event_id = $1', f.event],
    ['DELETE FROM event WHERE id = $1', f.event],
    ['DELETE FROM rudel_membership WHERE rudel_id = $1', f.rudel],
    ['DELETE FROM conversation WHERE rudel_id = $1', f.rudel],
    ['DELETE FROM rudel WHERE id = $1', f.rudel],
  ] as const)
    await ownerSql(sql, [p]).catch(() => undefined);
}

// Auch wenn schon das Öffnen der App scheitert
test.afterEach(async () => {
  for (const f of made.splice(0)) await drop(f);
});

const status = async (f: Fixture) => (await ownerSql<{ status: string }>('SELECT status FROM commitment WHERE occurrence_id = $1', [f.occ])).map((r) => r.status);
/** So lange hält die App eine Antwort zurück (`ANSWER_UNDO_MS`), plus Weg zum Server. */
const past = (page: Page) => page.waitForTimeout(11_000);

test('Heute: zusagen in der Zeile, „Rückgängig“ hinterlässt nichts auf dem Server', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    const row = page.getByTestId(`answer-${f.occ}`);
    await expect(row).toContainText(f.title, { timeout: 60_000 });
    await expect(page.getByTestId(`answer-${f.occ}-going`)).toHaveAccessibleName(new RegExp(f.title));

    // Rückgängig: weder Zusage noch Command, auch nach Ablauf der Frist
    const commands = async () => (await ownerSql<{ n: string }>("SELECT count(*) AS n FROM command_log WHERE name = 'commitment.set' AND member_id = $1", [await memberId(PERSONAS.mia)]))[0].n;
    const before = await commands();
    await page.getByTestId(`answer-${f.occ}-declined`).click();
    await expect(page.getByTestId(`answer-${f.occ}-said`)).toHaveText('Du bist nicht dabei');
    await page.getByTestId(`answer-${f.occ}-undo`).click();
    await expect(page.getByTestId(`answer-${f.occ}-going`)).toBeVisible();
    await past(page);
    expect(await status(f)).toEqual([]);
    expect(await commands()).toBe(before);

    // Zusagen: nach der Frist verschwindet die Zeile, der Server hat die Zusage, der Termin steht unter „Dabei“
    await page.getByTestId(`answer-${f.occ}-going`).click();
    await expect(page.getByTestId(`answer-${f.occ}-said`)).toHaveText('Du bist dabei');
    await expect(row).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(() => status(f), { timeout: 30_000 }).toEqual(['going']);
    // Je nach Uhrzeit liegt ein Termin des Testvereins davor, zugesagt oder noch offen: Der nächste steht nie darunter
    const y = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;
    expect(await y('home-next')).toBeLessThanOrEqual((await y(`home-occ-${f.occ}`)) + 1);
    await expect(page.getByTestId(`home-occ-${f.occ}`)).toContainText('Dabei');
  } finally {
    await ctx.close();
  }
});

test('Heute: ein Tag der Reihe nach, alle Antwortknöpfe klein und an derselben Stelle', async ({ browser }) => {
  const [first, second, third] = [await makeEvent(60), await makeEvent(75), await makeEvent(90)];
  const mia = await memberId(PERSONAS.mia);
  await ownerSql(`INSERT INTO commitment (id, occurrence_id, member_id, status, set_by) VALUES (gen_random_uuid(), $1, $2, 'going', $2)`, [first.occ, mia]);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    const top = async (f: Fixture) => (await page.getByTestId(`home-occ-${f.occ}`).boundingBox())!.y;
    await expect(page.getByTestId(`home-occ-${first.occ}`)).toContainText('Dabei', { timeout: 60_000 });
    await expect(page.getByTestId(`answer-${third.occ}`)).toBeVisible();
    expect(await top(first)).toBeLessThan(await top(second));
    expect(await top(second)).toBeLessThan(await top(third));
    // Haken und Kreuz ohne Wort, in jeder Karte an derselben Stelle und groß genug zum Tippen
    const [b2, b3] = await Promise.all([second, third].map(async (f) => (await page.getByTestId(`answer-${f.occ}-going`).boundingBox())!));
    expect(b2.x).toBeCloseTo(b3.x, 0);
    expect(Math.min(b2.width, b2.height)).toBeGreaterThanOrEqual(44);
    for (const f of [second, third]) await expect(page.getByTestId(`answer-${f.occ}-going`)).toHaveText('');
    await expect(page.getByTestId(`answer-${third.occ}-going`)).toHaveAccessibleName(new RegExp(third.title));

    // Abgesagt: bleibt an seiner Stelle stehen und sagt es
    await ownerSql('UPDATE occurrence SET cancelled_at = now() WHERE id = $1', [first.occ]);
    await expect(page.getByTestId(`home-cancelled-${first.occ}`)).toHaveText('Abgesagt', { timeout: 30_000 });
    await expect(page.getByTestId('home-next')).not.toContainText(first.title);
  } finally {
    await ctx.close();
  }
});

test('Voller Tag: „Heute“ klappt den Rest auf, der Kalender nennt die Anzahl', async ({ browser }) => {
  // Übermorgen, damit weder Mitternacht noch Termine des Testvereins von heute mitspielen
  const noon = new Date(Date.now() + 2 * 86_400_000);
  noon.setUTCHours(10, 0, 0, 0);
  const minutes = (noon.getTime() - Date.now()) / 60_000;
  const all: Fixture[] = [];
  for (let i = 0; i < 9; i++) all.push(await makeEvent(minutes + i * 10));
  const last = all[8];
  const day = noon.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    // Der Kalender zählt jeden Termin, auch ohne Antwort
    const cell = page.getByTestId(`week-day-${day}`);
    if (!(await cell.isVisible())) await page.getByTestId('week-next').click();
    await expect(cell).toHaveAttribute('aria-label', /, (9|[1-9]\d) /, { timeout: 60_000 });
    await expect(cell).toHaveText(/\D(9|\d{2,})$/);
    await gotoHome(page);
    const section = page.getByTestId(`home-day-${day}`);
    const rest = page.getByTestId(`home-rest-${day}`);
    await expect(rest).toHaveAttribute('aria-expanded', 'false', { timeout: 60_000 });
    await expect(section.getByTestId(`home-occ-${last.occ}`)).toHaveCount(0);
    await rest.click();
    await expect(section.getByTestId(`home-occ-${last.occ}`)).toBeVisible();
    await rest.click();
    await expect(section.getByTestId(`home-occ-${last.occ}`)).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test('Monat am Handy: der Tipp auf einen Tag hinter einem vollen Montag zeigt diesen Tag', async ({ browser }) => {
  // Nächste Woche, unabhängig vom Wochentag des Testlaufs
  const monday = new Date();
  monday.setUTCDate(monday.getUTCDate() + 7 - ((monday.getUTCDay() + 6) % 7));
  monday.setUTCHours(8, 0, 0, 0);
  for (let i = 0; i < 9; i++) await makeEvent((monday.getTime() - Date.now()) / 60_000 + i * 20);
  const key = (days: number) => new Date(monday.getTime() + days * 86_400_000).toISOString().slice(0, 10);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await page.goto('/calendar');
    await page.getByTestId('mode-month').click();
    const cell = (k: string) => page.getByTestId(`month-day-${k}`);
    if (!(await cell(key(4)).isVisible())) await page.getByTestId('month-next').click();
    await expect(cell(key(0))).toHaveText(/\D?(9|\d{2,})$/, { timeout: 60_000 });
    const heading = (k: string) => page.getByTestId('month-day-list').getByTestId(`day-${k}`).getByRole('heading');
    await cell(key(4)).click();
    await expect(page.getByTestId('month-fold')).toHaveAttribute('aria-expanded', 'false');
    await expect(heading(key(4))).toBeInViewport();
    // Der Montag selbst steht gleich unter der Wochenzeile, sie bleibt im Bild
    await cell(key(0)).click();
    await expect(heading(key(0))).toBeInViewport();
    await expect(cell(key(0))).toBeInViewport();
  } finally {
    await ctx.close();
  }
});

test('Heute: voller Termin mit Warteliste, der Knopf setzt auf die Warteliste', async ({ browser }) => {
  const f = await makeEvent();
  await ownerSql('UPDATE event SET capacity = 1, waitlist = true WHERE id = $1', [f.event]);
  await ownerSql(`INSERT INTO commitment (id, occurrence_id, member_id, status, set_by) VALUES (gen_random_uuid(), $1, $2, 'going', $2)`, [f.occ, await memberId(PERSONAS.tom)]);
  await ownerSql('UPDATE occurrence_stats SET going = 1 WHERE id = $1', [f.occ]);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    await page.getByTestId(`answer-${f.occ}-waitlist`).click({ timeout: 60_000 });
    await expect(page.getByTestId(`answer-${f.occ}-said`)).toHaveText('Du kommst auf die Warteliste');
    await expect.poll(async () => (await status(f)).sort(), { timeout: 40_000 }).toEqual(['going', 'waitlist']);
  } finally {
    await ctx.close();
  }
});

test('Heute ohne Netz: Rückgängig und Antwort gelten, der Server bekommt nur die Antwort', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page, setOffline } = await openApp(browser, 'mia', undefined, true);
  try {
    await gotoHome(page);
    await expect(page.getByTestId(`answer-${f.occ}`)).toBeVisible({ timeout: 60_000 });
    setOffline!(true);
    await page.getByTestId(`answer-${f.occ}-going`).click();
    await page.getByTestId(`answer-${f.occ}-undo`).click();
    await page.getByTestId(`answer-${f.occ}-declined`).click();
    await expect(page.getByTestId(`answer-${f.occ}`)).toHaveCount(0, { timeout: 20_000 });
    expect(await status(f)).toEqual([]);
    setOffline!(false);
    await expect.poll(() => status(f), { timeout: 60_000 }).toEqual(['declined']);
    await synced(page);
  } finally {
    setOffline!(false);
    await ctx.close();
  }
});

test('Heute: neu geladen, bevor die Antwort übernommen ist; sie geht nicht verloren', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    await page.getByTestId(`answer-${f.occ}-going`).click({ timeout: 60_000 });
    await expect(page.getByTestId(`answer-${f.occ}-said`)).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => status(f), { timeout: 60_000 }).toEqual(['going']);
    await expect(page.getByTestId(`answer-${f.occ}`)).toHaveCount(0);

    // Seite verlassen übernimmt sofort: die Terminseite zeigt die Antwort
    await ownerSql('DELETE FROM commitment WHERE occurrence_id = $1', [f.occ]);
    await page.getByTestId(`answer-${f.occ}-declined`).click({ timeout: 60_000 });
    await page.getByTestId('nav-kalender').click();
    await expect.poll(() => status(f), { timeout: 5_000 }).toEqual(['declined']);
  } finally {
    await ctx.close();
  }
});

test('Heute: Seite verborgen oder geschlossen, die Antwort ist gleich beim Server', async ({ browser }) => {
  const hidden = await makeEvent();
  const closed = await makeEvent(95);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    // Verborgen: Playwright kennt keinen verdeckten Tab, die Seite bekommt Zustand und Ereignis wie vom Browser
    const visibility = (state: 'hidden' | 'visible') =>
      page.evaluate((v) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    await page.getByTestId(`answer-${hidden.occ}-going`).click({ timeout: 60_000 });
    await expect(page.getByTestId(`answer-${hidden.occ}-undo`)).toBeVisible();
    await visibility('hidden');
    await expect.poll(() => status(hidden), { timeout: 5_000 }).toEqual(['going']);
    await visibility('visible');
    await expect(page.getByTestId(`answer-${hidden.occ}-undo`)).toHaveCount(0);

    // Geschlossen: echtes Verlassen der Seite (`pagehide`), sie wird nicht wieder geöffnet
    await page.getByTestId(`answer-${closed.occ}-declined`).click({ timeout: 60_000 });
    await expect(page.getByTestId(`answer-${closed.occ}-undo`)).toBeVisible();
    await page.goto('about:blank');
    await expect.poll(() => status(closed), { timeout: 5_000 }).toEqual(['declined']);
  } finally {
    await ctx.close();
  }
});

test('Heute: abmelden mit offenem „Rückgängig“ sendet die Antwort vorher', async ({ browser }) => {
  const f = await makeEvent();
  // Eigene Anmeldung: Abmelden beendet sonst die gespeicherte Sitzung der anderen Tests
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 1280, height: 800 }, baseURL: process.env.CF_BASE_URL });
  const page = await ctx.newPage();
  try {
    await login(page, 'mia');
    await gotoHome(page);
    await page.getByTestId(`answer-${f.occ}-going`).click({ timeout: 60_000 });
    await expect(page.getByTestId(`answer-${f.occ}-undo`)).toBeVisible();
    await page.getByTestId('logout').click();
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 30_000 });
    expect(await status(f)).toEqual(['going']);
  } finally {
    await ctx.close();
  }
});

test('Heute: abmelden ohne Netz fragt nach, statt die Antwort zu verwerfen', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page, setOffline } = await openApp(browser, 'mia', { width: 1280, height: 800 }, true);
  try {
    await gotoHome(page);
    await expect(page.getByTestId(`answer-${f.occ}`)).toBeVisible({ timeout: 60_000 });
    setOffline!(true);
    await page.getByTestId(`answer-${f.occ}-going`).click();
    await page.getByTestId('logout').click();
    await expect(page.getByTestId('logout-unsent')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('logout-stay').click();
    await expect(page.getByTestId('logout-unsent')).toHaveCount(0);
    await expect(page.getByTestId('home')).toBeVisible();
    setOffline!(false);
    await expect.poll(() => status(f), { timeout: 60_000 }).toEqual(['going']);
  } finally {
    setOffline!(false);
    await ctx.close();
  }
});

/** Zusagen eines Termins je Person. */
const given = async (f: Fixture) =>
  Object.fromEntries((await ownerSql<{ email: string; status: string }>('SELECT m.email, c.status FROM commitment c JOIN member m ON m.id = c.member_id WHERE c.occurrence_id = $1', [f.occ])).map((r) => [r.email, r.status]));
const alsoOle = async (f: Fixture) =>
  ownerSql(`INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (gen_random_uuid(), $1, $2, 'member')`, [f.rudel, await memberId(PERSONAS.ole)]);

test('Personenwechsel im selben Browser: Ungesendetes von Mia geht nie als Ole raus und bleibt liegen', async ({ browser }) => {
  test.setTimeout(240_000);
  await ownerSql('DELETE FROM login_attempt');
  const queued = await makeEvent();
  const held = await makeEvent(95);
  for (const f of [queued, held]) await alsoOle(f);
  const { ctx, page, setOffline } = await openApp(browser, 'mia', undefined, true);
  try {
    await gotoHome(page);
    await expect(page.getByTestId(`answer-${held.occ}`)).toBeVisible({ timeout: 60_000 });
    setOffline!(true);
    // Eine Antwort liegt schon als Command in der Warteschlange, die andere noch mit „Rückgängig“
    await page.getByTestId(`answer-${queued.occ}-going`).click();
    await expect(page.getByTestId(`answer-${queued.occ}`)).toHaveCount(0, { timeout: 20_000 });
    await page.getByTestId(`answer-${held.occ}-declined`).click();
    await expect(page.getByTestId(`answer-${held.occ}-undo`)).toBeVisible();
    await page.goto('about:blank');
    setOffline!(false);

    // Ole meldet sich mit dem Link aus der Mail an, ohne dass Mia sich abgemeldet hat
    const since = Date.now();
    const asked = await ctx.request.post('/api/v1/auth/email/start', { data: { email: PERSONAS.ole, client: 'web', next: '/' }, headers: { 'X-CF-CSRF': '1' } });
    expect(asked.status()).toBe(202);
    const link = new URL(/https?:\/\/\S+\/api\/v1\/auth\/email\/link\?t=[A-Za-z0-9_-]+/.exec(await loginMail(PERSONAS.ole, since))![0]);
    // Langsames Netz: Mias Daten sind offen, bevor feststeht, dass die Sitzung jetzt Ole gehört
    await page.route('**/api/v1/auth/token', async (r) => {
      await new Promise((done) => setTimeout(done, 2500));
      await r.continue().catch(() => undefined);
    });
    await page.goto(link.pathname + link.search);
    await page.locator('#login-confirm').click();
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await synced(page);
    await past(page);
    for (const f of [queued, held]) expect(await given(f)).toEqual({});
    // Ole ist selbst noch gefragt, seine Antwort zählt für ihn
    await page.getByTestId(`answer-${queued.occ}-declined`).click({ timeout: 60_000 });
    await expect.poll(() => given(queued), { timeout: 30_000 }).toEqual({ [PERSONAS.ole]: 'declined' });

    // Wieder Mia: Beides geht jetzt raus, je einmal und als Mia
    await swapSession(ctx, 'mia');
    await page.goto('/');
    await expect.poll(() => given(queued), { timeout: 60_000 }).toEqual({ [PERSONAS.ole]: 'declined', [PERSONAS.mia]: 'going' });
    await expect.poll(() => given(held), { timeout: 30_000 }).toEqual({ [PERSONAS.mia]: 'declined' });
  } finally {
    setOffline!(false);
    await ctx.close();
  }
});

test('Personenwechsel in einem anderen Tab: der offene Tab sendet nichts als Ole und wechselt zu Ole', async ({ browser }) => {
  const f = await makeEvent();
  await alsoOle(f);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    await expect(page.getByTestId(`answer-${f.occ}`)).toBeVisible({ timeout: 60_000 });
    await swapSession(ctx, 'ole');
    await page.getByTestId(`answer-${f.occ}-going`).click();
    await expect(page.getByTestId(`answer-${f.occ}-undo`)).toBeVisible();
    // Nach der Frist lehnt der Server ab; die App öffnet danach die Daten von Ole, der noch gefragt ist
    await past(page);
    await expect(page.getByTestId(`answer-${f.occ}-going`)).toBeVisible({ timeout: 60_000 });
    expect(await given(f)).toEqual({});
    await swapSession(ctx, 'mia');
    await page.goto('/');
    await expect.poll(() => given(f), { timeout: 60_000 }).toEqual({ [PERSONAS.mia]: 'going' });
  } finally {
    await ctx.close();
  }
});

const COMMANDS = '**/api/v1/commands/**';
/** Mia antwortet, gesendet ist noch nichts. `take` gibt den Browser Ole; der Tab zeigt weiter Mia und kann wieder senden. */
async function miaAnswers(browser: Browser, f: Fixture) {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  await gotoHome(page);
  await page.route(COMMANDS, (r) => r.abort());
  await page.getByTestId(`answer-${f.occ}-going`).click({ timeout: 60_000 });
  await expect(page.getByTestId(`answer-${f.occ}-undo`)).toBeVisible();
  const take = async () => {
    await swapSession(ctx, 'ole');
    await letCommandsPass(page);
  };
  return { ctx, page, take };
}
const who = async (ctx: BrowserContext) => {
  const r = await ctx.request.get('/api/v1/auth/token');
  return r.ok() ? ((await r.json()) as { member_id: string }).member_id : r.status();
};

test('Personenwechsel im offenen Tab: Suchtreffer und Suchwort von Mia verschwinden, die Seite bleibt, ihre Antwort geht später als Mia raus', async ({ browser }) => {
  const f = await makeEvent();
  await ownerSql(`UPDATE rudel SET visibility = 'private' WHERE id = $1`, [f.rudel]);
  const { ctx, page, take } = await miaAnswers(browser, f);
  try {
    await fromHeader(page, 'nav-suche');
    await page.getByTestId('search-input').fill(f.title);
    const hits = page.locator('[data-testid^="search-hit"]').filter({ hasText: f.title });
    await expect(hits.first()).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/search\?q=/);
    const left = new URL(page.url());
    left.searchParams.delete('q');
    const address = left.href;
    let loads = 0;
    page.on('load', () => loads++);
    await take(); // der nächste Versuch mit Mias Antwort bemerkt den Wechsel
    await expect.poll(() => loads, { timeout: 60_000 }).toBeGreaterThan(0);
    await expect(page.getByTestId('search-input')).toBeVisible({ timeout: 60_000 });
    await synced(page);
    await page.waitForTimeout(3000);
    await expect(hits).toHaveCount(0);
    await expect(page.getByTestId('search-input')).toHaveValue('');
    expect({ address: page.url(), loads }).toEqual({ address, loads: 1 });
    expect(await given(f)).toEqual({});
    await swapSession(ctx, 'mia');
    await page.goto('/');
    await expect.poll(() => given(f), { timeout: 60_000 }).toEqual({ [PERSONAS.mia]: 'going' });
  } finally {
    await ctx.close();
  }
});

test('Personenwechsel im offenen Tab: getippter Text von Mia bleibt nicht im Formular', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page, take } = await miaAnswers(browser, f);
  try {
    await fromHeader(page, 'nav-suche');
    await page.evaluate(() => { window.history.pushState(null, '', '/events/new'); window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    await page.getByTestId('ev-title').fill('Text von Mia');
    await take();
    await expect(page.getByTestId('ev-title')).not.toHaveValue('Text von Mia', { timeout: 60_000 });
    await expect(page).toHaveURL(/\/events\/new$/);
    expect(await given(f)).toEqual({});
  } finally {
    await ctx.close();
  }
});

test('Personenwechsel lädt je Tab höchstens einmal neu, bei 503 gar nicht', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    const open = async (tab: Page) => {
      let loads = 0;
      const count = () => loads++;
      tab.on('load', count);
      await tab.goto('/');
      await expect(tab.locator('[data-testid="nav-heute"]:visible')).toBeVisible({ timeout: 60_000 });
      await tab.waitForTimeout(5000);
      tab.off('load', count);
      return loads;
    };
    const member = (tab: Page) => tab.evaluate(() => localStorage.getItem('cf-club-member'));
    const [mia, ole] = [await memberId(PERSONAS.mia), await memberId(PERSONAS.ole)];
    await swapSession(ctx, 'ole');
    await page.route('**/api/v1/auth/token', (r) => r.fulfill({ status: 503, body: '' }));
    expect([await open(page), await member(page)]).toEqual([1, mia]); // offen bleibt, was auf dem Gerät liegt
    await page.unroute('**/api/v1/auth/token');
    expect([await open(page), await member(page)]).toEqual([2, ole]);
    const second = await ctx.newPage();
    expect(await open(second)).toBe(1);
    await swapSession(ctx, 'mia');
    expect([await open(second), await member(second)]).toEqual([2, mia]);
    expect([await open(page), await member(page)]).toEqual([1, mia]);
  } finally {
    await ctx.close();
  }
});

test('Abmelden, während das Cookie schon Ole gehört: Ole wird weder gefragt noch abgemeldet, Mias Antwort bleibt', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page, take } = await miaAnswers(browser, f);
  try {
    await take();
    await page.getByTestId('logout').click();
    await page.waitForTimeout(8000);
    await expect(page.locator('[data-testid="nav-heute"]:visible')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('logout-unsent')).toHaveCount(0);
    expect(await who(ctx)).toBe(await memberId(PERSONAS.ole));
    expect(await given(f)).toEqual({});
    await swapSession(ctx, 'mia');
    await page.goto('/');
    await expect.poll(() => given(f), { timeout: 60_000 }).toEqual({ [PERSONAS.mia]: 'going' });
  } finally {
    await ctx.close();
  }
});

test('„Trotzdem abmelden“ von Mia trifft nie Ole', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page } = await miaAnswers(browser, f);
  // Eigene Sitzung von Ole: Die gespeicherte brauchen andere Tests, und rot endete sie hier
  const other = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', baseURL: process.env.CF_BASE_URL });
  try {
    await login(await other.newPage(), 'ole');
    await page.getByTestId('logout').click();
    await expect(page.getByTestId('logout-unsent')).toBeVisible({ timeout: 15_000 });
    await ctx.clearCookies();
    await ctx.addCookies(await other.cookies());
    await page.getByTestId('logout-discard').click();
    await expect(page.getByTestId('logout-unsent')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('[data-testid="nav-heute"]:visible')).toBeVisible({ timeout: 60_000 });
    expect(await who(ctx)).toBe(await memberId(PERSONAS.ole));
  } finally {
    await ctx.close();
    await other.close();
  }
});

test('Der Server beendet die Sitzung von Ole, ein Tab zeigt noch Mia: Ihre Antwort bleibt auf dem Gerät', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page } = await miaAnswers(browser, f);
  const other = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', baseURL: process.env.CF_BASE_URL });
  try {
    await login(await other.newPage(), 'ole');
    await past(page); // die Antwort liegt als Command in der Warteschlange
    await ctx.clearCookies();
    await ctx.addCookies(await other.cookies());
    const tab = await ctx.newPage();
    await tab.goto('/');
    await expect(tab.locator('[data-testid="nav-heute"]:visible')).toBeVisible({ timeout: 60_000 });
    await synced(tab);
    await tab.close();
    const token = ((await (await ctx.request.get('/api/v1/auth/token')).json()) as { token: string }).token;
    const { sid } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { sid: string };
    await ownerSql(`UPDATE session SET revoked_at = now(), revoked_reason = 'test' WHERE id = $1`, [sid]);
    await letCommandsPass(page);
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 60_000 });
    expect(await given(f)).toEqual({});
    await swapSession(ctx, 'mia');
    await page.goto('/');
    await expect.poll(() => given(f), { timeout: 60_000 }).toEqual({ [PERSONAS.mia]: 'going' });
  } finally {
    await ctx.close();
    await other.close();
  }
});

test('Heute: die Rückfrage beim Abmelden endet mit der Sitzung, die nächste Person bekommt sie nicht', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  try {
    await gotoHome(page);
    await expect(page.getByTestId(`answer-${f.occ}`)).toBeVisible({ timeout: 60_000 });
    let ended = false;
    await page.route('**/api/v1/commands/**', (r) =>
      ended ? r.fulfill({ status: 401, contentType: 'application/problem+json', body: JSON.stringify({ code: 'session_revoked' }) }) : r.abort(),
    );
    await page.getByTestId(`answer-${f.occ}-going`).click();
    await page.getByTestId('logout').click();
    await expect(page.getByTestId('logout-unsent')).toBeVisible({ timeout: 15_000 });
    // Der Server beendet Mias Sitzung, während die Rückfrage offen ist
    ended = true;
    await expect(page.getByTestId('login-zitadel')).toBeVisible({ timeout: 60_000 });
    await letCommandsPass(page);
    // Ole meldet sich an, ohne dass die Seite neu lädt (Sitzung aus einem anderen Tab)
    await swapSession(ctx, 'ole');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('[data-testid="nav-heute"]:visible')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('logout-unsent')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test('Kalender: „Ohne Antwort“ zeigt nur offene Termine; die alte Adresse öffnet „Heute“', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await page.goto('/calendar?filter=offen');
    await expect(page.getByTestId('filter-open')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
    await expect(page.getByTestId(`occ-${f.occ}`)).toBeVisible({ timeout: 60_000 });
    // Offene tragen „Antworten“, eine gegebene Antwort hat keine Zeile hier
    await expect(page.getByTestId(`occ-${f.occ}`).getByTestId('pill-open')).toHaveText('Antworten');
    await expect(page.locator('[data-testid^="occ-"] [data-testid^="pill-"]:not([data-testid="pill-open"])')).toHaveCount(0);
    // Die Auswahl steht nicht dauerhaft in der Adresse
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await page.getByTestId('filter-all').click();
    await expect(page.locator('[data-testid^="occ-"] [data-testid^="pill-"]:not([data-testid="pill-open"])').first()).toBeVisible();

    await page.goto('/');
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('nav-heute')).toHaveAttribute('aria-selected', 'true');
  } finally {
    await ctx.close();
  }
});

test('„Alle offenen“ filtert auch, wenn der Kalender zweispaltig ist', async ({ browser }) => {
  // Mehr offene Antworten, als „Heute“ zeigt: erst dann gibt es den Knopf
  const all: Fixture[] = [];
  for (let i = 0; i < 4; i++) all.push(await makeEvent(90 + i * 5));
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  try {
    // In dieser Sitzung „Liste“ gewählt: Sie steht neben der Route (SplitFrame) und sieht deren eigene Parameter nicht. Nicht neu
    // laden, sonst beginnt der Kalender wieder mit der Woche
    await page.getByTestId('mode-list').click();
    await expect(page.getByTestId('calendar-split')).toBeVisible();
    await expect(page.getByTestId('filter-open')).toHaveAttribute('aria-selected', 'false');
    await page.getByTestId('nav-heute').click();
    await page.getByTestId('answers-all').click({ timeout: 60_000 });
    await expect(page.getByTestId('calendar-split')).toBeVisible();
    await expect(page.getByTestId('filter-open')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await expect(page.getByTestId(`occ-${all[0].occ}`)).toBeVisible({ timeout: 60_000 });
    // Einmalig: danach gilt wieder die eigene Wahl
    await page.getByTestId('filter-all').click();
    await expect(page.getByTestId('filter-open')).toHaveAttribute('aria-selected', 'false');
  } finally {
    await ctx.close();
  }
});

test('„Alle offenen“ frisch geladen aus der Ansicht „Woche“: Liste ab heute mit Filter', async ({ browser }) => {
  const all: Fixture[] = [];
  for (let i = 0; i < 4; i++) all.push(await makeEvent(90 + i * 5));
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  try {
    await expect(page.getByTestId('week-view')).toBeVisible();
    await page.goto('/');
    await page.getByTestId('answers-all').click({ timeout: 60_000 });
    await expect(page.getByTestId('filter-open')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('week-view')).toHaveCount(0);
    for (const f of all) await expect(page.getByTestId(`occ-${f.occ}`)).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('[data-testid^="occ-"][role="button"]').first()).toBeInViewport();
  } finally {
    await ctx.close();
  }
});

test('„Ohne Antwort“ über die Adresse, zweispaltig am Rechner', async ({ browser }) => {
  const f = await makeEvent();
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  try {
    await page.goto('/calendar?filter=offen');
    await expect(page.getByTestId('calendar-split')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('filter-open')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => new URL(page.url()).search).toBe('');
    // Einmalig: „Alle“ gilt auch noch nach Termin und Zurück
    await page.getByTestId('filter-all').click();
    await page.getByTestId(`occ-${f.occ}`).click();
    await expect(page.getByTestId('split-detail').getByTestId('occurrence')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(page.getByTestId('filter-open')).toHaveAttribute('aria-selected', 'false');
  } finally {
    await ctx.close();
  }
});

test('Verein: Gruppen, Mitglieder und Neuigkeiten für alle, Verwaltung nur für Vereins-Admins', async ({ browser }) => {
  for (const who of ['mia', 'ada'] as const) {
    const { ctx, page } = await openApp(browser, who);
    await page.getByTestId('nav-verein').click();
    await expect(page.getByTestId('club-page')).toBeVisible();
    for (const id of ['nav-rudel', 'nav-verzeichnis', 'club-news']) await expect(page.getByTestId(id)).toBeVisible();
    await expect(page.getByTestId('club-admin')).toHaveCount(who === 'ada' ? 1 : 0);
    if (who === 'mia') {
      await page.locator('[data-testid^="club-rudel-"]').first().click();
      await expect(page.getByTestId('rudel-page')).toBeVisible();
      await expect(page.getByTestId('nav-verein')).toHaveAttribute('aria-selected', 'true');
    }
    await page.getByTestId('nav-profil').click();
    await expect(page.getByTestId('profile')).toBeVisible();
    await expect(page.locator('[data-testid="club-admin"]:visible')).toHaveCount(0);
    await ctx.close();
  }
});

test('Heute: der Hinweis zur neuen Aufteilung bleibt weggeklickt, auch auf einem neuen Gerät', async ({ browser }) => {
  const mia = await memberId(PERSONAS.mia);
  await ownerSql(`UPDATE member_setting SET dismissed_hints = '[]'::jsonb WHERE member_id = $1`, [mia]);
  try {
    const first = await openApp(browser, 'mia');
    await gotoHome(first.page);
    await first.page.getByTestId('home-nav-hint-dismiss').click();
    await expect(first.page.getByTestId('home-nav-hint')).toHaveCount(0);
    await expect
      .poll(async () => (await ownerSql<{ h: string[] }>('SELECT dismissed_hints AS h FROM member_setting WHERE member_id = $1', [mia]))[0]?.h)
      .toContain('hint:home-nav');
    await first.ctx.close();
    const second = await openApp(browser, 'mia');
    await gotoHome(second.page);
    await expect(second.page.getByTestId('news-home').or(second.page.getByTestId('home-next')).or(second.page.getByTestId('home-days')).first()).toBeVisible();
    await expect(second.page.getByTestId('home-nav-hint')).toHaveCount(0);
    await second.ctx.close();
  } finally {
    await ownerSql(`UPDATE member_setting SET dismissed_hints = '[]'::jsonb WHERE member_id = $1`, [mia]);
  }
});

test('Aus dem Verein: Neuigkeit einer blockierten Person zugeklappt, „Wichtig“ bleibt', async ({ browser }) => {
  const [mia, tom] = [await memberId(PERSONAS.mia), await memberId(PERSONAS.tom)];
  const stamp = Date.now();
  const rows = await ownerSql<{ id: string }>(
    `INSERT INTO news_post (id, title, body, audience, published, published_at, author_id, important, pinned_until)
     SELECT gen_random_uuid(), t.title, 'Fiktiver Text', 'club', true, now(), $1, t.imp, now() + interval '1 day'
       FROM (VALUES ($2::text, false), ($3::text, true)) t(title, imp) RETURNING id, important`,
    [tom, `E2E still ${stamp}`, `E2E wichtig ${stamp}`],
  );
  await ownerSql('INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (gen_random_uuid(), $1, $2)', [mia, tom]);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    await expect(page.getByTestId(`news-${rows[1].id}`)).toContainText(`E2E wichtig ${stamp}`, { timeout: 60_000 });
    await expect(page.getByTestId(`news-${rows[0].id}`)).toHaveText('Neuigkeit einer blockierten Person');
    await expect(page.getByTestId('home')).not.toContainText(`E2E still ${stamp}`);

    // Gelesen (hier erst auf „anzeigen“, Tom ist blockiert): steht nicht mehr oben, sondern unter „Aus dem Verein“
    await expect(page.getByTestId('news-home').getByTestId(`news-${rows[1].id}`)).toHaveCount(0);
    await page.getByTestId(`news-${rows[1].id}`).click();
    await expect(page.getByTestId('news-detail')).toBeVisible();
    await ownerSql('DELETE FROM member_block WHERE member_id = $1 AND blocked_member_id = $2', [mia, tom]);
    await expect(page.getByTestId('news-detail')).toContainText('Fiktiver Text', { timeout: 30_000 });
    await gotoHome(page);
    await expect(page.getByTestId('news-home').getByTestId(`news-${rows[1].id}`)).toBeVisible();
    // Nur diese Neuigkeit: Oben kann eine andere wichtige stehen
    await expect(page.getByTestId(`news-${rows[1].id}`)).toHaveCount(1);
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM member_block WHERE member_id = $1 AND blocked_member_id = $2', [mia, tom]);
    await ownerSql('DELETE FROM news_post WHERE id = ANY($1)', [rows.map((r) => r.id)]);
  }
});

test('„Wichtig“ mit Ende: bis dahin oben auf „Heute“, danach eine Zeile ohne Marke', async ({ browser }) => {
  const ada = await memberId(PERSONAS.ada);
  const stamp = Date.now();
  // Älter als die üblichen 14 Tage, aber mit späterem Ende
  const [post] = await ownerSql<{ id: string }>(
    `INSERT INTO news_post (id, title, body, audience, published, published_at, author_id, important, important_until, pinned_until)
     VALUES (gen_random_uuid(), $2, 'Fiktiver Text', 'club', true, now() - interval '20 days', $1, true, now() + interval '1 day', now() + interval '1 day') RETURNING id`,
    [ada, `E2E Ende ${stamp}`],
  );
  // Andere wichtige Neuigkeiten des Testvereins ausblenden, damit diese die oberste ist
  const others = await ownerSql<{ id: string }>(`UPDATE news_post SET important = false WHERE important AND id <> $1 RETURNING id`, [post.id]);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    const row = page.getByTestId(`news-${post.id}`);
    await expect(row).toContainText('Wichtig', { timeout: 60_000 });
    await expect(page.getByTestId('news-lead-dismiss')).toBeVisible();
    await ownerSql(`UPDATE news_post SET important_until = now() - interval '1 minute' WHERE id = $1`, [post.id]);
    await expect(page.getByTestId('news-lead-dismiss')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('news-home').getByTestId(`news-${post.id}`)).toContainText(`E2E Ende ${stamp}`);
    await expect(row).not.toContainText('Wichtig');
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM news_post WHERE id = $1', [post.id]);
    await ownerSql('UPDATE news_post SET important = true WHERE id = ANY($1)', [others.map((o) => o.id)]);
  }
});

test('Aus dem Verein: neuer Termin mit Kommentar steht auf „Heute“ und unter „Alle“, andere Gruppen erst auf Wunsch', async ({ browser }) => {
  const f = await makeEvent(3 * 24 * 60);
  const tom = await memberId(PERSONAS.tom);
  // Das Anlagedatum steckt in der UUIDv7 des Termins
  const hex = Date.now().toString(16).padStart(12, '0');
  const event = `${hex.slice(0, 8)}-${hex.slice(8)}-7${crypto.randomUUID().slice(15)}`;
  const [old] = await ownerSql<{ local_start: string }>('SELECT local_start::text FROM event WHERE id = $1', [f.event]);
  await ownerSql(`INSERT INTO event (id, title, local_start, duration_min, visibility, created_by) VALUES ($1, $2, $3, 60, 'rudel', $4)`, [event, f.title, old.local_start, tom]);
  await ownerSql('INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (gen_random_uuid(), $1, $2)', [event, f.rudel]);
  await ownerSql('UPDATE occurrence SET event_id = $1 WHERE id = $2', [event, f.occ]);
  await ownerSql('DELETE FROM event_rudel WHERE event_id = $1', [f.event]);
  await ownerSql('DELETE FROM event WHERE id = $1', [f.event]);
  f.event = event;
  const text = `Fiktiver Kommentar ${Date.now()}`;
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await gotoHome(page);
    const row = page.getByTestId('news-home').getByTestId(`feed-event-${event}`);
    await expect(row).toContainText(f.title, { timeout: 60_000 });
    const [conv] = await ownerSql<{ id: string }>(`INSERT INTO conversation (id, kind, occurrence_id) VALUES (gen_random_uuid(), 'event', $1) RETURNING id`, [f.occ]);
    await ownerSql('INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window) VALUES (gen_random_uuid(), $1, $2, $3, now(), true)', [conv.id, tom, text]);
    await expect(row).toContainText(text, { timeout: 30_000 });

    await page.getByTestId('feed-all').click();
    await expect(page.getByTestId('activity')).toBeVisible();
    await expect(page.getByTestId('activity-list').getByTestId(`feed-event-${event}`)).toContainText(text);
    await expect(page.getByTestId('activity-other-groups')).toHaveCount(0);
    await page.getByTestId('activity-others').click();
    await expect(page.getByTestId('activity-other-groups')).toBeVisible();
    await page.getByTestId(`feed-event-${event}`).filter({ visible: true }).click();
    await expect(page).toHaveURL(new RegExp(`/events/${f.occ}`));
  } finally {
    await ctx.close();
    await ownerSql('DELETE FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE occurrence_id = $1)', [f.occ]);
    await ownerSql('DELETE FROM conversation WHERE occurrence_id = $1', [f.occ]);
  }
});
