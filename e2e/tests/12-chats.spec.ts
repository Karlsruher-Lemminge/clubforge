import { expect, type Page, test } from '@playwright/test';

import { chatByTitle, chatRow, fixtureId, fromHeader, openApp, openChannel, openChat, openChats, openOccurrence, ownerSql, PERSONAS, say } from './helpers';
import { expectNotInBell } from './notify-helpers';

const stamp = () => String(Date.now());
const toast = (page: Page, text: string | RegExp) => page.getByTestId('toast').filter({ hasText: text });
const bubble = (page: Page, text: string) => page.getByTestId('message').filter({ hasText: text });
/** Die Nachricht selbst, nicht Antworten, die sie zitieren. */
const original = (page: Page, text: string) => bubble(page, text).filter({ hasNot: page.getByTestId('reply-quote') });

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

/** Karte einer Person in Auswahllisten: der Name steht allein im Text (Treffer wie „Nicole“ zählen nicht). */
const person = (page: Page, testIdPrefix: string, name: string) =>
  page.locator(`[data-testid^="${testIdPrefix}"]`).filter({ has: page.getByText(name, { exact: true }) });

test('Thema: Tom legt an, Mia sieht Zähler und „Neu“, nach dem Lesen ist er weg, Tom sperrt', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  const subject = `E2E Thema ${stamp()}`;
  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await tom.page.getByTestId('tab-themen').click();
  await tom.page.getByTestId('topic-new').click();
  await tom.page.getByTestId('topic-subject').fill(subject);
  await tom.page.getByTestId('topic-create').click();
  await expect(tom.page.getByTestId('conversation-page')).toBeVisible({ timeout: 30_000 });
  await say(tom.page, 'Hallo Thema');

  await openChats(mia.page);
  const row = chatRow(mia.page, subject);
  await expect(row.getByTestId('chat-unread')).toHaveText('1', { timeout: 60_000 });
  await expect(mia.page.getByTestId('chats-badge')).toBeVisible();
  await row.click();
  await expect(bubble(mia.page, 'Hallo Thema')).toBeVisible();
  await expect(mia.page.getByTestId('new-divider')).toBeVisible();
  await openChats(mia.page);
  await expect(chatRow(mia.page, subject).getByTestId('chat-unread')).toHaveCount(0, { timeout: 30_000 });
  await expect(chatRow(mia.page, subject).getByTestId('chat-preview')).toContainText('Tom: Hallo Thema');

  // Sperren (F-CHAT-07 AK2): Mia darf nicht mehr schreiben, Tom auch nicht
  await tom.page.getByTestId('chat-menu').click(); // Weitere Aktionen bleiben offen
  await tom.page.getByTestId('topic-lock').click();
  await openChat(mia.page, subject);
  await expect(mia.page.getByTestId('post-note')).toContainText('gesperrt', { timeout: 60_000 });
  await expect(mia.page.getByTestId('composer')).toHaveCount(0);
  await tom.page.getByTestId('topic-lock').click(); // wieder entsperren: Wiederholbarkeit und Rückweg
  await expect(mia.page.getByTestId('composer')).toBeVisible({ timeout: 60_000 });
  for (const s of [tom, mia]) await s.ctx.close();
});

test('Direktnachricht: Mia schreibt Pia, Pia sieht Zähler und Glocke; Eva wird von Ole blockiert', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const pia = await openApp(browser, 'pia');
  await openChats(mia.page);
  await mia.page.getByTestId('chat-new').click();
  await mia.page.getByTestId('dm-search').fill('Pia');
  await person(mia.page, 'dm-person-', 'Pia').click();
  await mia.page.getByTestId('dm-start').click();
  await expect(mia.page.getByTestId('conversation-page')).toBeVisible();
  const text = `Hallo Pia ${stamp()}`;
  await say(mia.page, text);

  await openChats(pia.page);
  const row = chatRow(pia.page, text);
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row.getByTestId('chat-title')).toHaveText('Mia');
  await expect(row.getByTestId('chat-unread')).toBeVisible();
  await row.click();
  await expect(bubble(pia.page, text)).toBeVisible();
  // Direktnachrichten sind in der Matrix „nur Push“ (SPEC.md § 5): ein Zustellauftrag, kein Eintrag in der Glocke
  await expect
    .poll(
      async () =>
        (
          await ownerSql(
            `SELECT 1 FROM notification_delivery d JOIN member m ON m.id = d.member_id
             WHERE m.email = 'pia.privat@example.org' AND d.rule_key = 'direct_message' AND d.channel = 'push' AND d.body = $1`,
            [text],
          )
        ).length,
      { timeout: 30_000 },
    )
    .toBe(1);
  await fromHeader(pia.page, 'nav-glocke');
  await expect(pia.page.getByTestId('bell')).toBeVisible();
  await expectNotInBell(pia.page, text);
  await openChats(pia.page);
  await expect(chatRow(pia.page, text).getByTestId('chat-unread')).toHaveCount(0, { timeout: 30_000 });

  // Blockade (Seed: Ole blockiert Eva): der Server lehnt die Unterhaltung ab, die App nimmt sie zurück
  const eva = await openApp(browser, 'eva');
  await openChats(eva.page);
  await eva.page.getByTestId('chat-new').click();
  await eva.page.getByTestId('dm-search').fill('Ole');
  await person(eva.page, 'dm-person-', 'Ole').click();
  await eva.page.getByTestId('dm-start').click();
  // Nicht `say`: Der Server lehnt so schnell ab, dass die Nachricht schon zurückgenommen sein kann
  const refused = `Hallo Ole ${stamp()}`;
  await eva.page.getByTestId('composer').fill(refused);
  await eva.page.getByTestId('send').click();
  await expect(toast(eva.page, 'Diese Person kannst du nicht anschreiben.').first()).toBeVisible({ timeout: 30_000 });
  await expect(bubble(eva.page, refused)).toHaveCount(0);
  for (const s of [mia, pia, eva]) await s.ctx.close();
});

