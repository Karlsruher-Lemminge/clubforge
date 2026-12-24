import { expect, test } from '@playwright/test';

import { gotoCalendar, openApp } from './helpers';

/** Wie fmtDateValue in packages/core (Mittag UTC, damit der Tag nicht wandert). */
const weekdayLabel = (ymd: string) =>
  new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`));

test('Datum und Uhrzeit: Auswahl statt Textfeld, mit Wochentag, Ende nach dem Beginn', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const t = tom.page;
  await gotoCalendar(t);
  await t.getByTestId('event-new-btn').click();
  await expect(t.getByTestId('event-form')).toBeVisible();

  // Schnellwahl zuerst; die Felder des Systems stehen hinter „Andere Zeit“, „Anlegen“ steht ohne Scrollen im festen Fuß
  // (SPEC-darstellung § 1.3), das Optionale als zugeklappte Zeilen
  // Zwischen 22 und 23 Uhr endet die Vorgabe (nächste volle Stunde, 90 Minuten) erst am nächsten Tag: dann stehen sie gleich da
  const hour = Number(new Intl.DateTimeFormat('de-DE', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Berlin' }).formatToParts(new Date()).find((x) => x.type === 'hour')!.value);
  await expect(t.getByTestId('ev-date')).toHaveCount(hour === 22 ? 1 : 0);
  await expect(t.getByTestId('ev-submit')).toBeInViewport();
  await expect(t.getByTestId('ev-row-rsvp-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(t.getByTestId('ev-capacity-none')).toHaveCount(0);
  await t.getByTestId('ev-timechip-other').click();
  // Vorgabe: heute zur nächsten vollen Stunde, 90 Minuten; angezeigt mit Wochentag und „Uhr“
  const date = t.getByTestId('ev-date');
  await expect(date).toHaveAttribute('type', 'date');
  await expect(t.getByTestId('ev-time')).toHaveValue(/^\d{2}:00$/);
  await expect(t.getByTestId('ev-date-label')).toHaveText(weekdayLabel(await date.inputValue()));
  await expect(t.getByTestId('ev-time-label')).toHaveText(/^\d{2}:00 Uhr$/);
  await expect(t.getByTestId('event-form')).toContainText('Dauer 1 Std. 30 Min.');

  await t.getByTestId('ev-time').fill('10:00'); // spätabends reichte die Vorgabe über Mitternacht
  // Die Auswahl des Browsers bedienen (Tastatur im Datumsfeld), nicht nur den Wert setzen
  await date.fill('2026-10-17');
  await expect(t.getByTestId('ev-date-label')).toHaveText('Sa., 17. Okt. 2026');
  await date.focus();
  await t.keyboard.press('ArrowUp');
  const picked = await date.inputValue();
  expect(picked).not.toBe('2026-10-17');
  await expect(t.getByTestId('ev-date-label')).toHaveText(weekdayLabel(picked));
  // das Ende wandert mit dem Beginn
  await expect(t.getByTestId('ev-end-date')).toHaveValue(picked);

  // Ende per Auswahl eine Stunde später: die Dauer folgt
  await t.getByTestId('ev-time').fill('18:00');
  await expect(t.getByTestId('ev-end-time')).toHaveValue('19:30');
  const end = t.getByTestId('ev-end-time');
  await end.focus();
  await t.keyboard.press('ArrowUp');
  await expect(end).toHaveValue('20:30');
  await expect(t.getByTestId('event-form')).toContainText('Dauer 2 Std. 30 Min.');

  // Ende vor dem Beginn: Hinweis, Speichern gesperrt
  await t.getByTestId('ev-title').fill('E2E Datumsauswahl');
  await end.fill('17:00');
  await expect(t.getByTestId('ev-end-time-error')).toHaveText('Das Ende muss nach dem Beginn liegen.');
  await expect(t.getByTestId('ev-submit')).toBeDisabled();
});
