import { type Browser, type BrowserContext, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

export const PERSONAS = {
  ada: 'ada.admin@example.org',
  tom: 'tom.trainer@example.org',
  mia: 'mia.mitglied@example.org',
  pia: 'pia.privat@example.org',
  ole: 'ole.offline@example.org',
  eva: 'eva.extern@example.org',
} as const;
export type Persona = keyof typeof PERSONAS;

const REPORTS = path.resolve('reports');
export const authFile = (p: Persona) => path.join(REPORTS, 'auth', `${p}.json`);

/** Zitadel-Login (v2, deutsche Oberfläche): Loginname, Passwort, ggf. Hinweisseiten überspringen. Im Testsystem ist Zitadel
 * ein Anmeldeweg neben dem Link per Mail (SPEC-anmeldung, Weg `zitadel`); den Mail-Weg prüft 50-login-mail. */
export async function login(page: Page, persona: Persona) {
  await page.goto('/');
  await signIn(page, persona, 'home');
}

/** Von der Anmeldeseite aus, bis die Seite `until` zu sehen ist. */
export async function signIn(page: Page, persona: Persona, until: string) {
  await page.getByTestId('login-zitadel').click();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await page.getByTestId(until).isVisible().catch(() => false)) return;
    // Darstellung beim ersten Start (F-DAR-04): „Standard“ bestätigen; die gespeicherte Sitzung enthält die Wahl
    if (await keepStandardDisplay(page)) continue;
    const name = page.getByRole('textbox', { name: 'Loginname' });
    const pw = page.locator('input[type="password"]');
    if (await name.isVisible().catch(() => false)) {
      // Die Zitadel-Seite rendert das Feld gelegentlich neu („detached“): dann im nächsten Durchlauf erneut
      if (!(await name.fill(PERSONAS[persona], { timeout: 5000 }).then(() => true, () => false))) continue;
      await page.getByRole('button', { name: 'Weiter', exact: true }).click({ timeout: 5000 }).catch(() => undefined);
    } else if (await pw.isVisible().catch(() => false)) {
      if (!(await pw.fill(process.env.CF_TEST_PASSWORD!, { timeout: 5000 }).then(() => true, () => false))) continue;
      await page.getByRole('button', { name: 'Weiter', exact: true }).click({ timeout: 5000 }).catch(() => undefined);
    } else {
      const skip = page.getByRole('button', { name: /Überspringen|Später|Skip/i });
      if (await skip.isVisible().catch(() => false)) await skip.click();
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`Login für ${persona} nicht abgeschlossen, URL ${page.url()}`);
}

/** Bestätigt auf der Auswahl beim ersten Start die vorgewählte Darstellung „Standard“; true, wenn sie zu sehen war. */
export async function keepStandardDisplay(page: Page): Promise<boolean> {
  const confirm = page.getByTestId('display-choice-confirm');
  if (!(await confirm.isVisible().catch(() => false))) return false;
  await confirm.click();
  return true;
}

