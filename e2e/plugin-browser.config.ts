import { defineConfig } from '@playwright/test';

import base from './playwright.config';

/**
 * Plugin-Seite in Firefox und WebKit gegen den laufenden Stack. Nicht in der Suite: Nur dort teilt sich der Rahmen den
 * Thread mit der App. Aufruf: `docker compose -f deploy/compose.yaml --profile tools run --rm e2e npx playwright test -c plugin-browser.config.ts`
 */
export default defineConfig({
  ...base,
  testMatch: /52-plugin-seite\.spec\.ts/,
  use: { ...base.use, launchOptions: {} },
  projects: (['firefox', 'webkit'] as const).map((browserName) => ({ name: browserName, use: { browserName } })),
});
