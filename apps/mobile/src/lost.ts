/**
 * Hat der Server die Sitzung beendet, während noch Ungesendetes auf dem Gerät lag, ist es mit den lokalen Daten gelöscht.
 * Die Rückfrage „Konto wiederherstellen?“ sagt das; dazwischen liegt eine Anmeldung, im Web mit Neuladen.
 */
const KEY = 'cf-unsent-lost';
let lostBy: string | null = null;
const storage = (): Storage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null; // Speicher gesperrt
  }
};

export function noteLost(member: string | null): void {
  lostBy = member;
  try {
    if (member) storage()?.setItem(KEY, member);
    else storage()?.removeItem(KEY);
  } catch {
    // gilt dann nur, bis die Seite neu lädt
  }
}

export const wasLost = (member: string): boolean => (lostBy ?? storage()?.getItem(KEY)) === member;