export async function saveSession(browser: Browser, persona: Persona) {
  const ctx = await browser.newContext({ baseURL: process.env.CF_BASE_URL, ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const page = await ctx.newPage();
  await login(page, persona);
  fs.mkdirSync(path.dirname(authFile(persona)), { recursive: true });
  await ctx.storageState({ path: authFile(persona) });
  await ctx.close();
}

export interface Session {
  ctx: BrowserContext;
  page: Page;
  /** Nur bei `offlineable`: trennt alle Verbindungen des Browsers (auch Sync-Worker) bzw. stellt sie wieder her. */
  setOffline?: (offline: boolean) => void;
}

/** Lokaler CONNECT-Proxy als Netzschalter; `context.setOffline` erreicht den Shared Worker der Synchronisation nicht. */
async function startProxy() {
  const sockets = new Set<net.Socket>();
  let offline = false;
  const track = (s: net.Socket) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => s.destroy());
  };
  const server = http.createServer((_, res) => res.writeHead(502).end());
  server.on('connect', (req, client, head) => {
    track(client);
    if (offline) return void client.destroy();
    const [host, port] = req.url!.split(':');
    const up = net.connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    track(up);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    setOffline(v: boolean) {
      offline = v;
      if (v) sockets.forEach((s) => s.destroy());
    },
    close: () => {
      sockets.forEach((s) => s.destroy());
      server.close();
    },
  };
}

/** Gerät für `openApp` über die Fenstergröße hinaus (Bildschirmgrößen, `44-groessen.spec.ts`). */
export interface DeviceOptions {
  deviceScaleFactor?: number;
  isMobile?: boolean;
  hasTouch?: boolean;
  /** Basis-Schriftgröße des Browsers in px (Standard 16; 32 = Schrift 200 %). */
  rootFontPx?: number;
}

/** Neuer Browserkontext mit gespeicherter Sitzung (leere lokale Datenbank). Wartet auf „Heute“ und wechselt in den Kalender. */
export async function openApp(
  browser: Browser,
  persona: Persona,
  viewport = { width: 390, height: 844 },
  offlineable = false,
  device: DeviceOptions = {},
): Promise<Session> {
  const proxy = offlineable ? await startProxy() : null;
  const ctx = await browser.newContext({
    proxy: proxy ? { server: proxy.url } : undefined,
    storageState: authFile(persona),
    ignoreHTTPSErrors: true,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    viewport,
    deviceScaleFactor: device.deviceScaleFactor,
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
    baseURL: process.env.CF_BASE_URL,
  });
  // Wie die Einstellung „Schriftgröße“ des Browsers: die App liest die Größe am Wurzelelement beim ersten Text
  if (device.rootFontPx)
    await ctx.addInitScript((px: number) => {
      const apply = () => {
        if (!document.documentElement) return false;
        document.documentElement.style.fontSize = `${px}px`;
        return true;
      };
      if (!apply()) new MutationObserver((_, o) => void (apply() && o.disconnect())).observe(document, { childList: true });
    }, device.rootFontPx);
  const page = await ctx.newPage();
  await page.goto('/');
  // Sitzungen aus älteren Läufen enthalten noch keine Wahl der Darstellung
  await expect(page.getByTestId('home').or(page.getByTestId('display-choice'))).toBeVisible({ timeout: 60_000 });
  await keepStandardDisplay(page);
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
  await synced(page);
  await gotoCalendar(page);
  if (proxy) ctx.on('close', proxy.close);
  return { ctx, page, setOffline: proxy?.setOffline };
}

/**
 * Darstellungsfehler auf der aktuellen Seite (NF-UX-01, NF-A11Y-01):
 * - Die Seite scrollt waagerecht, oder eine senkrechte Scrollfläche ist innen breiter als sie selbst (react-native-web
 *   schneidet dort waagerecht ab, statt zu scrollen: Inhalt rechts wäre unerreichbar).
 * - Eine Tippfläche ist kleiner als `minTarget` (Standard 44 px). Ausgenommen: Verweise im Fließtext (WCAG 2.5.8) und
 *   Schalter (react-native-web zeichnet `Switch` als 40×20-Feld; die beschriftete Zeile steht daneben, nativ gelten die
 *   Größen des Systems).
 * Waagerecht scrollende Leisten (Filter, Tage) sind gewollt und zählen nicht.
 */
export async function layoutProblems(page: Page, minTarget = 44): Promise<string[]> {
  return page.evaluate((min) => {
    const out: string[] = [];
    const vw = document.documentElement.clientWidth;
    const label = (el: Element) => {
      const host = el.closest('[data-testid]')?.getAttribute('data-testid');
      const text = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      return `${el.getAttribute('role') ?? el.tagName.toLowerCase()}${host ? ` [${host}]` : ''} „${text}“`;
    };
    // Das innerste Element, das rechts über `edge` hinausragt, nennt die Ursache. Was ein Vorfahr unterhalb von `box`
    // abschneidet (Wochenleiste, waagerechte Listen), zählt nicht.
    const culprit = (box: HTMLElement, edge: number) => {
      const clipped = (c: HTMLElement) => {
        for (let p = c.parentElement; p && p !== box; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true;
        return false;
      };
      const c = Array.from(box.querySelectorAll<HTMLElement>('*'))
        .filter((e) => e.getBoundingClientRect().right > edge + 1 && e.getBoundingClientRect().width > 0 && !clipped(e))
        .filter((e, _, all) => !all.some((o) => o !== e && e.contains(o)))[0];
      return c ? `, ragt hinaus: ${label(c)} (${Math.round(c.getBoundingClientRect().width)} px)` : '';
    };
    const root = document.scrollingElement ?? document.documentElement;
    if (root.scrollWidth > vw + 1) out.push(`Seite ${root.scrollWidth} px breit bei ${vw} px Fenster${culprit(document.body, vw)}`);
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      const cs = getComputedStyle(el);
      const vertical = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && cs.overflowX === 'hidden';
      if (vertical && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
        out.push(`waagerecht abgeschnitten in ${label(el)}: Inhalt ${el.scrollWidth} px, Fläche ${el.clientWidth} px${culprit(el, el.getBoundingClientRect().right)}`);
    }
    const targets =
      'button, a, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="tab"], [role="radio"], [role="checkbox"], [role="menuitem"], [role="option"]';
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>(targets))) {
      if (el.matches('[role="switch"], input[type="checkbox"]') || el.closest('[aria-hidden="true"]')) continue;
      const r = el.getBoundingClientRect();
      // Nur für Screenreader (1 px) oder nicht gezeichnet
      if (r.width < 2 || r.height < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'inline' || Number(cs.opacity) === 0) continue;
      if (r.width + 0.5 < min || r.height + 0.5 < min) out.push(`Tippfläche ${Math.round(r.width)}×${Math.round(r.height)} px: ${label(el)}`);
    }
    return [...new Set(out)];
  }, minTarget);
}

