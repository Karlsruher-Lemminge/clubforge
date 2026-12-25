import fs from 'node:fs';

import { expect, test } from '@playwright/test';

import { fixtureId, openApp, openOccurrence, unfold } from './helpers';

test('Teilnehmerliste exportieren: Verantwortlicher lädt die CSV, ein Mitglied sieht den Knopf nicht', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  const id = await fixtureId(tom.page, 'E2E Latenz');

  // Mia: kein Export
  await openOccurrence(mia.page, id);
  if (await mia.page.getByTestId('occ-people-toggle').count()) await unfold(mia.page, 'occ-people');
  await expect(mia.page.getByTestId('participants-export')).toHaveCount(0);

  // Tom (verantwortlich): Download als CSV für Excel
  await openOccurrence(tom.page, id);
  await unfold(tom.page, 'occ-people');
  const [download] = await Promise.all([tom.page.waitForEvent('download'), tom.page.getByTestId('participants-export').click()]);
  expect(download.suggestedFilename()).toMatch(/^teilnehmer-\d{4}-\d{2}-\d{2}-e2e-latenz.*\.csv$/);
  const raw = fs.readFileSync((await download.path())!);
  expect(raw.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  const lines = raw.toString('utf8').replace(/^﻿/, '').split('\r\n');
  expect(lines[0]).toBe('Name;Status;Warteliste-Position;Kommentar;Gesetzt von;Gäste;Mitfahrt');
  await expect(tom.page.getByTestId('participants-export-error')).toHaveCount(0);

  await tom.ctx.close();
  await mia.ctx.close();
});
