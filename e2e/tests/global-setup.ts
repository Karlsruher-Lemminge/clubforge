import { chromium } from '@playwright/test';

import { type Persona, saveSession } from './helpers';

/** Meldet alle benötigten Personen einmal an; die Tests nutzen die gespeicherten Sitzungen. */
export default async function globalSetup() {
  const browser = await chromium.launch();
  for (const p of ['mia', 'ole', 'tom', 'pia', 'ada', 'eva'] as Persona[]) await saveSession(browser, p);
  await browser.close();
}