test('Gruppen-DM: Titel, Beteiligte sehen sie, Verlassen entfernt sie vom Gerät', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const ole = await openApp(browser, 'ole');
  const title = `E2E Gruppe ${stamp()}`;
  await openChats(mia.page);
  await mia.page.getByTestId('chat-new').click();
  for (const name of ['Ole', 'Pia']) {
    await mia.page.getByTestId('dm-search').fill(name);
    await person(mia.page, 'dm-person-', name).click();
  }
  await mia.page.getByTestId('dm-title').fill(title);
  await mia.page.getByTestId('dm-start').click();
  await say(mia.page, 'Willkommen in der Gruppe');

  await openChats(ole.page);
  await expect(chatRow(ole.page, title)).toBeVisible({ timeout: 60_000 });
  await chatRow(ole.page, title).click();
  await expect(bubble(ole.page, 'Willkommen in der Gruppe')).toBeVisible();
  await ole.page.getByTestId('chat-menu').click();
  await ole.page.getByTestId('chat-people').click();
  await expect(ole.page.getByTestId('chat-people-panel')).toContainText('Pia');
  await ole.page.getByTestId('chat-details-back').click();
  await ole.page.getByTestId('chat-leave').click();
  await ole.page.getByTestId('chat-leave').click(); // zweite Bestätigung
  await expect(ole.page.getByTestId('chats')).toBeVisible();
  await expect(chatRow(ole.page, title)).toHaveCount(0, { timeout: 60_000 });
  for (const s of [mia, ole]) await s.ctx.close();
});

test('Event-Chat: entsteht mit der ersten Nachricht, Vorschau am Termin, Filter „Termine“', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const ole = await openApp(browser, 'ole');
  const id = await fixtureId(mia.page, 'E2E Latenz');
  await openOccurrence(mia.page, id);
  await mia.page.getByTestId('event-chat').click();
  await expect(mia.page.getByTestId('conversation-page')).toBeVisible();
  const text = `Wer fährt mit? ${stamp()}`;
  await say(mia.page, text);

  await openChats(ole.page);
  await ole.page.getByTestId('chip-event').click();
  const row = chatRow(ole.page, text);
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row.getByTestId('chat-title')).toContainText('E2E Latenz');
  await expect(row.getByTestId('chat-unread')).toBeVisible();
  // Ungelesenes steht im eigenen Abschnitt oben
  await expect(ole.page.getByTestId('chats-unread').locator('[data-testid^="chat-"]').filter({ has: ole.page.getByTestId('chat-title') }).filter({ hasText: text })).toHaveCount(1);
  await ole.page.getByTestId('chip-dm').click();
  await expect(row).toHaveCount(0);

  await ole.page.getByTestId('nav-kalender').click();
  await openOccurrence(ole.page, await fixtureId(ole.page, 'E2E Latenz'));
  await expect(ole.page.getByTestId('event-chat')).toContainText(text);
  await ole.page.getByTestId('event-chat').click();
  // Der Event-Chat des Fixture-Termins bleibt über Läufe bestehen: Text pro Lauf eindeutig
  const reply = `Ich nehme zwei mit ${stamp()}`;
  await say(ole.page, reply);
  await expect(bubble(mia.page, reply)).toBeVisible({ timeout: 30_000 });
  for (const s of [mia, ole]) await s.ctx.close();
});

