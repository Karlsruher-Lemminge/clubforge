import { defineConfig } from '@playwright/test';

/** Eigene Konfiguration: kein Stack, kein globalSetup, dafür alle drei Browser (../playwright.config.ts braucht beides). */
export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  outputDir: '/tmp/plugin-sandbox',
  projects: (['chromium', 'firefox', 'webkit'] as const).map((browserName) => ({ name: browserName, use: { browserName } })),
});
