import { expect, test } from '@playwright/test';

import { chatByTitle, fromHeader, gotoCalendar, openApp, openChannel, openChats, ownerSql, say, synced } from './helpers';
import { count, createEvent, EMAIL, expectInBell, expectNotInBell, gotoSettings, openSingle, stamp } from './notify-helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

test('Profil: Zeilen stehen beim ersten Erscheinen an ihrem Platz, auch wenn der Server spät antwortet', async ({ browser }) => {
  // Rutscht eine Zeile zwischen Drücken und Loslassen weg, geht der Tipp verloren. Der Beobachter sieht jeden Zwischenstand.
  const { ctx, page } = await openApp(browser, 'ole');
  let plugins: unknown[] = [{ slug: 'probe' }];
  await page.route('**/api/v1/me/plugins', async (r) => {
    await new Promise((done) => setTimeout(done, 800));
    await r.fulfill({ json: plugins });
  });
  await page.route('**/api/v1/me/ical-token', async (r) => {
    await new Promise((done) => setTimeout(done, 800));
    await r.fulfill({ json: null });
  });
  await page.evaluate(() => {
    const w = window as unknown as { rowTops: Record<string, number[]> };
    w.rowTops = {};
    new MutationObserver(() => {
      for (const id of ['profile-notifications-open', 'profile-display-open', 'profile-rules-open', 'profile-logout']) {
        const row = document.querySelector(`[data-testid="${id}"]`);
        if (!row) continue;
        const tops = (w.rowTops[id] ??= []);
        const top = Math.round(row.getBoundingClientRect().top);
        if (tops.at(-1) !== top) tops.push(top);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  });
  // Fällt das letzte Plugin weg, geht die Zeile erst beim nächsten Öffnen
  for (const [some, rows] of [[true, 1], [false, 1], [false, 0]] as const) {
    if (!some) plugins = [];
    await gotoCalendar(page);
    await page.evaluate(() => ((window as unknown as { rowTops: object }).rowTops = {}));
    const answer = page.waitForResponse('**/api/v1/me/plugins');
    await page.getByTestId('nav-profil').click();
    await answer; // die Seite wartet darauf, damit danach nichts mehr rutscht und keine Lücke bleibt
    await expect(page.getByTestId('profile-my-rudel')).toBeVisible();
    await expect(page.getByTestId('profile-plugins-open')).toHaveCount(rows);
    await expect(page.getByTestId('ical-create')).toBeVisible();
    await page.waitForTimeout(500);
    const tops = await page.evaluate(() => (window as unknown as { rowTops: Record<string, number[]> }).rowTops);
    expect(Object.keys(tops)).toHaveLength(4);
    for (const [id, seen] of Object.entries(tops)) expect(seen, id).toHaveLength(1);
  }
  await ctx.close();
});

test('Einstellungen: Ole stellt die Glocke für „Neuer Termin“ ab, Mia bekommt den Eintrag, Ole nicht (F-NOT-02 AK1)', async ({ browser }) => {
  const ole = await openApp(browser, 'ole');
  const mia = await openApp(browser, 'mia');
  const tom = await openApp(browser, 'tom');

  await gotoSettings(ole.page);
  await openSingle(ole.page);
  await expect(ole.page.getByTestId('pref-event_created-bell')).toBeVisible();
  await expect(ole.page.getByTestId('pref-event_created-changed')).toHaveCount(0); // Standard: Glocke an, nichts geändert
  await ole.page.getByTestId('pref-event_created-bell').click();
  await expect(ole.page.getByTestId('pref-event_created-changed')).toBeVisible();
  await expect
    .poll(() => count(`SELECT 1 FROM notification_pref p JOIN member m ON m.id = p.member_id
                       WHERE m.email = $1 AND p.event_type = 'event_created' AND p.bell = false`, 'ole'), { timeout: 30_000 })
    .toBe(1);

  const title = `E2E Glocke ${stamp()}`;
  await createEvent(tom.page, title);

  // Mia (Rudel „Schwimmen“) bekommt den Eintrag; Tom als Urheber nie
  await fromHeader(mia.page, 'nav-glocke');
  await expectInBell(mia.page, title);
  await fromHeader(tom.page, 'nav-glocke');
  await expectNotInBell(tom.page, title);

  // Ole hat die Glocke abgestellt: auch nach dem Sync kein Eintrag, weder lokal noch auf dem Server
  await fromHeader(ole.page, 'nav-glocke');
  await synced(ole.page);
  await expectNotInBell(ole.page, title);
  // bei einem Fehlschlag zeigt die Ausgabe Art und Zeitpunkt des Eintrags (und die Einstellung zu dem Zeitpunkt)
  expect(await ownerSql(`SELECT n.type, n.created_at FROM notification n JOIN member m ON m.id = n.member_id
                         WHERE m.email = $1 AND n.body LIKE $2`, [EMAIL.ole, `${title}%`])).toEqual([]);
  expect(await count(`SELECT 1 FROM notification n JOIN member m ON m.id = n.member_id WHERE m.email = $1 AND n.body LIKE $2`, 'mia', `${title}%`)).toBe(1);

  // Der Termin ist Testmüll. Ohne ihn erzeugt ein späteres Abspielen der Outbox (Einstellungen gelten dann „jetzt“,
  // nicht wie damals) keinen nachträglichen Eintrag für Ole.
  await ownerSql(`UPDATE event SET deleted_at = now() WHERE title = $1`, [title]);

  // Zurück auf Standard: die Abweichung verschwindet
  await gotoSettings(ole.page);
  await openSingle(ole.page);
  await ole.page.getByTestId('pref-event_created-reset').click();
  await expect(ole.page.getByTestId('pref-event_created-changed')).toHaveCount(0);
  await expect
    .poll(() => count(`SELECT 1 FROM notification_pref p JOIN member m ON m.id = p.member_id
                       WHERE m.email = $1 AND p.event_type = 'event_created'`, 'ole'), { timeout: 30_000 })
    .toBe(0);
  for (const s of [ole, mia, tom]) await s.ctx.close();
});

test('Stufen: „Nur Glocke“ auch offline, einzelne Abweichung heißt „Eigene Auswahl“ und wird erst nach Hinweis ersetzt', async ({ browser }) => {
  const wipe = () => ownerSql(`DELETE FROM notification_pref WHERE member_id = (SELECT id FROM member WHERE email = $1)`, [EMAIL.ole]);
  const rows = (where: string) => count(`SELECT 1 FROM notification_pref p JOIN member m ON m.id = p.member_id WHERE m.email = $1 AND ${where}`, 'ole');
  await wipe();
  const { ctx, page, setOffline } = await openApp(browser, 'ole', undefined, true);
  const level = (key: string) => page.getByTestId(`level-${key}`);
  try {
    await gotoSettings(page);
    await expect(level('default')).toHaveAttribute('aria-checked', 'true');
    await expect(level('custom')).toHaveCount(0);

    await setOffline!(true);
    await level('bell').click();
    await expect(level('bell')).toHaveAttribute('aria-checked', 'true');
    await setOffline!(false);
    await expect.poll(() => rows(`p.event_type = 'direct_message' AND p.push = false`), { timeout: 60_000 }).toBe(1);
    await expect.poll(() => rows(`p.event_type = 'reminder' AND p.push = false AND p.bell = true`), { timeout: 30_000 }).toBe(1);
    expect(await rows(`p.event_type = 'news_important' AND p.mail IS NOT NULL`)).toBe(0); // Pflichtmail

    await openSingle(page);
    await page.getByTestId('pref-event_created-bell').click();
    await expect(level('custom')).toHaveAttribute('aria-checked', 'true');
    await level('default').click();
    await expect(page.getByTestId('level-confirm')).toBeVisible();
    await page.getByTestId('level-cancel').click();
    await expect(level('custom')).toHaveAttribute('aria-checked', 'true');
    await level('default').click();
    await page.getByTestId('level-replace').click();
    await expect(level('default')).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => rows('true'), { timeout: 60_000 }).toBe(0);
  } finally {
    await ctx.close();
    await wipe();
  }
});

test('Glocke: Entscheidungen stehen oben, Gleiches ist gebündelt und lässt sich öffnen', async ({ browser }) => {
  const n = stamp();
  const add = (type: string, body: string) =>
    ownerSql(`INSERT INTO notification (id, member_id, type, title, body, target_url)
              SELECT gen_random_uuid(), id, $2, 'Probe', $3, '/calendar?probe=' || $3 FROM member WHERE email = $1`, [EMAIL.ole, type, `${body} ${n}`]);
  try {
    await add('event_created', 'Erster');
    await add('event_created', 'Zweiter');
    await add('occurrence_cancelled', 'Absage A');
    await add('occurrence_cancelled', 'Absage B');
    await add('news_not_published', 'Entwurf');
    const { ctx, page } = await openApp(browser, 'ole');
    await fromHeader(page, 'nav-glocke');
    const row = (text: string) => page.getByTestId('notification').filter({ hasText: `${text} ${n}` });
    const waiting = page.getByTestId('bell-waiting');
    await expect(waiting.getByTestId('notification').filter({ hasText: `Entwurf ${n}` })).toBeVisible({ timeout: 60_000 });
    for (const t of ['Absage A', 'Absage B']) await expect(row(t)).toBeVisible(); // Absagen nie im Bündel
    await expect(row('Erster')).toHaveCount(0);
    await expect(page.getByTestId('notification-group').filter({ hasText: /\d+ neue / }).first()).toBeVisible();
    await expectInBell(page, `Erster ${n}`);
    await expect(row('Zweiter')).toBeVisible();

    // Gelesen rückt die Entscheidung an ihren Tag, sie verschwindet nicht
    await page.getByTestId('notifications-read-all').click();
    await expect(waiting).toHaveCount(0);
    await expect(row('Entwurf')).toBeVisible();
    await ctx.close();
  } finally {
    await ownerSql(`DELETE FROM notification WHERE title = 'Probe' AND member_id = (SELECT id FROM member WHERE email = $1)`, [EMAIL.ole]);
  }
});

test('Stumm: die Erwähnung kommt trotzdem, die gewöhnliche Nachricht nicht; „Alle als gelesen“ bleibt (F-CHAT-03 AK4, F-NOT-01)', async ({ browser }) => {
  const ole = await openApp(browser, 'ole');
  const mia = await openApp(browser, 'mia');
  const level = () =>
    ownerSql<{ notify_level: string | null }>(
      `SELECT p.notify_level FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id
       JOIN rudel r ON r.id = c.rudel_id JOIN member m ON m.id = p.member_id
       WHERE m.email = $1 AND c.kind = 'channel' AND r.name = 'Schwimmen Frühgruppe'`,
      [EMAIL.ole],
    ).then((r) => r[0]?.notify_level ?? null);

  // Ole schaltet den Kanal stumm
  await openChats(ole.page);
  await chatByTitle(ole.page, 'Schwimmen Frühgruppe').click();
  await expect(ole.page.getByTestId('conversation-page')).toBeVisible();
  await ole.page.getByTestId('rudel-menu').click();
  await ole.page.getByTestId('chat-notify').click();
  await ole.page.getByTestId('chat-level-muted').click();
  await expect.poll(level, { timeout: 30_000 }).toBe('muted');
  await ole.page.getByTestId('chat-details-close').click();
  await openChats(ole.page);

  const n = stamp();
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  await say(mia.page, `Ganz normale Nachricht ${n}`);
  await mia.page.getByTestId('composer').fill('Hallo @Ole');
  await mia.page.getByTestId('mention-option').filter({ has: mia.page.getByText('Ole', { exact: true }) }).click();
  const mention = `Hallo @Ole bitte melden ${n}`;
  await mia.page.getByTestId('composer').fill(mention);
  await mia.page.getByTestId('send').click();

  await fromHeader(ole.page, 'nav-glocke');
  const entry = ole.page.getByTestId('notification').filter({ hasText: mention });
  await expect(entry).toBeVisible({ timeout: 60_000 });
  await expect(entry).toContainText('Mia hat dich erwähnt');
  await expectNotInBell(ole.page, `Ganz normale Nachricht ${n}`);
  const pushes = () =>
    ownerSql<{ body: string }>(
      `SELECT d.body FROM notification_delivery d JOIN member m ON m.id = d.member_id
       WHERE m.email = $1 AND d.rule_key IN ('mention', 'chat_message') AND d.channel = 'push' AND d.body LIKE $2`,
      [EMAIL.ole, `%${n}`],
    ).then((r) => r.map((x) => x.body));
  await expect.poll(pushes, { timeout: 30_000 }).toEqual([mention]); // Push nur für die Erwähnung

  // „Alle als gelesen markieren“: Zeichen und Markierungen verschwinden und bleiben nach einem Neustart weg
  await expect(ole.page.getByTestId('notification-unread').first()).toBeVisible();
  await ole.page.getByTestId('notifications-read-all').click();
  await expect(ole.page.getByTestId('notification-unread')).toHaveCount(0);
  await expect(ole.page.getByTestId('notifications-read-all')).toBeDisabled();
  await expect
    .poll(() => count(`SELECT 1 FROM notification n JOIN member m ON m.id = n.member_id WHERE m.email = $1 AND n.read_at IS NULL`, 'ole'), { timeout: 30_000 })
    .toBe(0);
  const again = await openApp(browser, 'ole'); // leere lokale Datenbank, alles kommt vom Server
  await fromHeader(again.page, 'nav-glocke');
  await expect(again.page.getByTestId('notification').filter({ hasText: mention })).toBeVisible({ timeout: 60_000 });
  await expect(again.page.getByTestId('notification-unread')).toHaveCount(0);

  // zurück auf Standard
  await openChats(again.page);
  await chatByTitle(again.page, 'Schwimmen Frühgruppe').click();
  await expect(again.page.getByTestId('conversation-page')).toBeVisible();
  await again.page.getByTestId('rudel-menu').click();
  await expect(again.page.getByTestId('chat-notify')).toContainText('Stumm');
  await again.page.getByTestId('chat-notify').click();
  await again.page.getByTestId('chat-level-default').click();
  await expect.poll(level, { timeout: 30_000 }).toBe(null);
  for (const s of [ole, mia, again]) await s.ctx.close();
});

test('Ruhezeit, Rudel und Termin: Einstellungen bleiben auf dem Server (F-NOT-02 AK3/AK4, F-NOT-04)', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  const quiet = () =>
    ownerSql<{ quiet_enabled: boolean; quiet_from: string; quiet_to: string }>(
      `SELECT s.quiet_enabled, s.quiet_from, s.quiet_to FROM member_setting s JOIN member m ON m.id = s.member_id WHERE m.email = $1`,
      [EMAIL.tom],
    ).then((r) => r[0] ?? null);

  // Ruhezeit (der Seed gibt Tom 21:00–06:00)
  await gotoSettings(tom.page);
  await expect(tom.page.getByTestId('quiet-start')).toHaveValue('21:00');
  await expect(tom.page.getByTestId('quiet-end')).toHaveValue('06:00');
  await tom.page.getByTestId('quiet-start').fill(''); // Uhrzeit-Auswahl geleert
  await expect(tom.page.getByTestId('quiet-error')).toBeVisible();
  await expect(tom.page.getByTestId('quiet-save')).toBeDisabled();
  await tom.page.getByTestId('quiet-start').fill('23:00');
  await tom.page.getByTestId('quiet-end').fill('05:30');
  await tom.page.getByTestId('quiet-save').click();
  await expect.poll(quiet, { timeout: 30_000 }).toMatchObject({ quiet_enabled: true, quiet_from: '23:00', quiet_to: '05:30' });
  await tom.page.getByTestId('quiet-toggle').click();
  await expect.poll(quiet, { timeout: 30_000 }).toMatchObject({ quiet_enabled: false });
  await expect(tom.page.getByTestId('quiet-start')).toHaveCount(0);
  await tom.page.getByTestId('quiet-toggle').click(); // wieder an, mit den gespeicherten Zeiten
  await tom.page.getByTestId('quiet-start').fill('21:00');
  await tom.page.getByTestId('quiet-end').fill('06:00');
  await tom.page.getByTestId('quiet-save').click();
  await expect.poll(quiet, { timeout: 30_000 }).toMatchObject({ quiet_enabled: true, quiet_from: '21:00', quiet_to: '06:00' });

  // Rudel: neue Themen abonnieren
  const subscribed = () =>
    ownerSql<{ s: boolean }>(
      `SELECT p.subscribe_new_topics AS s FROM rudel_notification_pref p JOIN rudel r ON r.id = p.rudel_id JOIN member m ON m.id = p.member_id
       WHERE m.email = $1 AND r.name = 'Schwimmen Frühgruppe'`,
      [EMAIL.tom],
    ).then((r) => r[0]?.s ?? false);
  const before = await subscribed();
  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await tom.page.getByTestId('tab-themen').click();
  // erst wenn der Sync die gespeicherte Wahl gebracht hat, sonst kippt der Knopf den lokalen Anfangswert
  await expect(tom.page.getByTestId('topics-subscribe-new')).toContainText(before ? ': an' : ': aus', { timeout: 60_000 });
  await tom.page.getByTestId('topics-subscribe-new').click();
  await expect.poll(subscribed, { timeout: 30_000 }).toBe(!before);
  await tom.page.getByTestId('topics-subscribe-new').click();
  await expect.poll(subscribed, { timeout: 30_000 }).toBe(before);

  // Termin: Serie verfolgen und Erinnerungsvorlauf (Mia)
  const title = `E2E Serie Glocke ${stamp()}`;
  await createEvent(tom.page, title, true);
  await gotoCalendar(mia.page);
  const card = mia.page.locator('[data-testid^="occ-"]', { hasText: title }).first();
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.click();
  await expect(mia.page.getByTestId('event-notify')).toBeVisible();
  const pref = () =>
    ownerSql<{ n: boolean; r: number | null }>(
      `SELECT p.notify_new_occurrences AS n, p.reminder_min AS r FROM event_notification_pref p
       JOIN event e ON e.id = p.event_id JOIN member m ON m.id = p.member_id WHERE m.email = $1 AND e.title = $2`,
      [EMAIL.mia, title],
    ).then((r) => r[0] ?? null);
  await mia.page.getByTestId('event-reminder').click();
  await mia.page.getByTestId('event-notify-new').click();
  await mia.page.getByTestId('event-reminder-30').click();
  await expect.poll(pref, { timeout: 30_000 }).toEqual({ n: true, r: 30 });
  await mia.page.getByTestId('event-reminder').click();
  await mia.page.getByTestId('event-notify-new').click();
  await mia.page.getByTestId('event-reminder-120').click(); // 2 Stunden = Standard
  await expect.poll(pref, { timeout: 30_000 }).toBe(null); // beides Standard: keine Zeile
  for (const s of [tom, mia]) await s.ctx.close();
});