test('Desktop: Chats öffnen markiert nichts als gelesen, die Liste springt nicht', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const first = await openApp(browser, 'mia');
  const group = 'Schwimmen Frühgruppe';
  // Mia liest den Kanal zuletzt, danach schreibt Tom noch einmal hinein
  await openChannel(tom.page, group);
  const seen = `Gelesen ${stamp()}`;
  await say(tom.page, seen);
  await openChats(first.page);
  await chatRow(first.page, seen).click();
  await expect(bubble(first.page, seen)).toBeVisible();
  const lastRead = async () =>
    (
      await ownerSql<{ at: Date | null }>(
        `SELECT p.last_read_at AS at FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id
         JOIN rudel r ON r.id = c.rudel_id JOIN member m ON m.id = p.member_id
         WHERE c.kind = 'channel' AND r.name = $1 AND m.email = $2`,
        [group, PERSONAS.mia],
      )
    )[0]?.at?.toISOString();
  const [{ at }] = await ownerSql<{ at: Date }>('SELECT created_at AS at FROM message WHERE body = $1', [seen]);
  await expect.poll(async () => ((await lastRead()) ?? '') >= at.toISOString(), { timeout: 30_000 }).toBe(true);
  await first.ctx.close();
  const news = `Neu ${stamp()}`;
  await say(tom.page, news);

  const mia = await openApp(browser, 'mia', { width: 1280, height: 800 });
  const before = await lastRead();
  await openChats(mia.page);
  const rest = mia.page.getByTestId('chat-resting');
  await expect(bubble(rest as unknown as Page, news)).toBeVisible({ timeout: 60_000 });
  const row = mia.page.getByTestId('chats-unread').locator('[data-testid^="chat-"]').filter({ has: mia.page.getByTestId('chat-title') }).filter({ hasText: news });
  await expect(row.getByTestId('chat-unread')).toBeVisible();
  await mia.page.waitForTimeout(4000);
  await expect(row.getByTestId('chat-unread')).toBeVisible();
  expect(await lastRead()).toBe(before);

  // Erst wer die Unterhaltung anfasst, liest sie; ihre Zeile bleibt dabei an ihrem Platz
  const order = () => mia.page.getByTestId('chats').getByTestId('chat-title').allInnerTexts();
  const rows = await order();
  await rest.getByTestId('composer').click();
  await expect(row.getByTestId('chat-unread')).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(lastRead, { timeout: 30_000 }).not.toBe(before);
  expect(await order()).toEqual(rows);
  for (const s of [tom, mia]) await s.ctx.close();
});

test('Chat-Liste: nach Name oder letzter Nachricht sortieren, die Wahl bleibt nach dem Neuladen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  try {
    await page.goto('/chats');
    await page.getByTestId('chip-rudel').click();
    const titles = () => page.getByTestId('chats-read').getByTestId('chat-title').allTextContents();
    const sorted = (list: string[]) => [...list].sort((a, b) => a.localeCompare(b, 'de', { sensitivity: 'base', numeric: true }));
    await expect.poll(async () => (await titles()).length, { timeout: 60_000 }).toBeGreaterThan(3);
    await page.getByTestId('chat-sort').click();
    await page.getByTestId('chat-sort-name').click();
    await expect(page.getByTestId('chat-sort-sheet')).toHaveCount(0);
    await expect.poll(async () => { const l = await titles(); return l.length > 3 && l.join('|') === sorted(l).join('|'); }).toBe(true);
    await page.reload();
    await expect(page.getByTestId('chats-read')).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => { const l = await titles(); return l.length > 3 && l.join('|') === sorted(l).join('|'); }, { timeout: 30_000 }).toBe(true);
  } finally {
    await ctx.close();
  }
});

test('Nachrichten: Erwähnung, Antwort, Bearbeiten, Löschen', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const ole = await openApp(browser, 'ole');
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  await openChats(ole.page); // Ole hat den Kanal nicht offen: sonst gilt die Nachricht sofort als gelesen
  const n = stamp();

  // Erwähnung mit Autovervollständigung (F-CHAT-03 AK4)
  await mia.page.getByTestId('composer').fill('Hallo @Ole');
  await mia.page.getByTestId('mention-option').filter({ has: mia.page.getByText('Ole', { exact: true }) }).click();
  await expect(mia.page.getByTestId('composer')).toHaveValue('Hallo @Ole ');
  const body = `Hallo @Ole bitte melden ${n}`;
  await mia.page.getByTestId('composer').fill(body);
  await mia.page.getByTestId('send').click();
  await expect(chatRow(ole.page, 'Schwimmen Frühgruppe').getByTestId('chat-mention')).toBeVisible({ timeout: 30_000 });
  await fromHeader(ole.page, 'nav-glocke');
  await expect(ole.page.getByText('Mia hat dich erwähnt').first()).toBeVisible({ timeout: 30_000 });

  // Antwort mit Zitat
  await openChannel(ole.page, 'Schwimmen Frühgruppe');
  await original(ole.page, n).click();
  await ole.page.getByTestId('msg-reply').click();
  await expect(ole.page.getByTestId('reply-bar')).toContainText(n);
  await ole.page.getByTestId('composer').fill(`Antwort ${n}`);
  await ole.page.getByTestId('send').click();
  await expect(bubble(mia.page, `Antwort ${n}`).getByTestId('reply-quote')).toContainText(n, { timeout: 30_000 });

  // Bearbeiten (F-CHAT-03 AK5)
  await original(mia.page, body).click();
  await mia.page.getByTestId('msg-edit').click();
  await expect(mia.page.getByTestId('composer')).toHaveValue(body);
  await mia.page.getByTestId('composer').fill(`Korrigiert ${n}`);
  await mia.page.getByTestId('send').click();
  await expect(original(ole.page, `Korrigiert ${n}`)).toContainText('bearbeitet', { timeout: 30_000 });

  // Löschen (F-CHAT-03 AK6): weich, bei allen steht „Nachricht gelöscht“
  await original(mia.page, `Korrigiert ${n}`).click();
  await mia.page.getByTestId('msg-delete').click();
  await mia.page.getByTestId('msg-delete').click();
  await expect(bubble(mia.page, 'Nachricht gelöscht').first()).toBeVisible({ timeout: 30_000 });
  await expect(bubble(ole.page, `Korrigiert ${n}`)).toHaveCount(0, { timeout: 30_000 });
  for (const s of [mia, ole]) await s.ctx.close();
});