/** Prüft die Darstellung (siehe `layoutProblems`); `where` nennt die Seite in der Fehlermeldung. */
export async function expectLayout(page: Page, where: string, minTarget = 44) {
  // Einblenden und Wochenwechsel gleiten kurz; erst danach messen
  await page.waitForTimeout(400);
  const problems = await layoutProblems(page, minTarget);
  expect(problems, `${where}:\n${problems.join('\n')}`).toEqual([]);
}

export const synced = (page: Page) => expect(page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });

/** Neuester Fixture-Termin (Titel endet auf Zeitstempel, siehe seed.py e2e): liefert die Occurrence-ID. */
export async function fixtureId(page: Page, title: string): Promise<string> {
  const cards = page.locator('[data-testid^="occ-"]', { hasText: title });
  await expect(cards.first()).toBeVisible({ timeout: 60_000 });
  const rows = await cards.evaluateAll((els) =>
    els.map((e) => ({ id: e.getAttribute('data-testid')!.slice(4), text: (e as HTMLElement).innerText })),
  );
  rows.sort((a, b) => (b.text.match(/\d{14}/)?.[0] ?? '').localeCompare(a.text.match(/\d{14}/)?.[0] ?? ''));
  return rows[0].id;
}

export async function gotoCalendar(page: Page) {
  await page.getByTestId('nav-kalender').click();
  await expect(page.getByTestId('calendar')).toBeVisible();
}

