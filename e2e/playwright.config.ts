import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  globalSetup: './tests/global-setup.ts',
  reporter: [['list'], ['json', { outputFile: 'reports/results.json' }]],
  outputDir: 'reports/artifacts',
  use: {
    baseURL: process.env.CF_BASE_URL,
    ignoreHTTPSErrors: true, // Testzertifikat des Hosts
    // Der Sync läuft im SharedWorker von PowerSync; für dessen Fetches gilt ignoreHTTPSErrors nicht
    launchOptions: { args: ['--ignore-certificate-errors'] },
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', testMatch: /desktop\.spec\.ts/, use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', testIgnore: /desktop\.spec\.ts/, use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
});
