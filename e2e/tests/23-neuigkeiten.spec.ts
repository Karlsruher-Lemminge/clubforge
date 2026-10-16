import { expect, test } from '@playwright/test';

import { openApp, ownerSql } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

test('Neuigkeiten: Tom schreibt an sein Rudel, Mia sieht sie auf der Startseite und reagiert', async ({ browser }) => {
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  const title = `E2E Neuigkeit ${Date.now()}`;

  // Tom (Rudel-Admin) schreibt von der Rudel-Seite aus; das Rudel ist vorausgewählt
  const tom = await openApp(browser, 'tom');
  await tom.page.goto(`/rudel/${schwimmen}`);
  await tom.page.getByTestId('tab-info').click();
  await tom.page.getByTestId('rudel-news-write').click();
  await expect(tom.page.getByTestId('news-form')).toBeVisible();
  await tom.page.getByTestId('news-title').fill(title);
  await tom.page.getByTestId('news-body').fill('Ab Montag **Bahn 3 und 4**.\n\n- Pünktlich sein\n- Pull-Buoys mitbringen');
  await tom.page.getByTestId('news-submit').click();
  await expect(tom.page.getByTestId('news-detail')).toBeVisible();
  await expect(tom.page.getByText(title)).toBeVisible({ timeout: 30_000 });
  await expect(tom.page.getByTestId('news-body-view')).toContainText('Pull-Buoys mitbringen');

  // Mia (Mitglied) sieht sie auf der Startseite, öffnet sie und reagiert
  const mia = await openApp(browser, 'mia');
  const card = mia.page.getByTestId('news-home').locator('[data-testid^="news-"]').filter({ hasText: title });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.click();
  await expect(mia.page.getByTestId('news-detail')).toBeVisible();
  await expect(mia.page.getByTestId('news-body-view')).toContainText('Bahn 3 und 4');
  await mia.page.getByTestId('news-react-👍').click();
  await expect(mia.page.getByTestId('news-react-👍')).toContainText('1');

  // Die Reaktion kommt über den Server bei Tom an
  await expect(tom.page.getByTestId('news-react-👍')).toContainText('1', { timeout: 60_000 });

  // Höchstens eine Reaktion pro Person: eine andere ersetzt sie sofort, dieselbe nimmt sie zurück
  await mia.page.getByTestId('news-react-🎉').click();
  await expect(mia.page.getByTestId('news-react-🎉')).toContainText('1');
  await expect(mia.page.getByTestId('news-react-👍')).toHaveText('👍');
  await expect(tom.page.getByTestId('news-react-🎉')).toContainText('1', { timeout: 60_000 });
  await expect(tom.page.getByTestId('news-react-👍')).toHaveText('👍');
  await mia.page.getByTestId('news-react-🎉').click();
  await expect(mia.page.getByTestId('news-react-🎉')).toHaveText('🎉');
  await expect(tom.page.getByTestId('news-react-🎉')).toHaveText('🎉', { timeout: 60_000 });
  for (const s of [tom, mia]) await s.ctx.close();
});
