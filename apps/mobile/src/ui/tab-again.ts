/**
 * Reiter der Leiste antippen: von einer Unterseite zur Übersicht (`leave` fragt nach Entwürfen), auf der Übersicht selbst
 * nach oben. Im Web bleibt es beim Wechsel der Seite.
 */
import { tabPress } from '@clubforge/core';
import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { leave } from './back';

const listeners = new Set<{ pane: boolean; go: () => void }>();

export function pressTab(path: string, href: string): void {
  if (Platform.OS === 'web' || tabPress(path, href) === 'open') return leave(() => router.navigate(href as never));
  const all = [...listeners];
  // Zweispaltig gilt der Tipp der Liste, nicht der Seite rechts daneben
  const lists = all.filter((l) => l.pane);
  for (const l of lists.length ? lists : all) l.go();
}

/** `pane`: Der Baustein steht in der Liste links (`NarrowPane`). */
export function useTabAgain(pane: boolean, go: () => void): void {
  const latest = useRef(go);
  latest.current = go;
  useEffect(() => {
    const l = { pane, go: () => latest.current() };
    listeners.add(l);
    return () => void listeners.delete(l);
  }, [pane]);
}
