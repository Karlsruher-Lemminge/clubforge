/** „Später“ beim zweiten Schritt: bis morgen Ruhe, je Person. Ohne Speicher (App) gilt es, bis sie neu startet. */
const KEY = 'cf-second-step-later';
const memory = new Map<string, string>();
const today = () => new Date().toDateString();

export function postponeSecondStep(member: string): void {
  memory.set(member, today());
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, `${member} ${today()}`);
  } catch {
    // Speicher gesperrt
  }
}

export function secondStepPostponed(member: string): boolean {
  if (memory.get(member) === today()) return true;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === `${member} ${today()}`;
  } catch {
    return false;
  }
}