test('Zeilenumbrüche: Einfügen und Enter am Handy behalten sie, das Feld wächst mit', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', undefined, false, { isMobile: true, hasTouch: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChannel(page, 'Schwimmen Frühgruppe');
  const composer = page.getByTestId('composer');
  const n = stamp();
  const text = `Protokoll ${n}:\n\nErster Punkt\nZweiter Punkt`;
  const low = (await composer.boundingBox())!.height;
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(composer).toHaveValue(text);
  expect((await composer.boundingBox())!.height).toBeGreaterThan(low + 40);

  await composer.press('Enter');
  await composer.pressSequentially('Dritter Punkt');
  await expect(composer).toHaveValue(`${text}\nDritter Punkt`);
  await page.getByTestId('send').click();
  await expect.poll(() => original(page, n).innerText()).toContain(`${text}\nDritter Punkt`);
  await expect(composer).toHaveValue('');
  expect((await composer.boundingBox())!.height).toBe(low);

  // Viel Text: das Feld bleibt begrenzt und scrollt
  await composer.fill('Zeile\n'.repeat(30));
  expect((await composer.boundingBox())!.height).toBeLessThan(170);
  await composer.fill('');
  await ctx.close();
});

test('Längengrenze: Hinweis erst kurz davor, zu langer Text bleibt stehen und lässt sich erst gekürzt senden', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 }, false, { isMobile: false, hasTouch: false });
  await openChannel(page, 'Schwimmen Frühgruppe');
  const composer = page.getByTestId('composer');
  const limit = page.getByTestId('composer-limit');
  const start = `Lang ${stamp()} `;
  const text = (n: number) => start + 'x'.repeat(n - start.length);

  await composer.fill(text(3599));
  await expect(limit).toHaveCount(0);
  await composer.fill(text(3600));
  await expect(limit).toHaveText('Noch 400 Zeichen');
  await expect(page.getByTestId('send')).toBeEnabled();

  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((t) => navigator.clipboard.writeText(t), text(4618));
  await composer.fill('');
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(limit).toHaveText('618 Zeichen zu lang (höchstens 4.000)');
  await expect(page.getByTestId('composer-limit-status')).toContainText('zu lang');
  await expect(page.getByTestId('send')).toBeDisabled();
  await composer.press('Enter');
  await expect(composer).toHaveValue(text(4618));

  // Genau an der Grenze, mit Emoji (zählt wie auf dem Server einfach): der Server nimmt sie an
  await composer.fill(`${text(3999)}👍`);
  await expect(limit).toHaveText('Noch 0 Zeichen');
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(limit).toHaveCount(0);
  const sent = original(page, start.trim());
  await expect(sent).toBeVisible();
  await expect(sent).not.toContainText('wird gesendet', { timeout: 30_000 });
  // Ein Wort ohne Umbruchstelle (wie ein langer Link) bleibt in der Liste, statt sie zu verbreitern
  const box = (await sent.boundingBox())!;
  expect(box.width).toBeLessThan(1280 * 0.8);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  const id = start.trim();
  await expect.poll(async () => (await ownerSql('SELECT length(body) AS n FROM message WHERE body LIKE $1', [`${id}%`]))[0]?.n, { timeout: 30_000 }).toBe(4000);
  await ctx.close();
});

test('Sehr viel Text: das Feld nimmt ihn nicht an und bleibt, wie es war', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 }, false, { isMobile: false, hasTouch: false });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChannel(page, 'Schwimmen Frühgruppe');
  const composer = page.getByTestId('composer');
  const refused = page.getByTestId('composer-refused');
  const paste = async (n: number) => {
    await page.evaluate((k) => navigator.clipboard.writeText('x'.repeat(k)), n);
    await composer.focus();
    await page.keyboard.press('ControlOrMeta+v');
  };
  await composer.fill('Vorher');
  await paste(1_000_000);
  await expect(refused).toContainText('1.000.000 Zeichen');
  await expect(composer).toHaveValue('Vorher');
  await expect(page.getByTestId('send')).toBeEnabled();
  await composer.press('End');
  await composer.pressSequentially('!');
  await expect(refused).toHaveCount(0);
  await expect(composer).toHaveValue('Vorher!');

  // Ohne Einfüge-Ereignis (z. B. Hineinziehen) greift dieselbe Grenze danach
  await composer.fill('y'.repeat(20_001));
  await expect(refused).toBeVisible();
  await expect(composer).toHaveValue('Vorher!');

  // Genau 20.000 gehen noch und lassen sich kürzen
  await composer.fill('');
  await paste(20_000);
  await expect(composer).toHaveValue('x'.repeat(20_000));
  await expect(page.getByTestId('composer-limit')).toContainText('16.000 Zeichen zu lang');
  await composer.fill('');
  await page.waitForTimeout(1200); // leeren Entwurf speichern lassen
  await ctx.close();
});

