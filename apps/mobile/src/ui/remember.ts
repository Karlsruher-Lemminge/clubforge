/**
 * Stand einer Seite über das Verlassen hinaus: Der Rahmen rendert Seiten in einem `Slot`, ein Termin ersetzt also den
 * Kalender, und zurück entsteht er neu. Gewählte Woche, Monat und Ansicht sollen dabei bleiben, nur im Speicher und nur
 * für diese Sitzung (nach einem Neustart beginnt der Kalender wieder heute).
 */
import { type Dispatch, type SetStateAction, useCallback, useState, useSyncExternalStore } from 'react';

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

/** Zuletzt geöffnete Unterhaltung dieser Sitzung (`useStored`). */
export const CHAT_OPENED = 'chats.opened';
/** Unterhaltung, die am Rechner neben der Liste steht, ohne dass sie jemand gewählt hat; `touched`, sobald man sie anfasst. */
export const CHAT_RESTING = 'chats.resting';
export interface RestingChat {
  id: string;
  touched: boolean;
}

/** Zuletzt geöffnete Gruppe bzw. Person dieser Sitzung; am Rechner steht sie neben der Liste, solange nichts gewählt ist. */
export const LAST_OPENED = { '/rudel': 'rudel.opened', '/verzeichnis': 'verzeichnis.opened' } as const;

/** Reiter der Gruppenliste je Person (`useStored`); die Chats wählen „Entdecken“ vor, bevor sie dorthin führen. */
export type GroupsTab = 'mine' | 'discover';
export const groupsTab = (me: string) => `rudel.tab.${me}`;

const listeners = new Map<string, Set<() => void>>();

/**
 * Wert aus demselben Speicher, den mehrere Stellen zugleich brauchen (die Kalenderansicht: Kalender und Rahmen): wer ihn
 * liest, rendert bei jeder Änderung neu. `undefined`, solange niemand gewählt hat; den Standard bestimmt die lesende Stelle.
 */
export function useStored<T>(key: string): [T | undefined, (value: T) => void] {
  const subscribe = useCallback(
    (cb: () => void) => {
      const set = listeners.get(key) ?? new Set();
      listeners.set(key, set.add(cb));
      return () => void set.delete(cb);
    },
    [key],
  );
  const read = () => store.get(key) as T | undefined;
  const value = useSyncExternalStore(subscribe, read, read);
  const set = useCallback(
    (v: T) => {
      store.set(key, v);
      listeners.get(key)?.forEach((cb) => cb());
    },
    [key],
  );
  return [value, set];
}
