import { expect, test } from '@playwright/test';

import { gotoHome, openApp, ownerSql } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

test('Neuigkeiten: Tom schreibt an sein Rudel, Mia sieht sie auf der Startseite und reagiert', async ({ browser }) => {
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  const title = `E2E Neuigkeit ${Date.now()}`;

  // Tom (Rudel-Admin) schreibt von der Rudel-Seite aus; das Rudel ist vorausgewählt
  const tom = await openApp(browser, 'tom');
  await tom.page.goto(`/groups/${schwimmen}`);
  await tom.page.getByTestId('tab-info').click();
  await tom.page.getByTestId('rudel-news-write').click();
  await expect(tom.page.getByTestId('news-form')).toBeVisible();
  await tom.page.getByTestId('news-title').fill(title);
  await expect(tom.page.getByTestId('news-reach')).toContainText(/Geht an \d+ Person/);
  // Formatleiste: Auswahl fett setzen
  await tom.page.getByTestId('news-body').fill('Probe');
  await tom.page.getByTestId('news-body').press('ControlOrMeta+a');
  await tom.page.getByTestId('format-bold').click();
  await expect(tom.page.getByTestId('news-body')).toHaveValue('*Probe*');
  await tom.page.getByTestId('news-body').fill('Ab Montag *Bahn 3 und 4* für Läufer*innen und Trainer*innen.\n\n- Pünktlich sein\n- Pull-Buoys mitbringen');
  await tom.page.getByTestId('news-submit').click();
  await expect(tom.page.getByTestId('news-detail')).toBeVisible();
  await expect(tom.page.getByText(title)).toBeVisible({ timeout: 30_000 });
  await expect(tom.page.getByTestId('news-body-view')).toContainText('Pull-Buoys mitbringen');
  // *Text* ist fett wie im Chat, der Genderstern bleibt stehen
  await expect(tom.page.getByTestId('news-body-view')).toContainText('Ab Montag Bahn 3 und 4 für Läufer*innen und Trainer*innen.');
  await expect(tom.page.getByTestId('news-body-view').getByText('Bahn 3 und 4', { exact: true })).toHaveCSS('font-family', /Bold/);

  // Mia (Mitglied) sieht sie auf der Startseite, öffnet sie und reagiert
  const mia = await openApp(browser, 'mia');
  await gotoHome(mia.page);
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

  // Im Kanal der Gruppe steht sie als Karte über dem Chat (F-RUD-02 AK3); Angeheftete gehen vor, darum erst wegklicken
  const newsId = new URL(mia.page.url()).pathname.split('/').pop()!;
  await mia.page.goto(`/groups/${schwimmen}`);
  await expect(mia.page.getByTestId('composer')).toBeVisible({ timeout: 30_000 });
  const ours = mia.page.getByTestId(`channel-news-${newsId}`);
  for (let i = 0; i < 5; i++) {
    await expect(mia.page.getByTestId('channel-news')).toBeVisible();
    if (await ours.isVisible()) break;
    await mia.page.getByTestId('channel-news-hide').click();
  }
  await expect(ours).toContainText(title);
  await mia.page.getByTestId('channel-news-hide').click();
  await expect(ours).toHaveCount(0);
  await mia.page.reload();
  await expect(mia.page.getByTestId('composer')).toBeVisible({ timeout: 30_000 });
  await expect(ours).toHaveCount(0);
  for (const s of [tom, mia]) await s.ctx.close();
});