test('Formatierung: Zeichen wie in WhatsApp, Vorschauen ohne Zeichen, Genderstern und Nummern bleiben', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const { page } = tom;
  await openChannel(page, 'Schwimmen Frühgruppe');
  const n = stamp();
  const composer = page.getByTestId('composer');
  await composer.fill(
    `*Wichtig ${n}:* Läufer*innen und Trainer*innen, ~5 km, _*heute*_ ~morgen~ \`*roh*\`\n\n- *Helm*\n- Licht\n\n3. Januar: Start\n> bis *dann*\n*https://example.org/a_b_c*`,
  );
  await page.getByTestId('send').click();
  const msg = original(page, n);
  await expect(msg).toContainText('Läufer*innen und Trainer*innen, ~5 km, heute morgen *roh*');
  await expect(msg.getByText(`Wichtig ${n}:`, { exact: true })).toHaveCSS('font-family', /Bold/);
  await expect(msg.getByText('heute', { exact: true })).toHaveCSS('font-family', /Bold/);
  await expect(msg.getByText('heute', { exact: true })).toHaveCSS('font-style', 'italic');
  await expect(msg.getByText('morgen', { exact: true })).toHaveCSS('text-decoration-line', 'line-through');
  await expect(msg.getByText('*roh*', { exact: true })).toHaveCSS('font-family', /monospace/);
  await expect(msg.getByText('•', { exact: true })).toHaveCount(2);
  await expect(msg.getByText('3.', { exact: true })).toBeVisible();
  await expect(msg.getByTestId('msg-quote')).toHaveText('bis dann');
  await expect(msg.getByTestId('msg-link')).toHaveAttribute('href', 'https://example.org/a_b_c');

  // Antwort-Leiste, Zitat in der Antwort und Chat-Liste zeigen Klartext
  await msg.click();
  await page.getByTestId('msg-reply').click();
  await expect(page.getByTestId('reply-bar')).toContainText(`Wichtig ${n}: Läufer*innen`);
  await composer.fill(`_Gelesen_ ${n}`);
  await page.getByTestId('send').click();
  const reply = page.getByTestId('message').filter({ has: page.getByTestId('reply-quote') }).filter({ hasText: `Gelesen ${n}` });
  await expect(reply.getByTestId('reply-quote')).toContainText(`Wichtig ${n}: Läufer*innen`);
  await openChats(page);
  await expect(chatByTitle(page, 'Schwimmen Frühgruppe').getByTestId('chat-preview')).toContainText(`Gelesen ${n}`);
  await expect(chatByTitle(page, 'Schwimmen Frühgruppe').getByTestId('chat-preview')).not.toContainText('_');
  await tom.ctx.close();
});

test('Formatieren beim Schreiben: Tastenkürzel und Leiste, Strg+Z nimmt es zurück, am Handy teilen sich Umfrage und „Aa“ den Platz', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  await openChannel(page, 'Schwimmen Frühgruppe');
  const composer = page.getByTestId('composer');
  // Handy: gleich viele Knöpfe wie bisher, sonst bliebe kaum Platz zum Schreiben
  await expect(page.getByTestId('poll-new-btn')).toBeVisible();
  await expect(page.getByTestId('format-toggle')).toHaveCount(0);
  await composer.fill('Treff');
  await expect(page.getByTestId('format-toggle')).toBeVisible();
  await expect(page.getByTestId('poll-new-btn')).toHaveCount(0);
  await page.getByTestId('format-toggle').click();
  await page.getByTestId('format-quote').click();
  await expect(composer).toHaveValue('> Treff');
  await expect(composer).toBeFocused(); // die Tastatur bleibt offen
  await page.getByTestId('format-toggle').click();

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId('poll-new-btn')).toBeVisible();
  const selected = () => composer.evaluate((el) => (el as HTMLTextAreaElement).value.slice((el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd));
  await composer.fill('Treff 18 Uhr');
  await composer.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(6, 12));
  await composer.press('Control+b');
  await expect(composer).toHaveValue('Treff *18 Uhr*');
  expect(await selected()).toBe('18 Uhr');
  await composer.press('Control+i');
  await expect(composer).toHaveValue('Treff *_18 Uhr_*');
  await composer.press('Control+b');
  await expect(composer).toHaveValue('Treff _18 Uhr_');
  await composer.press('Control+z');
  await expect(composer).toHaveValue('Treff *_18 Uhr_*');
  await composer.press('Control+z');
  await composer.press('Control+z');
  await expect(composer).toHaveValue('Treff 18 Uhr');

  await expect(page.getByTestId('format-bar')).toHaveCount(0);
  await page.getByTestId('format-toggle').click();
  await composer.fill('Helm\nLicht');
  await composer.press('Control+a');
  await page.getByTestId('format-list').click();
  await expect(composer).toHaveValue('- Helm\n- Licht');
  await expect(composer).toBeFocused();
  await page.getByTestId('format-bold').click();
  await expect(composer).toHaveValue('- *Helm*\n- *Licht*');
  await page.getByTestId('format-bold').click();
  await page.getByTestId('format-list').click();
  await expect(composer).toHaveValue('Helm\nLicht');
  await page.getByTestId('format-toggle').click();
  await expect(page.getByTestId('format-bar')).toHaveCount(0);
  await composer.fill('');
  await page.waitForTimeout(1200); // leeren Entwurf speichern lassen
  await ctx.close();
});

