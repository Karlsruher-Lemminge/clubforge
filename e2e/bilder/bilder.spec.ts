import { expect, test, type Browser, type Page } from '@playwright/test';
import { openApp, ownerSql, type Persona } from '../tests/helpers';
import { type Club, setSetting, wear } from './vereine';

/*
 * Bilder der Webseite: Tom (Trainer) am Handy und am Rechner, Ada in der Verwaltung, Mia im Plugin. Vorher läuft daten.sql.
 * NUR=termin,chats nimmt nur diese Bilder auf. Die Namen sind die Dateinamen unter site/img ohne -hell/-dunkel.
 */
const HANDY = { width: 390, height: 844 }, RECHNER = { width: 1440, height: 900 };
const NUR = (process.env.NUR ?? '').split(',').filter(Boolean);
const wanted = (...names: string[]) => names.filter((n) => !NUR.length || NUR.includes(n));
const SLUG = 'materialausleihe';

const nextOccurrence = async (title: string) => (await ownerSql<{ id: string }>(
  "SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id WHERE e.title = $1 AND o.start_at > now() + interval '1 day' AND o.cancelled_at IS NULL ORDER BY o.start_at LIMIT 1", [title]))[0].id;

/** Erst nach dem ersten Abgleich sind alle Listen voll. */
async function open(browser: Browser, who: Persona, size = HANDY, offlineable = false) {
  const s = await openApp(browser, who, size, offlineable, { deviceScaleFactor: 2 });
  await s.page.waitForTimeout(20_000);
  await go(s.page, '/');
  return s;
}

async function go(page: Page, path: string, wait = 3500) {
  await page.goto(path);
  await page.waitForTimeout(wait);
  // Einmalige Hinweise der App gehören nicht ins Bild
  for (const id of ['home-nav-hint-dismiss', 'receipts-hint-dismiss', 'home-setup-dismiss', 'calendar-title-hint-close', 'calendar-groups-dismiss']) {
    const hint = page.getByTestId(id);
    if (await hint.isVisible().catch(() => false)) await hint.click().then(() => page.waitForTimeout(800)).catch(() => null);
  }
}

