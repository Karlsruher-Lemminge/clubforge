import { defineConfig } from '@playwright/test';

/** Bilder für Webseite und README, aufgerufen von scripts/site-bilder.sh (nicht Teil der Suite). */
export default defineConfig({
  testDir: '.',
  timeout: 900_000,
  expect: { timeout: 30_000 },
  workers: 1,
  globalSetup: '../tests/global-setup.ts',
  reporter: [['line']],
  outputDir: '/tmp/bilder',
  use: {
    baseURL: process.env.CF_BASE_URL,
    ignoreHTTPSErrors: true,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    browserName: 'chromium',
    actionTimeout: 15_000,
    // Der SharedWorker von PowerSync beachtet ignoreHTTPSErrors nicht (wie playwright.config.ts)
    launchOptions: { args: ['--ignore-certificate-errors'] },
  },
});
