import { expect, type Page, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Wochenwechsel (Entwürfe „Wochenwechsel“ und 0.8.3). Handy: Pfeile (die Wischgeste tut dasselbe), „Heute“ nur abseits der
 * laufenden Woche, ein Tipp auf einen Tag scrollt die Liste dorthin, auch wenn er leer ist; der Pfeil am Titel führt in den Monat.
 * Desktop: Pfeile, Tasten, zwei Wochen untereinander, Monatsblatt mit ganzen Wochen über den Pfeil am Titel; in der Liste springt das
 * Blatt zu einem Datum. Aus einem Termin zurück bleibt die gewählte Woche.
 */
const shown = async (page: Page) => {
  const id = await page.locator('[data-testid^="week-day-"]').first().getAttribute('data-testid');
  return id!.slice('week-day-'.length);
};
const plus = (key: string, n: number) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test('Wochenwechsel am Handy: Pfeile, Heute, Tag antippen, leerer Tag, Monat im Titel', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await expect(page.getByTestId('week-strip')).toBeVisible();
  await expect(page.getByTestId('week-today')).toHaveCount(0);
  const monday = await shown(page);

  await page.getByTestId('week-next').click();
  await expect.poll(() => shown(page)).toBe(plus(monday, 7));
  await expect(page.getByTestId('week-today')).toBeVisible();
  // Die Liste beginnt in der Woche mit dem ersten Tag, der etwas hat (am Sonntag davor nur, was über Mitternacht läuft); ein Tipp auf den Sonntag scrollt dorthin
  const sunday = plus(monday, 13);
  const firstDay = async () => ((await page.locator('[data-testid^="day-2"]').first().getAttribute('data-testid')) ?? '').slice('day-'.length);
  await expect.poll(firstDay, { timeout: 30_000 }).toMatch(/^2/);
  await expect.poll(async () => (await firstDay()) >= plus(monday, 6) && (await firstDay()) <= sunday, { timeout: 30_000 }).toBe(true);
  await page.getByTestId(`week-day-${sunday}`).click();
  await expect(page.locator('[data-testid^="week-day-"][aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByTestId(`week-day-${sunday}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`day-${sunday}`)).toBeInViewport();
  await page.locator('[data-testid^="occ-"]').first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.goBack();
  await expect.poll(() => shown(page)).toBe(plus(monday, 7));

  await page.getByTestId('week-today').click();
  await expect.poll(() => shown(page)).toBe(monday);
  await expect(page.getByTestId('week-today')).toHaveCount(0);

  // Leere Tage stehen nicht in der Liste, antworten aber auf den Tipp („Meine“: Mia hat nicht jeden Tag zugesagt)
  await page.getByTestId('filter-mine').click();
  await page.getByTestId('week-next').click();
  await expect.poll(() => shown(page)).toBe(plus(monday, 7));
  await expect(page.locator('[data-testid^="day-free-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="week-day-"][aria-label*=", "]').first()).toBeVisible();
  const empty = page.locator('[data-testid^="week-day-"]:not([aria-label*=", "])').first();
  const key = (await empty.getAttribute('data-testid'))!.slice('week-day-'.length);
  await page.getByTestId(`week-day-${key}`).click();
  await expect(page.getByTestId(`day-free-${key}`)).toBeInViewport();
  await page.getByTestId('week-next').click();
  await expect(page.locator('[data-testid^="day-free-"]')).toHaveCount(0);
  await page.getByTestId('filter-all').click();

  // Der Titel nennt den Monat der gezeigten Woche, der Pfeil daneben öffnet ihn; ein zweiter Tipp führt zurück in dieselbe Woche
  await expect(page.getByTestId('mode-month')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('calendar-title-hint')).toBeVisible();
  await page.getByTestId('mode-month').click();
  await expect(page.getByTestId('month-view')).toBeVisible();
  await expect(page.getByTestId(`month-day-${plus(monday, 14)}`)).toBeVisible();
  await page.getByTestId('mode-list').click();
  await expect.poll(() => shown(page)).toBe(plus(monday, 14));
  // Der Hinweis auf den Monat ist damit erledigt, auch nach dem Neuladen
  await expect(page.getByTestId('calendar-title-hint')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('calendar-title-hint')).toHaveCount(0);
  await ctx.close();
});

test('Liste am Desktop: das Blatt springt zu einem Datum', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 860 });
  await page.getByTestId('mode-list').click();
  await expect(page.getByTestId('week-strip')).toBeVisible();
  const monday = await shown(page);
  await page.getByTestId('week-jump').click();
  await expect(page.getByTestId('jump-sheet')).toBeVisible();
  await page.getByTestId('jump-four-weeks').click();
  await expect(page.getByTestId('jump-sheet')).toHaveCount(0);
  await expect.poll(() => shown(page)).toBe(plus(monday, 28));
  await ctx.close();
});

test('Wochenwechsel am Desktop: Pfeile, Tasten, Woche im Monatsblatt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 860 });
  await page.getByTestId('mode-week').click();
  const title = page.getByTestId('week-title');
  await expect(title).toBeVisible();
  const now = await title.textContent();
  const calendar = page.getByTestId('calendar');
  await expect(calendar.getByText(/^KW \d+, \d{4}, diese Woche$/)).toBeVisible();

  await page.getByTestId('week-next').click();
  await expect(title).not.toHaveText(now!);
  await expect(calendar.getByText(/^KW \d+, \d{4}, Nächste Woche$/)).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(title).toHaveText(now!);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(title).not.toHaveText(now!);
  await page.keyboard.press('t');
  await expect(title).toHaveText(now!);

  // Die nächste Woche steht gleich darunter
  await expect(page.locator('[data-testid^="week-col-"]')).toHaveCount(14);
  await expect(page.getByTestId('week-next-title')).toBeVisible();

  // Monatsblatt und Farben klappen aus dem Titel auf, Escape schließt und gibt den Fokus zurück
  const open = page.getByTestId('week-month');
  await expect(page.getByTestId('month-sheet')).toHaveCount(0);
  await open.click();
  await expect(open).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('week-panel').getByTestId('week-legend')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('week-panel')).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();

  // Letzte Zeile des Monatsblatts, die nicht die laufende Woche ist (in der letzten Woche eines Monats ist sie es)
  const current = (await page.locator('[data-testid^="week-col-"]').first().getAttribute('data-testid'))!.slice('week-col-'.length);
  const keys = (await page.locator('[data-testid^="mini-week-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!))).map((k) =>
    k.slice('mini-week-'.length),
  );
  const picked = keys.filter((k) => k !== current).at(-1)!;
  await page.getByTestId(`mini-week-${picked}`).click();
  await expect(page.getByTestId('week-panel')).toHaveCount(0);
  await expect(title).not.toHaveText(now!);
  await expect(page.getByTestId(`week-col-${picked}`)).toBeVisible();
  const picks = await title.textContent();
  await page.locator('[data-testid^="week-item-"]').first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.goBack();
  await expect(title).toHaveText(picks!);
  await page.getByTestId('week-today').click();
  await expect(title).toHaveText(now!);
  await ctx.close();
});