async function shot(page: Page, name: string, wait = 1500) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(3, 3);
  for (const [scheme, suffix] of [['light', 'hell'], ['dark', 'dunkel']] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(wait);
    await page.screenshot({ path: `reports/bilder/${name}-${suffix}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

const scrollToTop = (page: Page) => page.evaluate(() => document.querySelectorAll('*').forEach((e) => { if (e.scrollTop > 0) e.scrollTop = 0; }));
/** Element an den oberen Rand seines Scrollbereichs */
const alignTop = (page: Page, testId: string) => page.getByTestId(testId).first().evaluate((el) => {
  let box: HTMLElement | null = el as HTMLElement;
  while (box && !(box.scrollHeight > box.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 14;
});

/** Zwei Wochen voraus: weit genug von Feiertagen und Ferienpausen */
async function calendar(page: Page) {
  await go(page, '/calendar', 6000);
  await scrollToTop(page);
  for (let i = 0; i < 2; i++) { await page.getByTestId('week-next').first().click(); await page.waitForTimeout(800); }
  await page.waitForTimeout(4000);
}

test('Handy', async ({ browser }) => {
  const names = wanted('montag', 'termin', 'treffen', 'mitfahrt', 'umfrage', 'chats', 'neuigkeiten', 'suche');
  test.skip(!names.length);
  await wear('tri');
  const event = await nextOccurrence('Koppeltraining Rad + Lauf'), meeting = await nextOccurrence('Treffen Trainerteam');
  const [poll] = await ownerSql<{ c: string }>("SELECT m.conversation_id AS c FROM poll p JOIN message m ON m.id = p.id WHERE m.body LIKE 'Wohin soll das Trainingslager%' ORDER BY m.created_at DESC LIMIT 1");
  const { ctx, page } = await open(browser, 'tom');
  const steps: Record<string, () => Promise<unknown>> = {
    montag: () => calendar(page),
    termin: () => go(page, `/events/${event}`, 9000),
    treffen: () => go(page, `/events/${meeting}`),
    mitfahrt: async () => {
      await go(page, `/events/${event}`);
      await page.getByTestId('rides-toggle').first().click();
      await page.waitForTimeout(1000);
      await page.getByTestId('rides').first().scrollIntoViewIfNeeded();
    },
    umfrage: () => go(page, `/chats/${poll.c}`, 6000),
    chats: () => go(page, '/chats'),
    neuigkeiten: () => go(page, '/news'),
    suche: async () => {
      await go(page, '/search');
      await page.getByTestId('search-input').fill('schwimmen');
      await page.waitForTimeout(3500);
    },
  };
  for (const n of names) {
    await steps[n]();
    await shot(page, n, n === 'termin' ? 7000 : 1500);  // die Karte lädt ihren Stil neu
  }
  await ctx.close();
});

test('Rechner', async ({ browser }) => {
  const names = wanted('kalender', 'gruppe', 'verwaltung');
  test.skip(!names.length);
  await wear('tri');
  if (names.some((n) => n !== 'verwaltung')) {
    const [group] = await ownerSql<{ id: string }>("SELECT id FROM rudel WHERE name = 'Laufen'");
    const { ctx, page } = await open(browser, 'tom', RECHNER);
    if (names.includes('kalender')) { await calendar(page); await shot(page, 'kalender'); }
    if (names.includes('gruppe')) { await go(page, `/groups/${group.id}`); await shot(page, 'gruppe'); }
    await ctx.close();
  }
  if (names.includes('verwaltung')) {
    const { ctx, page } = await open(browser, 'ada', RECHNER);
    await go(page, '/admin', 7000);
    await shot(page, 'verwaltung');
    await ctx.close();
  }
});

test('Strecke und Funkloch', async ({ browser }) => {
  const names = wanted('strecke', 'funkloch');
  test.skip(!names.length);
  await wear('tri');
  const event = await nextOccurrence('Koppeltraining Rad + Lauf');
  const { ctx, page, setOffline } = await open(browser, 'tom', HANDY, true);
  await go(page, `/events/${event}`, 12_000);
  if (names.includes('strecke')) { await alignTop(page, 'route-map'); await page.waitForTimeout(2500); await shot(page, 'strecke', 4000); }
  if (names.includes('funkloch')) {
    await page.getByTestId('rsvp-declined').first().click();
    await page.waitForTimeout(4000);
    await page.getByTestId('rsvp-reason-skip').click({ timeout: 1500 }).catch(() => null);
    setOffline!(true);
    await expect(page.getByTestId('offline-banner')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('rsvp-going').first().click();
    await page.waitForTimeout(2000);
    await expect(page.getByTestId('rsvp-going').first()).toHaveAttribute('aria-pressed', 'true');
    await scrollToTop(page);
    await expect(page.getByTestId('pending').first()).toBeVisible();
    await shot(page, 'funkloch', 2500);
    setOffline!(false);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0, { timeout: 60_000 });
    await page.waitForTimeout(5000);
  }
  await ctx.close();
});

for (const club of ['rad', 'turn', 'tri'] as Club[])
  test(`Verein ${club}`, async ({ browser }) => {
    test.skip(!wanted(`heute-${club}`, `verein-${club}`).length);
    await wear(club);
    const { ctx, page } = await open(browser, 'tom');
    await go(page, '/', 9000);
    await shot(page, `heute-${club}`, 2000);
    await go(page, '/club', 6000);
    await shot(page, `verein-${club}`);
    await ctx.close();
    if (club !== 'tri') await wear('tri');
  });

test('Plugin', async ({ browser }) => {
  test.skip(!wanted('plugin', 'plugin-ausleihen').length);
  await wear('tri');
  const [modules] = await ownerSql<{ value: object }>("SELECT value FROM club_setting WHERE key = 'modules'");
  await setSetting('modules', { ...(modules?.value ?? {}), integrations: true, apps: true });
  await new Promise((r) => setTimeout(r, 7000));
  if (!(await ownerSql("SELECT 1 FROM plugin WHERE slug = $1 AND status = 'enabled'", [SLUG])).length) {
    const { ctx, page } = await openApp(browser, 'ada');
    await page.goto('/admin/plugins');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Plugin hochladen' }).click({ timeout: 60_000 });
    await (await chooser).setFiles('reports/bilder/plugin.zip');
    const card = page.getByTestId(`plugin-${SLUG}`);
    await expect(card.getByText('Vor der Installation prüfen')).toBeVisible();
    await card.getByLabel('Person für „Zeugwart“ suchen').fill('Tom');
    await card.getByRole('button', { name: /^Tom/ }).first().click();
    await card.getByRole('radio', { name: 'Im ganzen Verein' }).click();
    await card.getByRole('button', { name: 'Freigeben und aktivieren' }).click();
    await expect(page.getByText('Materialausleihe ist aktiv.')).toBeVisible();
    await ctx.close();
  }
  const visit = async (who: Persona, site: string) => {
    const { ctx, page } = await open(browser, who);
    await page.goto(`/plugin/${SLUG}/${site}`);
    const frame = page.getByTestId('plugin-frame').frameLocator('iframe');
    const agree = () => page.getByRole('button', { name: 'Zustimmen', exact: true }).click({ timeout: 4000 }).catch(() => null);
    const pick = (day: string) => frame.locator(`#tage button[value="${day}"]`).click({ timeout: 60_000 });
    const lend = async (what: string, ...days: string[]) => {
      for (const d of days) await pick(d);
      await frame.locator('#kacheln li', { hasText: what }).getByRole('button').last().click();
      await agree();
      await page.waitForTimeout(2500);
    };
    return { ctx, page, frame, agree, pick, lend };
  };
  // Nächstes Wochenende ab übermorgen, dazu Ausleihen davor und danach
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setUTCDate(start.getUTCDate() + ((6 - start.getUTCDay() + 7) % 7));
  const day = (n: number) => new Date(start.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const [sa, so] = [day(0), day(1)];
  if (!(await ownerSql("SELECT 1 FROM plugin_record WHERE collection = 'ausleihen' LIMIT 1")).length) {
    const admin = await visit('tom', 'verwaltung');
    await admin.frame.locator('#beispiele').click({ timeout: 60_000 });
    await admin.agree();
    await expect(admin.frame.locator('#kacheln li')).not.toHaveCount(0);
    await admin.ctx.close();
    const tom = await visit('tom', 'start');
    await tom.lend('Einer-Kajak', day(-1), so);
    await tom.lend('Einer-Kajak', sa);
    await tom.lend('Fahrradträger', day(-1), day(2));
    await tom.ctx.close();
    const mia = await visit('mia', 'start');
    await mia.lend('Neopren', day(14), day(15));
    await mia.lend('Pavillon', day(21));
    await mia.lend('Zelt', sa, so);
    await mia.ctx.close();
  }
  const { ctx, page, frame, pick } = await visit('mia', 'start');
  await pick(sa);
  await pick(so);
  await page.waitForTimeout(8000);
  await frame.locator('#tage').evaluate((el, d) => {
    const b = el.querySelector(`button[value="${d}"]`) as HTMLElement;
    el.scrollLeft += b.getBoundingClientRect().left - el.getBoundingClientRect().left - b.offsetWidth * 2;
  }, sa);
  await shot(page, 'plugin', 2500);
  await frame.locator('#ansichten button').last().click();
  await page.waitForTimeout(1500);
  await shot(page, 'plugin-ausleihen', 2500);
  await ctx.close();
});
