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

  // Tagesleiste zuerst, das Feld des Systems steht hinter „Anderer Tag“; Beginn und Ende stehen gleich da, „Anlegen“ ohne
  // Scrollen im festen Fuß, das Optionale hinter „Mehr“
  await expect(t.getByTestId('ev-date')).toHaveCount(0);
  await expect(t.getByTestId('ev-submit')).toBeInViewport();
  await expect(t.getByTestId('ev-row-extras-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(t.getByTestId('ev-row-rsvp-toggle')).toHaveCount(0);
  const usual = t.locator('[data-testid^="ev-timechip-"]');
  await expect(usual).toHaveCount(3);
  await t.getByTestId('ev-daychip-other').click();
  // Vorgabe: nächste volle Stunde, spätabends der nächste Abend um 18 Uhr (`suggestedStart`), 90 Minuten; der Tag angezeigt mit Wochentag
  const date = t.getByTestId('ev-date');
  await expect(date).toHaveAttribute('type', 'date');
  await expect(t.getByTestId('ev-time')).toHaveValue(/^\d{2}:00$/);
  await expect(t.getByTestId('ev-date-label')).toHaveText(weekdayLabel(await date.inputValue()));
  await expect(t.getByTestId('event-form')).toContainText('Dauer 1 Std. 30 Min.');

  // Übliche Zeiten zeigen die Zeitspanne, ein Tipp setzt genau diese in Beginn und Ende
  await expect(t.getByTestId('event-form')).toContainText('Übliche Zeiten');
  const span = /(\d{2}:\d{2})–(\d{2}:\d{2})/.exec(await usual.first().innerText());
  await usual.first().click();
  await expect(t.getByTestId('ev-time')).toHaveValue(span?.[1] ?? 'keine Zeitspanne');
  await expect(t.getByTestId('ev-end-time')).toHaveValue(span?.[2] ?? 'keine Zeitspanne');

  await t.getByTestId('ev-time').fill('10:00');
  await t.getByTestId('ev-end-time').fill('11:30');
  // Die Auswahl des Browsers bedienen (Tastatur im Datumsfeld), nicht nur den Wert setzen
  await date.fill('2026-10-17');
  await expect(t.getByTestId('ev-date-label')).toHaveText('Sa., 17. Okt. 2026');
  await date.focus();
  await t.keyboard.press('ArrowUp');
  const picked = await date.inputValue();
  expect(picked).not.toBe('2026-10-17');
  await expect(t.getByTestId('ev-date-label')).toHaveText(weekdayLabel(picked));
  // das Ende wandert mit dem Beginn, sein Tag steht hinter „Anderer Endtag“
  await t.getByTestId('ev-end-day').click();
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