export async function gotoHome(page: Page) {
  await page.getByTestId('nav-heute').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** Gruppen, Mitglieder und Verwaltung: am Desktop in der Seitenleiste, am Handy und Tablet unter „Verein“. */
export async function viaClub(page: Page, testId: string) {
  const entry = page.locator(`[data-testid="${testId}"]:visible`);
  if (!(await entry.count())) {
    await page.getByTestId('nav-verein').click();
    await expect(page.getByTestId('club-page')).toBeVisible();
  }
  await entry.click();
}

/** Suche und Glocke stehen am Handy nur im Kopf der Hauptseiten, Unterseiten haben dort nur ihren Titel. */
export async function fromHeader(page: Page, testId: 'nav-suche' | 'nav-glocke') {
  const button = page.locator(`[data-testid="${testId}"]:visible`);
  if (!(await button.count())) await gotoHome(page);
  await button.click();
}

export async function openOccurrence(page: Page, id: string) {
  if (!(await page.getByTestId('calendar').isVisible().catch(() => false))) await gotoCalendar(page);
  const row = page.getByTestId(`occ-${id}`);
  const folded = page.locator('[data-testid^="cancelled-"][aria-expanded="false"]');
  // Mehrere Absagen an einem Tag stehen in einer Zeile
  await expect(async () => {
    if (!(await row.count()) && (await folded.count())) await folded.first().click({ timeout: 2000 });
    await expect(row).toHaveCount(1, { timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await row.click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
}

/** Zeile der Terminseite aufklappen: `occ-people` („Wer kommt“) oder `rides` („Mitfahren“); am Rechner steht sie schon offen. */
export async function unfold(page: Page, row: 'occ-people' | 'rides') {
  const toggle = page.getByTestId(`${row}-toggle`);
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** Eintrag im Menü „…“ der Terminseite: Bearbeiten, Anhängen oder Änderungsverlauf. */
export async function occMenu(page: Page, item: 'occ-edit' | 'occurrence-attach' | 'occ-history') {
  await page.getByTestId('occ-menu').first().click();
  await page.getByTestId(item).click();
}

/** Karte eines Plugins unter „Verein“ aufklappen: Dort steht sie als Zeile. */
export async function unfoldCard(card: Locator) {
  const toggle = card.locator('[data-testid$="-toggle"]').first();
  await expect(toggle).toBeVisible({ timeout: 60_000 });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

/** Zeile in „Profil bearbeiten“ aufklappen. */
export async function openField(page: Page, field: string) {
  const row = page.getByTestId(`pf-${field}-open`);
  await expect(row).toBeVisible({ timeout: 60_000 });
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
}

export async function openChannel(page: Page, rudelName: string) {
  await viaClub(page, 'nav-rudel');
  await page.getByTestId('rudel-list').getByText(rudelName, { exact: true }).click();
  await expect(page.getByTestId('channel')).toBeVisible();
}

/** Zeile der Chat-Liste (Karte `chat-<id>`), die den Text enthält. */
export const chatRow = (page: Page, needle: string | RegExp) =>
  page.locator('[data-testid^="chat-"]').filter({ has: page.getByTestId('chat-title') }).filter({ hasText: needle });

/** Zeile der Chat-Liste, deren Titel genau so lautet (unterscheidet z. B. eine DM von Kanälen mit Nachrichten derselben Person). */
export const chatByTitle = (page: Page, title: string) =>
  page.locator('[data-testid^="chat-"]').filter({ has: page.getByTestId('chat-title').filter({ hasText: new RegExp(`^${title}$`) }) });

export async function openChats(page: Page) {
  await page.getByTestId('nav-chats').click();
  await expect(page.getByTestId('chats')).toBeVisible();
}

/** Öffnet eine Unterhaltung über die Chat-Liste. */
export async function openChat(page: Page, needle: string | RegExp) {
  await openChats(page);
  await chatRow(page, needle).first().click();
  await expect(page.getByTestId('conversation-page')).toBeVisible();
}

/** „Neuer Chat“ über das „+“: Geht dort mehr als das, fragt erst ein Blatt, was man vorhat. */
export async function newDirect(page: Page) {
  await page.getByTestId('chat-new').click();
  const direct = page.getByTestId('chat-new-direct');
  await expect(direct.or(page.getByTestId('chat-new-page')).first()).toBeVisible();
  if (await direct.isVisible()) await direct.click();
  await expect(page.getByTestId('chat-new-page')).toBeVisible();
}

export async function say(page: Page, text: string) {
  await page.getByTestId('composer').fill(text);
  await page.getByTestId('send').click();
  await expect(page.getByTestId('message').filter({ hasText: text })).toBeVisible();
}

/** Setzt die Zusage und wartet, bis der Server bestätigt hat (kein pending mehr). */
export async function answer(page: Page, status: 'going' | 'maybe' | 'declined') {
  await page.getByTestId(`rsvp-${status}`).click();
  await expect(page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
}

/** Zeitstempel (ms, Date.now) des nächsten Klicks auf das Element; Messung ohne Playwright-Umweg. */
export async function armClick(el: Locator) {
  await el.evaluate((n) => {
    n.addEventListener('click', () => ((window as any).__t0 = Date.now()), { capture: true, once: true });
  });
}
export const clickTime = (page: Page) => page.evaluate<number>('window.__t0');

/** Löst auf, sobald sich der Text des Elements von `before` unterscheidet bzw. `needle` im Seitentext steht. */
export function watchChange(page: Page, testId: string, before: string): Promise<number> {
  return page.evaluate(
    ([id, b]) =>
      new Promise<number>((resolve) => {
        const check = () => {
          const t = document.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
          if (t !== b) {
            obs.disconnect();
            resolve(Date.now());
          }
        };
        const obs = new MutationObserver(check);
        obs.observe(document.body, { subtree: true, childList: true, characterData: true });
        check();
      }),
    [testId, before] as const,
  );
}

export function watchText(page: Page, needle: string): Promise<number> {
  return page.evaluate(
    (n) =>
      new Promise<number>((resolve) => {
        const check = () => {
          if (document.body.innerText.includes(n)) {
            obs.disconnect();
            resolve(Date.now());
          }
        };
        const obs = new MutationObserver(check);
        obs.observe(document.body, { subtree: true, childList: true, characterData: true });
        check();
      }),
    needle,
  );
}

export function percentile(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

export function stats(xs: number[]) {
  return { n: xs.length, min: Math.min(...xs), p50: percentile(xs, 50), p95: percentile(xs, 95), max: Math.max(...xs), samples: xs };
}

export function writeMeasurement(key: string, value: unknown) {
  const file = path.join(REPORTS, 'measurements.json');
  fs.mkdirSync(REPORTS, { recursive: true });
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    /* neu */
  }
  cur[key] = value;
  fs.writeFileSync(file, JSON.stringify(cur, null, 2));
}

/** Direkter Datenbankzugriff als Eigentümer (nur für Tests, die Zeit überspringen oder Zustand zurücksetzen). */
export async function ownerSql<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { Client } = await import('pg');
  const client = new Client({ connectionString: process.env.CF_E2E_DB_URL });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}

/**
 * Tageslimit für Meldungen (10 je Person in 24 Stunden): Meldungen früherer Läufe am selben Tag aus dem Zeitfenster
 * schieben. Sonst scheitert `report.create` nach einigen Läufen mit 429 in der Warteschlange, während die App „Danke“
 * zeigt.
 */
export async function resetReportLimit(persona: Persona) {
  await ownerSql(
    `UPDATE report SET created_at = created_at - interval '1 day'
     WHERE created_at > now() - interval '24 hours'
       AND reporter_id IN (SELECT member_id FROM member_email WHERE email_normalized = $1)`,
    [PERSONAS[persona]],
  );
}

const LIMIT_MARK = 'E2E-Tageslimit';

/** Tageslimit der Meldungen (10 in 24 Stunden) mit Platzhalter-Meldungen ausschöpfen; aufräumen mit clearReportLimit. */
export async function fillReportLimit(persona: Persona) {
  await resetReportLimit(persona);
  await ownerSql(
    `INSERT INTO report (id, target_type, target_id, reporter_id, reason, comment, scope)
     SELECT gen_random_uuid(), 'member_profile', gen_random_uuid(), m.member_id, 'spam', $2, 'club'
     FROM (SELECT member_id FROM member_email WHERE email_normalized = $1 LIMIT 1) m, generate_series(1, 10)`,
    [PERSONAS[persona], LIMIT_MARK],
  );
}

export async function clearReportLimit() {
  await ownerSql('DELETE FROM report WHERE comment = $1', [LIMIT_MARK]);
}

// ---------------------------------------------------------------- Anmelde-Mails (Mailpit)

export const MAILPIT = process.env.CF_MAILPIT_URL ?? '';

interface MailSummary {
  ID: string;
  Created: string;
}

// Schon gelieferte Mails: Bei zwei Anmeldungen kurz nacheinander läge die vorige noch im Spielraum von `since`
const readMails = new Set<string>();

/** Text der neuesten Anmelde-Mail an `to`, die nach `since` eingegangen ist; jede Mail kommt nur einmal. */
export async function loginMail(to: string, since: number, timeout = 60_000): Promise<string> {
  expect(MAILPIT, 'CF_MAILPIT_URL fehlt (Mailpit gehört zum Testsystem, deploy/compose.yaml)').not.toBe('');
  const query = encodeURIComponent(`subject:"ist dein Code" to:${to}`);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${query}`);
    const { messages } = (await res.json()) as { messages: MailSummary[] };
    const fresh = messages.find((m) => Date.parse(m.Created) >= since - 1000 && !readMails.has(m.ID));
    if (fresh) {
      readMails.add(fresh.ID);
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${fresh.ID}`)).json()) as { Text: string };
      return msg.Text;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Keine Anmelde-Mail an ${to} in Mailpit`);
}

/** Der Browser gehört ab jetzt einer anderen Person: Cookies ihrer gespeicherten Sitzung statt der bisherigen. */
export async function swapSession(ctx: BrowserContext, persona: Persona) {
  await ctx.clearCookies();
  await ctx.addCookies((JSON.parse(fs.readFileSync(authFile(persona), 'utf8')) as { cookies: Parameters<BrowserContext['addCookies']>[0] }).cookies);
}

/**
 * Hält die Frage nach dem Token fest, bis die gelieferte Funktion sie freigibt. Nach `swapSession` bemerkt so der Aufruf
 * selbst den Personenwechsel; sonst lädt der Tab manchmal vorher neu, und seine Antwort fehlt.
 */
export async function holdToken(page: Page): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/v1/auth/token', async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

/**
 * Gibt mit `page.route` gesperrte Commands wieder frei. Nicht mit `page.unroute`: Eine Anfrage, die genau dabei hinausgeht,
 * bekommt manchmal nie eine Antwort, und die Warteschlange steht bis zum Zeitlimit der App.
 */
export async function letCommandsPass(page: Page): Promise<void> {
  await page.route('**/api/v1/commands/**', (route) => route.continue());
}

/** Meldet auf der gerade offenen Seite erneut an; Zitadel fragt je nach eigener Sitzung nach Name und Passwort. */
export async function signInAgain(page: Page, panel: string, next: string | Locator) {
  await page.getByTestId(panel).getByTestId('login-zitadel').click();
  const form = typeof next === 'string' ? page.getByTestId(next) : next;
  for (let i = 0; i < 120 && !(await form.isVisible().catch(() => false)); i++) {
    const name = page.getByRole('textbox', { name: 'Loginname' });
    const pw = page.locator('input[type="password"]');
    if (await name.isVisible().catch(() => false)) await name.fill(PERSONAS.ada, { timeout: 5000 }).catch(() => undefined);
    else if (await pw.isVisible().catch(() => false)) await pw.fill(process.env.CF_TEST_PASSWORD!, { timeout: 5000 }).catch(() => undefined);
    await page.getByRole('button', { name: 'Weiter', exact: true }).click({ timeout: 1000 }).catch(() => undefined);
    await page.waitForTimeout(500);
  }
  await expect(form).toBeVisible();
}

/**
 * Einzeltermin der E2E-Gruppe, `hours` Stunden ab jetzt; verantwortlich ist `responsible`. Aufräumen: `deleted_at` setzen.
 */
export async function tempEvent(title: string, hours: number, responsible: Persona): Promise<{ event: string; occ: string }> {
  const { randomUUID } = await import('node:crypto');
  const event = randomUUID();
  const occ = randomUUID();
  await ownerSql(
    `INSERT INTO event (id, title, local_start, duration_min, visibility, location, created_by)
     SELECT $1, $2, date_trunc('minute', now() + make_interval(hours => $3) ) AT TIME ZONE 'Europe/Berlin', 60, 'rudel', 'Halle 1', e.created_by
     FROM event e WHERE e.title LIKE 'E2E Latenz %' AND e.deleted_at IS NULL LIMIT 1`,
    [event, title, hours],
  );
  await ownerSql(
    `INSERT INTO event_rudel (id, event_id, rudel_id)
     SELECT $1, $2, er.rudel_id FROM event e JOIN event_rudel er ON er.event_id = e.id WHERE e.title LIKE 'E2E Latenz %' AND e.deleted_at IS NULL LIMIT 1`,
    [randomUUID(), event],
  );
  await ownerSql(
    `INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
     SELECT $1, id, local_start::date, local_start AT TIME ZONE 'Europe/Berlin', local_start AT TIME ZONE 'Europe/Berlin' + interval '1 hour' FROM event WHERE id = $2`,
    [occ, event],
  );
  await ownerSql('INSERT INTO occurrence_stats (id) VALUES ($1)', [occ]);
  await ownerSql(
    `INSERT INTO event_responsible (id, event_id, member_id)
     SELECT $1, $2, member_id FROM member_email WHERE email_normalized = $3 LIMIT 1`,
    [randomUUID(), event, PERSONAS[responsible]],
  );
  return { event, occ };
}

/** Zeile im Terminformular aufklappen (`where`, `who`, `repeat`, `rsvp`, `more` …); was am Handy unter „Mehr“ steht, öffnet es zuerst. */
export async function openFormRow(page: Page, id: string) {
  const row = page.getByTestId(`ev-row-${id}-toggle`);
  const extras = page.getByTestId('ev-row-extras-toggle');
  await expect(row.or(extras).first()).toBeVisible();
  // Lädt die Zeile „Vorlage“ erst jetzt, rückt „Mehr“ nach unten und der Klick geht daneben: dann noch einmal
  await expect(async () => {
    if (!(await row.count()) && (await extras.getAttribute('aria-expanded', { timeout: 1000 })) !== 'true') await extras.click({ timeout: 2000 });
    await expect(row).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}
