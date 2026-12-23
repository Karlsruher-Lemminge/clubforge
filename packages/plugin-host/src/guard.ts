/**
 * Schutz eines Dialogs, den ein Plugin auslöst, vor versehentlichem und erschlichenem Ja (ADR 0004), ohne React.
 *
 * - Zustimmen geht erst nach `READY_MS` Ruhe. Jeder Druck auf Taste (außer Tab) oder Maus beginnt sie neu, eine
 *   gehaltene Maustaste hält sie an.
 * - Gezählt wird in kleinen Schritten: In Firefox und WebKit rechnet der Rahmen im selben Thread wie die App. Blockiert
 *   er ihn, warten auch die Klicks, und ein einzelner Zeitgeber würde fällig, bevor sie ankommen. Ein verspäteter Schritt
 *   beginnt deshalb neu.
 * - Der Dialog liegt über dem Rahmen. Landet der Fokus dort, war es das Plugin: zurück auf die Überschrift, beim
 *   `STEALS`-ten Mal ist Schluss. `inert`, `visibility` und `display` am Rahmen halten es nicht in jedem Browser ab.
 */
export const READY_MS = 1000;
export const STEALS = 3;
const STEP_MS = 50;
const LATE_MS = 250;
const POINTER = ['pointerdown', 'pointerup', 'pointercancel', 'pointermove'] as const;

export interface Guarded {
  /** Der sichtbare Dialog */
  box: HTMLElement;
  /** Bekommt den Fokus, am Anfang und nach jedem Diebstahl */
  heading: HTMLElement;
  /** Zustimmen freigeben */
  onReady(): void;
  /** Das Plugin holt den Fokus immer wieder: als Nein werten und Plugin beenden */
  onStolen(): void;
}

/** Beginnt sofort; Rückgabe beendet den Schutz */
export function guardQuestion({ box, heading, onReady, onStolen }: Guarded): () => void {
  const doc = box.ownerDocument;
  const win = doc.defaultView as Window;
  let quiet = 0;
  let last = performance.now();
  let ready = false;
  let pressed = false;
  let steals = 0;
  const wait = () => {
    quiet = 0;
  };

  const focus = () => {
    const at = doc.activeElement as HTMLElement | null;
    if (at?.tagName !== 'IFRAME') return;
    if (++steals >= STEALS) {
      stop();
      onStolen();
    } else {
      at.blur(); // sonst bleibt der Fokus in Firefox im Rahmen, wenn die Überschrift ihn schon einmal hatte
      heading.focus();
    }
  };
  const timer = setInterval(() => {
    const now = performance.now();
    quiet = pressed || now - last > LATE_MS ? 0 : quiet + now - last;
    last = now;
    if (!ready && quiet >= READY_MS) {
      ready = true;
      onReady();
    }
    focus(); // Firefox meldet den Wechsel in den Rahmen nicht als `blur`
  }, STEP_MS);

  // `activeElement` steht erst nach dem Ereignis fest
  const blur = () => setTimeout(() => !stopped && focus());
  const key = (e: KeyboardEvent) => e.key !== 'Tab' && wait();
  const pointer = (e: PointerEvent) => {
    const was = pressed;
    pressed = e.buttons !== 0;
    // Bewegen allein zählt nicht; es zeigt nur, dass ein Loslassen außerhalb des Fensters war
    if (e.type !== 'pointermove' || was !== pressed) wait();
  };
  const held = (e: KeyboardEvent) => {
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) (e.preventDefault(), e.stopPropagation());
  };

  let stopped = false;
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    win.removeEventListener('blur', blur);
    win.removeEventListener('keydown', key, true);
    for (const type of POINTER) win.removeEventListener(type, pointer, true);
    box.removeEventListener('keydown', held, true);
  };
  win.addEventListener('blur', blur);
  win.addEventListener('keydown', key, true);
  for (const type of POINTER) win.addEventListener(type, pointer, true);
  box.addEventListener('keydown', held, true);
  heading.focus();
  return stop;
}
