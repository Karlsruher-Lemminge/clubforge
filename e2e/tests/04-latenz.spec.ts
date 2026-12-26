import { expect, test } from '@playwright/test';

import { answer, armClick, clickTime, fixtureId, openApp, openChannel, openOccurrence, stats, watchChange, watchText, writeMeasurement } from './helpers';

const RSVP_RUNS = 20;
const CHAT_RUNS = 10;
const within = <T>(p: Promise<T>, ms = 20_000) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Keine Aktualisierung in 20 s')), ms))]);

test.describe.configure({ timeout: 300_000 });

test('Latenz Zusage: Gerät A bis Anzeige auf Gerät B', async ({ browser }) => {
  const a = await openApp(browser, 'mia');
  const b = await openApp(browser, 'ole');
  const id = await fixtureId(a.page, 'E2E Latenz');
  for (const s of [a, b]) await openOccurrence(s.page, id);
  await answer(a.page, 'declined');
  await expect(b.page.getByTestId('capacity')).toContainText('Noch keine Zusagen');

  const ms: number[] = [];
  for (let i = 0; i < RSVP_RUNS; i++) {
    const status = i % 2 === 0 ? 'going' : 'declined';
    const before = (await b.page.getByTestId('capacity').textContent()) ?? '';
    const seen = within(watchChange(b.page, 'capacity', before));
    const btn = a.page.getByTestId(`rsvp-${status}`);
    await armClick(btn);
    await btn.click();
    const t1 = await seen;
    ms.push(t1 - (await clickTime(a.page)));
    await expect(a.page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
  }
  writeMeasurement('latenz_zusage_ms', stats(ms));
  console.log('Latenz Zusage ms', JSON.stringify(stats(ms)));
  await a.ctx.close();
  await b.ctx.close();
});

test('Latenz Chat: Nachricht von A erscheint bei B', async ({ browser }) => {
  const a = await openApp(browser, 'mia');
  const b = await openApp(browser, 'ole');
  for (const s of [a, b]) await openChannel(s.page, 'Schwimmen Frühgruppe');
  const ms: number[] = [];
  for (let i = 0; i < CHAT_RUNS; i++) {
    const text = `E2E-Latenz ${Date.now()}-${i}`;
    await a.page.getByTestId('composer').fill(text);
    const seen = within(watchText(b.page, text));
    const btn = a.page.getByTestId('send');
    await armClick(btn);
    await btn.click();
    const t1 = await seen;
    ms.push(t1 - (await clickTime(a.page)));
  }
  writeMeasurement('latenz_chat_ms', stats(ms));
  console.log('Latenz Chat ms', JSON.stringify(stats(ms)));
  await a.ctx.close();
  await b.ctx.close();
});
