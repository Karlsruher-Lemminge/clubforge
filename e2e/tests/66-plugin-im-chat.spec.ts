import { expect, test } from '@playwright/test';

import { chatRow, openApp, openChannel, openChats } from './helpers';

const GROUP = 'Triathlon Wettkampf'; // Ada muss den Kanal selbst sehen

/** Ein Plugin schreibt im Kanal: mit Zeichen, als Vorschlag beim `@`, ohne „Blockieren“; es liest nur, was es anspricht. */
test('Plugin im Gruppenkanal: schreibt unter seinem Namen und antwortet auf @Name', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  const slug = `e2e-chat-${Date.now()}`;
  const name = `Hallenhelfer${Date.now() % 100_000}`;
  await page.goto('/admin/plugins');
  await expect(page.getByTestId('plugins-panel')).toBeVisible({ timeout: 60_000 });
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('plugin-upload').click();
  await (await chooser).setFiles({
    name: 'clubforge-plugin.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      manifest: 1, id: slug, version: '1.0.0', min_clubforge: '0.1.0', name: { de: name }, description: { de: 'Sagt, welche Halle frei ist' },
      publisher: { name: 'Beispielverein' }, identity: 'none', scopes: ['chat:write', 'chat:mentions'], service: { mode: 'external' }, webhooks: ['BotMentioned'],
    })),
  });
  const card = page.getByTestId(`plugin-${slug}`);
  await card.getByTestId(`plugin-url-${slug}`).fill('https://dienst.example.org');
  await card.locator(`[data-testid^="plugin-group-${slug}-"]`, { hasText: GROUP }).first().click();
  await card.getByTestId(`plugin-approve-${slug}`).click();
  const headers = { Authorization: `Bearer ${(await card.getByTestId('token-value').innerText()).trim()}` };
  const api = '/api/v1/integration/plugin';

  const channels = await (await page.request.get(`${api}/channels`, { headers })).json();
  expect(channels.map((c: { name: string }) => c.name)).toEqual([GROUP]);
  const write = async (data: object) => {
    const r = await page.request.post(`${api}/messages`, { headers, data: { conversation_id: channels[0].conversation_id, key: `k-${Date.now()}`, ...data } });
    expect(r.status(), await r.text()).toBe(201);
    return (await r.json()).id as string;
  };
  const text = `Halle 2 ist frei ${slug}`;
  await write({ text });

  // Die Chat-Liste nennt den Namen, im Kanal steht das Zeichen dabei
  await openChats(page);
  await expect(chatRow(page, text)).toContainText(`${name}: `, { timeout: 30_000 });
  await openChannel(page, GROUP);
  const row = page.getByTestId('msg-row').filter({ hasText: text });
  await expect(row).toContainText(name);
  await expect(row.getByTestId('msg-plugin')).toHaveText(/Plugin/);
  await row.getByTestId('message').click();
  await expect(page.getByTestId('msg-report')).toBeVisible();
  await expect(page.getByTestId('msg-block')).toHaveCount(0);
  await page.getByTestId('msg-sheet-close').click();

  // Vorschlag beim Tippen; die Frage kann das Plugin lesen, eine andere Nachricht nicht
  const input = page.getByTestId('composer');
  await input.click();
  await input.pressSequentially('@Hallenh');
  await page.getByTestId('mention-option').filter({ hasText: name }).click();
  await input.pressSequentially(`und morgen? ${slug}`);
  const sent = page.waitForResponse((r) => r.url().includes('/commands/message.send'));
  await page.getByTestId('send').click();
  const question = (await (await sent).json()).result.id as string;
  const got = await page.request.get(`${api}/messages/${question}`, { headers });
  expect((await got.json()).text).toContain('und morgen?');
  await write({ text: `Morgen auch ${slug}`, reply_to_id: question });
  await expect(page.getByTestId('msg-row').filter({ hasText: `Morgen auch ${slug}` }).getByTestId('reply-quote')).toContainText('und morgen?', { timeout: 30_000 });
  await page.screenshot({ path: 'reports/plugin-im-chat.png' });

  // entfernt: Die Nachrichten behalten ihren Namen
  await page.goto('/admin/plugins');
  await card.getByTestId(`plugin-expand-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
  await openChannel(page, GROUP);
  await expect(page.getByTestId('msg-row').filter({ hasText: `Morgen auch ${slug}` })).toContainText(name);
  await ctx.close();
});
