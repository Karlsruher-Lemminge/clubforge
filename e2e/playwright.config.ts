import { defineConfig } from '@playwright/test';

/** Stichprobe der Kernabläufe für weitere Bildschirmgrößen und große Schrift (NF-UX-01); die übrigen Specs nur mobil. */
const SIZES = /44-groessen\.spec\.ts/;
const phone = { browserName: 'chromium' as const, isMobile: true, hasTouch: true };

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
    { name: 'desktop', testMatch: [/desktop\.spec\.ts/, SIZES], use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', testIgnore: /desktop\.spec\.ts/, use: { ...phone, viewport: { width: 390, height: 844 } } },
    // Weitere Größen: nur die Stichprobe (44-groessen), jeweils mit Prüfung auf waagerechtes Scrollen und 44-px-Tippflächen
    { name: 'groesse-360', testMatch: SIZES, use: { ...phone, viewport: { width: 360, height: 640 } } },
    // Untergrenze: nur Darstellung; sieben Tage nebeneinander passen hier nicht in 44 px, geprüft wird WCAG 2.5.8 (24 px)
    { name: 'groesse-320', testMatch: SIZES, grep: /@darstellung/, metadata: { minTarget: 24 }, use: { ...phone, viewport: { width: 320, height: 568 } } },
    { name: 'tablet-768', testMatch: SIZES, use: { ...phone, viewport: { width: 768, height: 1024 } } },
    { name: 'tablet-1180', testMatch: SIZES, use: { ...phone, viewport: { width: 1180, height: 820 } } },
    { name: 'quer-844', testMatch: SIZES, use: { ...phone, viewport: { width: 844, height: 390 } } },
    // Schrift 200 %: Basis-Schriftgröße des Browsers 32 statt 16 px (Handy) bzw. Zoom 200 % auf 1280×800 (= 640×400 bei 2-facher Dichte)
    { name: 'schrift-200', testMatch: SIZES, metadata: { rootFontPx: 32 }, use: { ...phone, viewport: { width: 390, height: 844 } } },
    { name: 'zoom-200', testMatch: SIZES, use: { browserName: 'chromium', viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 } },
  ],
});
