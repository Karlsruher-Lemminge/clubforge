/** Darstellung dieses Geräts (Farbschema, „Gut lesbar“) im Browser, Geschwister von `cf-locale`. */
const KEY = 'cf-display';

export async function loadDisplay(): Promise<string | null> {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export async function saveDisplay(raw: string): Promise<void> {
  try {
    window.localStorage.setItem(KEY, raw);
  } catch {
    // privater Modus: die Wahl gilt bis zum Neuladen
  }
}