test('Links: anklickbar in neuem Tab, ein Tipp daneben öffnet die Aktionen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  // Die Zielseite kommt aus dem Test, nicht aus dem Internet
  await ctx.route('https://docs.example.org/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Ziel</title>' }));
  await openChannel(page, 'Schwimmen Frühgruppe');
  const n = stamp();
  const doc = `https://docs.example.org/document/d/1aB_c-D${n}/edit?tab=t.0`;
  await say(page, `Schöner formatiert hier: ${doc} (und https://example.org/wiki/Lauf_(Sport)). 2*3*4`);
  const msg = original(page, n);
  const links = msg.getByTestId('msg-link');
  await expect(links).toHaveText([doc, 'https://example.org/wiki/Lauf_(Sport)']);
  await expect(links.first()).toHaveAttribute('href', doc);
  await expect(links.first()).toHaveAttribute('rel', /noopener/);
  await expect(msg).toContainText('2*3*4');

  const [tab] = await Promise.all([ctx.waitForEvent('page'), links.first().click()]);
  await expect(tab).toHaveURL(doc);
  await tab.close();
  await expect(page.getByTestId('msg-reply')).toHaveCount(0); // der Link öffnet das Menü nicht
  await links.first().focus();
  const [byKey] = await Promise.all([ctx.waitForEvent('page'), page.keyboard.press('Enter')]);
  await byKey.close();
  await expect(page.getByTestId('msg-reply')).toHaveCount(0);
  await msg.click({ position: { x: 14, y: 14 } }); // „Schöner …“ in der ersten Zeile
  await expect(page.getByTestId('msg-reply')).toBeVisible();
  await ctx.close();
});

test('Linkvorschau: Karte erscheint bei allen, folgt dem Bearbeiten und lässt sich entfernen', async ({ browser }) => {
  const mia = await openApp(browser, 'mia', { width: 320, height: 640 });
  const ole = await openApp(browser, 'ole');
  for (const s of [mia, ole]) await openChannel(s.page, 'Schwimmen Frühgruppe');
  const n = stamp();
  // Testseite ist die Datenschutzseite der API (CF_LINK_PREVIEW_EXTRA_HOSTS am Worker, .github/ci/compose.ci.yaml)
  const url = `http://api:8000/datenschutz?n=${n}`;
  await say(mia.page, `Lest das: ${url}`);
  const mine = original(mia.page, n);
  const theirs = original(ole.page, n);
  for (const m of [mine, theirs]) {
    await expect(m.getByTestId('link-card')).toContainText('Datenschutz', { timeout: 30_000 });
    await expect(m.getByTestId('link-card-domain')).toHaveText('api');
    await expect(m.getByTestId('link-card')).toHaveAttribute('href', url);
  }
  const box = (await mine.getByTestId('link-card').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);

  // Entfernen darf nur, wer geschrieben hat
  await theirs.click({ position: { x: 14, y: 14 } });
  await expect(ole.page.getByTestId('msg-reply')).toBeVisible();
  await expect(ole.page.getByTestId('msg-remove-preview')).toHaveCount(0);
  await ole.page.getByTestId('msg-sheet-close').click();

  // Anderer Link: neue Karte
  const edit = async (text: string) => {
    await mine.click({ position: { x: 14, y: 14 } });
    await mia.page.getByTestId('msg-edit').click();
    await mia.page.getByTestId('composer').fill(text);
    await mia.page.getByTestId('send').click();
    await expect(mine).toContainText(text);
    await expect(mine).not.toContainText('wird gesendet', { timeout: 30_000 });
  };
  const second = `http://api:8000/konto-loeschen?n=${n}`;
  await edit(`Besser das: ${second}`);
  await expect(mine.getByTestId('link-card')).toHaveAttribute('href', second, { timeout: 30_000 });
  await expect(theirs.getByTestId('link-card')).toHaveAttribute('href', second, { timeout: 30_000 });

  await mine.click({ position: { x: 14, y: 14 } });
  await mia.page.getByTestId('msg-remove-preview').click();
  await expect(mine.getByTestId('link-card')).toHaveCount(0);
  await expect(theirs.getByTestId('link-card')).toHaveCount(0, { timeout: 30_000 });
  await expect(theirs).toContainText(second); // der Link selbst bleibt
  await edit(`Tippfehler behoben: ${second}`);
  await mia.page.waitForTimeout(4000); // so lange braucht der Worker sonst höchstens
  await expect(mine.getByTestId('link-card')).toHaveCount(0);
  expect((await ownerSql('SELECT link_preview FROM message WHERE body LIKE $1', [`Tippfehler%${n}`]))[0].link_preview).toEqual({ url: second, off: true });
  for (const s of [mia, ole]) await s.ctx.close();
});

