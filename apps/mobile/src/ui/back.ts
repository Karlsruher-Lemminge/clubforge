/**
 * Zurück und Verlassen einer Seite. Der Zurück-Pfeil meldet hier sein Ziel an, damit die Randgeste (`edge-back.tsx`)
 * dasselbe tut. Formulare melden ungespeicherte Eingaben; wer die Seite verlassen will, geht über `leave`, das dann erst
 * nachfragt (`leave-guard.tsx`). Nach dem Speichern wechselt die Seite direkt über den Router, ohne Nachfrage.
 *
 * Eigener Speicher statt `beforeRemove` des Navigators: In einem `Slot` legt der Wechsel des Reiters die neue Seite nur
 * obendrauf, die alte verschwindet, ohne dass der Navigator sie entfernt.
 */
import { draftChanged } from '@clubforge/core';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BackHandler, Platform } from 'react-native';

type Go = () => void;

let target: Go | null = null;

/** Ziel des Zurück-Pfeils dieser Seite; ohne Pfeil `undefined`. */
export function useBackTarget(onBack: Go | undefined): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  const on = !!onBack;
  useEffect(() => {
    if (!on) return;
    const go = () => latest.current?.();
    target = go;
    return () => {
      if (target === go) target = null;
    };
  }, [on]);
}

export const canPressBack = () => target !== null;
export const pressBack = () => {
  if (target) leave(target);
};

/**
 * Zurück-Taste (Android) auf einer Seite ohne Verlauf: Wer über einen Link oder eine Mitteilung kommt, landet wie beim
 * Zurück-Pfeil auf der Seite darüber, statt die App zu verlassen. Mit Verlauf entscheidet der Navigator.
 */
export function useBackKey(hasHistory: () => boolean): void {
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const key = BackHandler.addEventListener('hardwareBackPress', () => {
      if (hasHistory() || !canPressBack()) return false;
      pressBack();
      return true;
    });
    return () => key.remove();
  }, [hasHistory]);
}

const drafts = new Set<{ discard?: Go }>();
const listeners = new Set<() => void>();
let pending: Go | null = null;
const setPending = (go: Go | null) => {
  if (pending === go) return;
  pending = go;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const hasDrafts = (): boolean => drafts.size > 0;

/** Verworfen: Formulare mit gesichertem Entwurf löschen ihn. */
export const discardDrafts = (): void => drafts.forEach((d) => d.discard?.());

/** Seite verlassen: sofort, mit ungespeicherten Eingaben erst nach Rückfrage. */
export function leave(go: Go): void {
  if (drafts.size) setPending(go);
  else go();
}

/** Wie `leave`, aus einem Blatt, das gerade schließt: iOS zeigt die Rückfrage erst, wenn es weg ist. */
export function leaveFromSheet(go: Go): void {
  if (drafts.size && Platform.OS !== 'web') setTimeout(() => leave(go), 400);
  else leave(go);
}

/** Offene Rückfrage für `LeaveGuard`. */
export function usePendingLeave(): { go: Go | null; stay: Go } {
  return { go: useSyncExternalStore(subscribe, () => pending, () => null), stay: () => setPending(null) };
}

export function useLeaveGuard(unsaved: boolean, onDiscard?: Go): void {
  const discard = useRef(onDiscard);
  discard.current = onDiscard;
  useEffect(() => {
    if (!unsaved) return;
    const draft = { discard: () => discard.current?.() };
    drafts.add(draft);
    const key =
      Platform.OS === 'android'
        ? BackHandler.addEventListener('hardwareBackPress', () => {
            if (!canPressBack()) return false;
            pressBack();
            return true;
          })
        : null;
    return () => {
      key?.remove();
      drafts.delete(draft);
      if (!drafts.size) setPending(null);
    };
  }, [unsaved]);
}

/** Formular: fragt nach, sobald `values` vom Stand beim Öffnen (oder von `from`) abweicht. */
export function useDraftGuard(values: unknown, more = false, from: unknown = values, onDiscard?: Go): void {
  const [start] = useState(from);
  useLeaveGuard(more || draftChanged(start, values), onDiscard);
}

/** Blatt: Weicht etwas vom Stand beim Öffnen ab? Für `dirty` am `Sheet`. */
export function useChanged(values: unknown): boolean {
  const [start] = useState(values);
  return draftChanged(start, values);
}
