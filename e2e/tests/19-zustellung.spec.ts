/**
 * Zustellung (P7 Teil B): Geräteverwaltung und der Mail-Weg über Mailpit. Das Abonnieren von Web Push selbst prüfen die
 * Server-Tests (Entschlüsselung, Bündelung, Wiederholung): Ein Push-Abo im Headless-Chromium ist unzuverlässig, weil es
 * den Push-Dienst von Google erreichen müsste.
 */
import { expect, request, test } from '@playwright/test';

import { openApp, ownerSql } from './helpers';
import { count, createEvent, EMAIL, gotoSettings, openSingle, stamp } from './notify-helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

const MAILPIT = process.env.CF_MAILPIT_URL ?? '';

interface MailSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

async function findMail(subject: string, to: string, timeout = 60_000): Promise<MailSummary> {
  expect(MAILPIT, 'CF_MAILPIT_URL fehlt (Mailpit gehört zum Testsystem, deploy/compose.yaml)').not.toBe('');
  const query = encodeURIComponent(`subject:"${subject}" to:${to}`);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${query}`);
    const { messages } = (await res.json()) as { messages: MailSummary[] };
    if (messages.length) return messages[0];
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Keine Mail mit „${subject}“ an ${to} in Mailpit`);
}

test('Geräte: Push-Geräte erscheinen in Profil › Geräte und lassen sich entfernen (F-NOT-01)', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const id = crypto.randomUUID();
  // Ein Gerät, wie der Browser es anmeldet (Schlüssel ohne Funktion; nach dem Test weg)
  await ownerSql(
    `INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth, device_name)
     SELECT $1, m.id, $2, repeat('B', 87), repeat('a', 22), 'Test-Handy' FROM member m WHERE m.email = $3`,
    [id, `https://fcm.googleapis.com/fcm/send/e2e-${id}`, EMAIL.mia],
  );
  try {
    await mia.page.getByTestId('nav-profil').click();
    await mia.page.getByTestId('profile-devices-open').click();
    await expect(mia.page.getByTestId('devices-page')).toBeVisible();
    const row = mia.page.getByTestId(`push-device-${id}`);
    await expect(row).toBeVisible();
    await expect(row).toContainText('Test-Handy');
    // Playwright startet ohne Erlaubnis für Benachrichtigungen: der Hinweis erklärt, wie man sie freigibt
    await expect(mia.page.getByTestId('push-status')).toContainText('blockiert');
    // Das Testgerät gehört nicht zu diesem Browser
    await expect(mia.page.getByTestId('push-enable')).toBeVisible();
    await expect(mia.page.getByTestId('push-device-this')).toHaveCount(0);

    // Scheitert eine Aktion, bleibt die Meldung stehen: Das Neuladen der Liste danach räumt sie nicht weg
    const one = `**/api/v1/me/push-subscriptions/${id}`;
    await mia.page.route(one, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    const reloaded = mia.page.waitForResponse((r) => r.url().endsWith('/api/v1/me/push-subscriptions') && r.request().method() === 'GET');
    await mia.page.getByTestId(`push-device-remove-${id}`).click();
    await (await reloaded).finished();
    await mia.page.waitForTimeout(500);
    await expect(mia.page.getByTestId('push-error')).toBeVisible();
    await expect(row).toBeVisible();
    await mia.page.unroute(one);

    await mia.page.getByTestId(`push-device-remove-${id}`).click();
    await expect(row).toHaveCount(0);
    await expect(mia.page.getByTestId('push-error')).toHaveCount(0);
    await expect(mia.page.getByTestId('push-devices-empty')).toBeVisible();
    expect(await ownerSql(`SELECT 1 FROM push_subscription WHERE id = $1`, [id])).toHaveLength(0);
  } finally {
    await ownerSql(`DELETE FROM push_subscription WHERE id = $1`, [id]);
    await mia.ctx.close();
  }
});

test('Mail: Ole schaltet Mail für „Neuer Termin“ ein, die Mail kommt, „abbestellen“ schaltet sie wieder aus (F-NOT-01, F-NOT-03)', async ({ browser }) => {
  const ole = await openApp(browser, 'ole');
  const tom = await openApp(browser, 'tom');
  try {
    await gotoSettings(ole.page);
    await openSingle(ole.page);
    await expect(ole.page.getByTestId('pref-event_created-mail')).toBeVisible();
    await ole.page.getByTestId('pref-event_created-mail').click();
    const chip = ole.page.getByTestId('pref-event_created-mail');
    await expect(chip.locator('svg')).toHaveCount(1); // gewählt = Haken
    await expect
      .poll(() => count(`SELECT 1 FROM notification_pref p JOIN member m ON m.id = p.member_id
                         WHERE m.email = $1 AND p.event_type = 'event_created' AND p.mail = true`, 'ole'), { timeout: 30_000 })
      .toBe(1);

    const title = `E2E Mail ${stamp()}`;
    await createEvent(tom.page, title);

    // Der Worker legt den Auftrag an und versendet ihn; Mailpit fängt die Mail ab (nie ein echter Relay)
    const mail = await findMail(title, EMAIL.ole);
    expect(mail.To.map((t) => t.Address)).toEqual([EMAIL.ole]);
    const headers = (await (await fetch(`${MAILPIT}/api/v1/message/${mail.ID}/headers`)).json()) as Record<string, string[]>;
    expect(headers['From'][0]).toContain('noreply@');
    expect(headers['Reply-To']).toBeUndefined();
    expect(headers['List-Unsubscribe-Post']).toEqual(['List-Unsubscribe=One-Click']);
    const link = headers['List-Unsubscribe'][0].replace(/^<|>$/g, '');
    const body = (await (await fetch(`${MAILPIT}/api/v1/message/${mail.ID}`)).json()) as { HTML: string };
    expect(body.HTML).toContain('Einstellungen ändern');
    expect(body.HTML).toContain('/profil/benachrichtigungen');

    // Ein-Klick-Abmeldung ohne Anmeldung, wie ein Mailprogramm sie schickt
    const anon = await request.newContext({ ignoreHTTPSErrors: true });
    const res = await anon.post(link, { form: { 'List-Unsubscribe': 'One-Click' } });
    expect(res.status()).toBe(200);
    await anon.dispose();
    expect(await count(`SELECT 1 FROM notification_pref p JOIN member m ON m.id = p.member_id
                        WHERE m.email = $1 AND p.event_type = 'event_created' AND p.mail = false`, 'ole')).toBe(1);

    // … und die Einstellung kommt auf das Gerät: Mail ist dort wieder aus (kein Haken mehr)
    await expect(chip.locator('svg')).toHaveCount(0, { timeout: 60_000 });
  } finally {
    // Testmüll: Termin weg (ein späteres Abspielen der Outbox soll nichts neu anlegen), Einstellung auf Standard
    await ownerSql(`UPDATE event SET deleted_at = now() WHERE title LIKE 'E2E Mail %'`);
    await ownerSql(`DELETE FROM notification_pref WHERE event_type = 'event_created'
                    AND member_id = (SELECT id FROM member WHERE email = $1)`, [EMAIL.ole]);
    await ole.ctx.close();
    await tom.ctx.close();
  }
});
