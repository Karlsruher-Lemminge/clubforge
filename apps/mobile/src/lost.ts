/**
 * Merker über das Neuladen im Web hinweg, nur für diesen Tab und ohne Inhalte.
 *
 * Verloren: Hat der Server die Sitzung beendet, während noch Ungesendetes auf dem Gerät lag, ist es mit den lokalen Daten
 * gelöscht. Der Merker nennt nur die Kennung der Person und gilt, bis sie es selbst gesehen hat oder die App wieder öffnet.
 * Verworfen: Ein angefangener Fehlerbericht ist beim Personenwechsel weggefallen. Genannt ist, wer danach angemeldet war:
 * Auf der Fehlerseite gibt es das Formular nach dem Neuladen nicht mehr, der Merker bleibt dann liegen.
 */
const LOST = 'cf-unsent-lost';
const DROPPED = 'cf-report-dropped';
/** Ersatz ohne `sessionStorage` (App) und bei gesperrtem Speicher; gilt dann nur, bis die Seite neu lädt */
const memory = new Map<string, string>();

function read(key: string): string {
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage.getItem(key) ?? memory.get(key) ?? '';
  } catch {
    // Speicher gesperrt
  }
  return memory.get(key) ?? '';
}
function write(key: string, value: string): void {
  if (value) memory.set(key, value);
  else memory.delete(key);
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // Speicher gesperrt
  }
}

const losers = () => read(LOST).split(' ').filter(Boolean);
export const wasLost = (member: string): boolean => losers().includes(member);
export const forgetLost = (member: string): void => write(LOST, losers().filter((m) => m !== member).join(' '));
export const noteLost = (member: string): void => write(LOST, [...losers().filter((m) => m !== member), member].join(' '));

let drafting = false;
/** Steht gerade ein angefangener Fehlerbericht im Formular? */
export const setReportDraft = (on: boolean): void => void (drafting = on);
/** Vor dem Wechsel zu `member`, gleich welcher Aufruf ihn bemerkt hat. */
export const noteReportDropped = (member: string): void => {
  if (drafting) write(DROPPED, member);
};
export const reportDropped = (member: string): boolean => read(DROPPED) === member;
export const forgetReportDropped = (member: string): void => {
  if (reportDropped(member)) write(DROPPED, '');
};