test('Linkvorschau mit Bild: kommt vom Vereinsserver, nie von der fremden Seite', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const foreign: string[] = [];
  // Fremd ist jeder andere Rechner als der Vereinsserver (der Teststack liegt selbst unter example.org)
  const own = new URL(process.env.CF_BASE_URL!).hostname;
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && u.hostname !== own) foreign.push(r.url());
  });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.route('**/api/v1/messages/*/link-preview/url', (r) =>
    r.fulfill({ json: { url: `${process.env.CF_BASE_URL}/testbild.png`, expires_at: new Date(Date.now() + 300_000).toISOString() } }),
  );
  await page.route('**/testbild.png', (r) => r.fulfill({ contentType: 'image/png', body: png }));
  await openChannel(page, 'Schwimmen Frühgruppe');
  const n = stamp();
  const url = `https://lauf.example.org/${n}`;
  await say(page, url);
  const msg = original(page, n);
  await expect(msg).not.toContainText('wird gesendet', { timeout: 30_000 });
  const card = { url, title: 'Herbstlauf 2026', description: 'Am Sonntag um 9 Uhr. '.repeat(10), domain: 'lauf.example.org', site: 'Laufseite', image: '00000000-0000-4000-8000-000000000001', w: 512, h: 269 };
  // Die Seite gibt es nicht: Ein Abruf des Workers endet ohne Karte und überschreibt diese nicht
  await expect.poll(async () => (await ownerSql('UPDATE message SET link_preview = $1, updated_at = now() WHERE body = $2 AND NOT EXISTS (SELECT 1 FROM link_preview_job j WHERE j.message_id = message.id) RETURNING id', [JSON.stringify(card), url])).length, { timeout: 30_000 }).toBe(1);
  await expect(msg.getByTestId('link-card-image')).toBeVisible({ timeout: 30_000 });
  await expect(msg.getByTestId('link-card-domain')).toHaveText('lauf.example.org · Laufseite');
  const img = (await msg.getByTestId('link-card-image').boundingBox())!;
  expect(img.width / img.height).toBeCloseTo(512 / 269, 1);
  expect(foreign).toEqual([]);
  await page.screenshot({ path: 'reports/linkvorschau.png' });
  await ctx.close();
});

test('Reaktionen: höchstens eine pro Person, eine andere ersetzt sie, dieselbe nimmt sie zurück', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const ole = await openApp(browser, 'ole');
  const text = `Reaktion bitte ${stamp()}`;
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  await say(mia.page, text);
  await openChannel(ole.page, 'Schwimmen Frühgruppe');
  const row = (page: Page) => page.getByTestId('msg-row').filter({ has: original(page, text) });

  await original(ole.page, text).click();
  await ole.page.getByTestId('react-👍').click();
  await expect(row(ole.page).getByTestId('reaction-👍')).toHaveText('👍 1');
  await expect(row(mia.page).getByTestId('reaction-👍')).toHaveText('👍 1', { timeout: 30_000 });

  // Eine andere ersetzt die bisherige, auch lokal sofort (nie kurz zwei)
  await original(ole.page, text).click();
  await ole.page.getByTestId('react-❤️').click();
  await expect(row(ole.page).getByTestId('reaction-❤️')).toHaveText('❤️ 1');
  await expect(row(ole.page).getByTestId('reaction-👍')).toHaveCount(0);
  await expect(row(mia.page).getByTestId('reaction-❤️')).toHaveText('❤️ 1', { timeout: 30_000 });
  await expect(row(mia.page).getByTestId('reaction-👍')).toHaveCount(0);

  // Dieselbe noch einmal nimmt sie zurück
  await row(ole.page).getByTestId('reaction-❤️').click();
  await expect(row(ole.page).getByTestId('reaction-❤️')).toHaveCount(0);
  await expect(row(mia.page).getByTestId('reaction-❤️')).toHaveCount(0, { timeout: 30_000 });
  for (const s of [mia, ole]) await s.ctx.close();
});

test('Kanal-Schreibrecht: „Alle Mitglieder“ schreibt nur der Vorstand', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const ada = await openApp(browser, 'ada');
  await openChannel(mia.page, 'Alle Mitglieder');
  await expect(mia.page.getByTestId('post-note')).toContainText('nur bestimmte Personen', { timeout: 30_000 });
  await expect(mia.page.getByTestId('composer')).toHaveCount(0);
  await openChannel(ada.page, 'Alle Mitglieder');
  await expect(ada.page.getByTestId('composer')).toBeVisible({ timeout: 30_000 });
  for (const s of [mia, ada]) await s.ctx.close();
});

