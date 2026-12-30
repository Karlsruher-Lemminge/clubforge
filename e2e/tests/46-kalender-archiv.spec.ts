import { expect, test } from '@playwright/test';

import { ownerSql, openApp, PERSONAS } from './helpers';

/**
 * Ältere Termine online (archive.ts): Vor dem Sync-Fenster (−30 Tage) holt der Kalender die Termine vom Server und hält
 * sie nur im Speicher. Ohne Verbindung sagt ein älterer Monat, dass es die Termine nur online gibt; mit Verbindung
 * erscheint ein Vereinstermin von vor 100 Tagen in der Monatsansicht und öffnet sich zum Nachlesen, mit Jahr und den
 * Teilnehmenden. Zurück steht wieder derselbe Monat da, und ein inzwischen nachgetragener Termin erscheint nach einer
 * Pause im Hintergrund ohne Neustart. „Meine“ zeigt dort auch Termine, für die Mia verantwortlich ist.
 */
const berlin = (d: Date) => d.toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' });
const monthIndex = (key: string) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7));

test('Kalender: ältere Termine kommen online, zum Nachlesen, offline mit Hinweis', async ({ browser }) => {
  const stamp = String(Date.now());
  const [{ id: ada, name: adaName }] = await ownerSql<{ id: string; name: string }>('SELECT id, display_name AS name FROM member WHERE email = $1', [PERSONAS.ada]);
  // nicht Mia selbst: eine eigene Zusage holt den Termin aufs Gerät (Stream der Zusagen), dann wäre er nicht im Archiv
  const [{ id: tom }] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.tom]);
  const start = new Date(Date.now() - 100 * 86_400_000);
  start.setUTCHours(16, 0, 0, 0);
  const local = berlin(start);
  const title = `E2E Archivtermin ${stamp}`;
  const add = async (name: string) => {
    const [{ id: event }] = await ownerSql<{ id: string }>(
      `INSERT INTO event (id, title, description, local_start, duration_min, visibility, created_by)
       VALUES (gen_random_uuid(), $1, 'Fiktiver Rückblick für den E2E-Test', $2, 90, 'club', $3) RETURNING id`,
      [name, local, ada],
    );
    const [{ id: occ }] = await ownerSql<{ id: string }>(
      `INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, false) RETURNING id`,
      [event, local.slice(0, 10), start.toISOString(), new Date(start.getTime() + 90 * 60_000).toISOString()],
    );
    return { event, occ };
  };
  const { event, occ } = await add(title);
  const own = await add(`E2E Archiv verantwortlich ${stamp}`);
  await ownerSql('INSERT INTO event_responsible (id, event_id, member_id) SELECT gen_random_uuid(), $1, id FROM member WHERE email = $2', [own.event, PERSONAS.mia]);
  for (const m of [ada, tom])
    await ownerSql(`INSERT INTO commitment (id, occurrence_id, member_id, status, set_by) VALUES (gen_random_uuid(), $1, $2, 'going', $2)`, [occ, m]);
  const made = [event, own.event];
  try {
    const { ctx, page } = await openApp(browser, 'mia');
    await page.getByTestId('mode-month').click();
    await expect(page.getByTestId('month-view')).toBeVisible();
    const back = monthIndex(berlin(new Date())) - monthIndex(local);
    expect(back).toBeGreaterThanOrEqual(3);

    // ein Monat zurück liegt noch im Fenster; weiter geht es erst, wenn der Server den frühesten Termin genannt hat
    await page.getByTestId('month-prev').click();
    await expect(page.getByTestId('month-prev')).toBeEnabled({ timeout: 30_000 });
    await ctx.setOffline(true);
    await page.getByTestId('month-prev').click();
    await expect(page.getByTestId('archive-offline')).toBeVisible({ timeout: 15_000 });
    await ctx.setOffline(false);
    await expect(page.getByTestId('archive-offline')).toHaveCount(0, { timeout: 30_000 });

    for (let i = 2; i < back; i++) await page.getByTestId('month-prev').click();
    await page.getByTestId(`month-day-${local.slice(0, 10)}`).click();
    const row = page.getByTestId('month-day-list').getByTestId(`occ-${occ}`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText(title);
    await row.click();
    const detail = page.getByTestId('archived-occurrence');
    await expect(detail).toBeVisible({ timeout: 30_000 });
    await expect(detail).toContainText(title);
    await expect(detail).toContainText('Fiktiver Rückblick');
    await expect(page.getByTestId('archived-note')).toBeVisible();
    // das Datum trägt das Jahr, die Liste nennt, wer dabei war (auch vor dem Sync-Fenster)
    await expect(detail).toContainText(local.slice(0, 4));
    const people = page.getByTestId('archived-participants');
    await expect(people.getByText(adaName, { exact: true })).toBeVisible();
    // zurück: derselbe ältere Monat, nicht der laufende
    await page.goBack();
    await expect(page.getByTestId('month-day-list').getByTestId(`occ-${occ}`)).toBeVisible({ timeout: 30_000 });
    // nachgetragen, während die App offen ist: nach einer Pause (> 5 min, hier per Uhr) lädt der Kalender neu
    const late = await add(`E2E Archiv nachgetragen ${stamp}`);
    made.push(late.event);
    await page.evaluate(() => {
      const real = Date.now;
      Date.now = () => real() + 6 * 60_000;
      document.dispatchEvent(new Event('visibilitychange'));
      Date.now = real;
    });
    await expect(page.getByTestId('month-day-list').getByTestId(`occ-${late.occ}`)).toBeVisible({ timeout: 30_000 });
    // der Monat ist auf die Woche des Termins zugeklappt; „Heute“ führt in die laufende Woche
    await expect(page.getByTestId('month-week-today')).toBeEnabled();
    // „Meine“: Mia hat hier nichts zugesagt, für den zweiten Termin ist sie aber verantwortlich
    await page.getByTestId('filter-mine').click();
    await expect(page.getByTestId('month-day-list').getByTestId(`occ-${occ}`)).toHaveCount(0); // zuerst: dann greift der Filter
    await expect(page.getByTestId('month-day-list').getByTestId(`occ-${own.occ}`)).toBeVisible();
    await ctx.close();
  } finally {
    await ownerSql('DELETE FROM commitment WHERE occurrence_id = $1', [occ]);
    for (const e of made) {
      await ownerSql('DELETE FROM event_responsible WHERE event_id = $1', [e]);
      await ownerSql('DELETE FROM occurrence WHERE event_id = $1', [e]);
      await ownerSql('DELETE FROM event WHERE id = $1', [e]);
    }
  }
});
