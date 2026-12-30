/** Merker zum Hinweis „Neue Version“ je Gerät: bis wann „Später“ gilt und welche Fassung zuletzt lief. */
export type UpdateNote = 'later' | 'seen';

export async function loadNote(k: UpdateNote): Promise<string | null> {
  try {
    return window.localStorage.getItem(`cf-update-${k}`);
  } catch {
    return null;
  }
}

export async function saveNote(k: UpdateNote, value: string): Promise<void> {
  try {
    window.localStorage.setItem(`cf-update-${k}`, value);
  } catch {
    // privater Modus: gilt bis zum Neuladen
  }
}
