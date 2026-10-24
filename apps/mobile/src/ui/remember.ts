/**
 * Stand einer Seite über das Verlassen hinaus: Der Rahmen rendert Seiten in einem `Slot`, ein Termin ersetzt also den
 * Kalender, und zurück entsteht er neu. Gewählte Woche, Monat und Ansicht sollen dabei bleiben, nur im Speicher und nur
 * für diese Sitzung (nach einem Neustart beginnt der Kalender wieder heute).
 */
import { type Dispatch, type SetStateAction, useCallback, useState } from 'react';

const store = new Map<string, unknown>();

/** Wie `useState`, aber der Wert überdauert das Verlassen der Seite (Schlüssel je Seite und Baustein). */
export function useRemembered<T>(key: string, init: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() =>
    store.has(key) ? (store.get(key) as T) : typeof init === 'function' ? (init as () => T)() : init,
  );
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (next) =>
      setValue((prev) => {
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        store.set(key, v);
        return v;
      }),
    [key],
  );
  return [value, set];
}

/** Scrollstand je Seite (`Screen remember`). */
export const scrollMemory = new Map<string, number>();
