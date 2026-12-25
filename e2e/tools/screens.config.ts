import { defineConfig } from '@playwright/test';

/** Eigene Konfiguration für die Bildschirmfotos: `npx playwright test -c tools/screens.config.ts` (nicht Teil der Suite). */
export default defineConfig({
  testDir: '.',
  testMatch: /screens\.spec\.ts/,
  timeout: 600_000,
  expect: { timeout: 30_000 },
  workers: 1,
  globalSetup: '../tests/global-setup.ts',
  reporter: [['list']],
  outputDir: '../reports/artifacts-screens',
  use: { baseURL: process.env.CF_BASE_URL, ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', browserName: 'chromium',
    // Der SharedWorker von PowerSync beachtet ignoreHTTPSErrors nicht (wie playwright.config.ts)
    launchOptions: { args: ['--ignore-certificate-errors'] } },
});
