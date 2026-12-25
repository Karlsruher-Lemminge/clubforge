/**
 * Platz unter den Hinweisen (Toasts): Was fest am unteren Rand steht, etwa die Antwort am Termin, meldet hier seine Höhe.
 * Sonst läge der Hinweis „voll“ genau auf den Knöpfen, mit denen man darauf antwortet.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useId, useState, useSyncExternalStore } from 'react';
import type { LayoutChangeEvent } from 'react-native';

const heights = new Map<string, number>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const highest = () => Math.max(0, ...heights.values());

export const useToastSpace = () => useSyncExternalStore(subscribe, highest, highest);

/** `onLayout` für eine feste Leiste; sie zählt nur, solange ihre Seite vorn ist. */
export function useReserveToastSpace(active: boolean): (e: LayoutChangeEvent) => void {
  const id = useId();
  const [height, setHeight] = useState(0);
  useFocusEffect(
    useCallback(() => {
      if (!active || !height) return;
      heights.set(id, height);
      notify();
      return () => {
        heights.delete(id);
        notify();
      };
    }, [active, height, id]),
  );
  return useCallback((e) => setHeight(Math.round(e.nativeEvent.layout.height)), []);
}