test('Entwurf bleibt je Unterhaltung erhalten; Verlauf außerhalb des Fensters wird nachgeladen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const draft = `Entwurf ${stamp()}`;
  await openChat(page, 'Radausfahrt Sonntag');
  await page.getByTestId('composer').fill(draft);
  await page.waitForTimeout(1200); // der Entwurf wird mit kurzer Verzögerung gespeichert
  await openChat(page, 'Chronik der Saison');
  await expect(page.getByTestId('composer')).toHaveValue('');
  await openChat(page, 'Radausfahrt Sonntag');
  await expect(page.getByTestId('composer')).toHaveValue(draft);
  await page.getByTestId('composer').fill('');
  await page.waitForTimeout(1200);

  // Chronik: nur der aktuelle Beitrag ist lokal, ältere kommen über REST (Cursor)
  await openChat(page, 'Chronik der Saison');
  await expect(bubble(page, 'Aktueller Beitrag')).toBeVisible();
  await expect(bubble(page, 'Alter Beitrag')).toHaveCount(0);
  await page.getByTestId('load-older').click();
  await expect(bubble(page, 'Alter Beitrag 1')).toBeVisible({ timeout: 30_000 });
  await expect(bubble(page, 'Alter Beitrag 6')).toBeVisible();
  await ctx.close();
});

test('Blockieren: Nachrichten werden zugeklappt, der Server lehnt Direktnachrichten ab', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const ole = await openApp(browser, 'ole');
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  await openChannel(ole.page, 'Schwimmen Frühgruppe');
  const text = `Block-Test ${stamp()}`;
  await say(ole.page, text);
  await expect(bubble(mia.page, text)).toBeVisible({ timeout: 30_000 });
  try {
    await bubble(mia.page, text).click();
    await mia.page.getByTestId('msg-block').click();
    await mia.page.getByTestId('block-submit').click();
    await expect(mia.page.getByTestId('blocked-message').first()).toBeVisible({ timeout: 15_000 });
    await expect(bubble(mia.page, text)).toHaveCount(0);
    await mia.page.getByTestId('blocked-message').first().click();
    await expect(bubble(mia.page, text)).toBeVisible();

    // Ole kann Mia jetzt keine Direktnachricht mehr schicken
    await expect(mia.page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 30_000 });
    await openChats(ole.page);
    await chatByTitle(ole.page, 'Mia').click();
    await expect(ole.page.getByTestId('conversation-page')).toBeVisible();
    await ole.page.getByTestId('composer').fill(`Hallo Mia ${stamp()}`);
    await ole.page.getByTestId('send').click();
    await expect(toast(ole.page, 'Diese Person kannst du nicht anschreiben.').first()).toBeVisible({ timeout: 30_000 });
  } finally {
    await bubble(mia.page, text).click().catch(() => undefined);
    const unblock = mia.page.getByTestId('msg-block').filter({ hasText: 'Blockade aufheben' });
    if (await unblock.isVisible().catch(() => false)) await unblock.click().catch(() => undefined);
    // Auch wenn der Test oder das Aufheben in der App scheitert: keine Blockade Mia → Ole zurücklassen, sonst scheitern
    // spätere Läufe (z. B. Mitfahren in test_rides)
    await ownerSql(
      `DELETE FROM member_block WHERE member_id = (SELECT id FROM member WHERE email = $1)
         AND blocked_member_id = (SELECT id FROM member WHERE email = $2)`,
      [PERSONAS.mia, PERSONAS.ole],
    );
    for (const s of [mia, ole]) await s.ctx.close();
  }
});

test('Seite nach der Antwort, aber vor dem Abhaken neu geladen: Die Warteschlange bleibt nicht hängen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  try {
    type Db = { execute(q: string, p?: unknown[]): Promise<unknown>; getAll(q: string): Promise<{ n: number }[]> };
    await page.addInitScript(() => ((window as unknown as { __CF_DEBUG?: boolean }).__CF_DEBUG = true));
    await page.reload();
    await openChannel(page, 'Schwimmen Frühgruppe');
    const sent: string[] = [];
    // Wie nach dem Neuladen: Das Ergebnis steht schon in der Datenbank, der Command noch in der Warteschlange
    await page.route('**/api/v1/commands/message.send', async (route) => {
      const key = route.request().headers()['idempotency-key'];
      if (!sent.includes(key))
        await page.evaluate(
          (id) =>
            (window as unknown as { __cfdb: Db }).__cfdb.execute(
              "INSERT INTO command_result (id, name, ok, created_at, seen) VALUES (?, 'message.send', 1, ?, 0)",
              [id, new Date().toISOString()],
            ),
          key,
        );
      sent.push(key);
      await route.continue();
    });
    await say(page, `Neu geladen ${stamp()}`);
    await expect.poll(() => sent.length, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect
      .poll(() => page.evaluate(async () => (await (window as unknown as { __cfdb: Db }).__cfdb.getAll('SELECT count(*) AS n FROM ps_crud'))[0].n), { timeout: 30_000 })
      .toBe(0);
    expect(sent).toHaveLength(1);
  } finally {
    await ctx.close();
  }
});
