/**
 * Antworten auf „Heute“ mit „Rückgängig“: Sie stehen erst als Zeile auf dem Gerät (`holdAnswer` in core) und werden nach
 * kurzer Zeit zur Zusage. `AnswerKeeper` sitzt im Rahmen und übernimmt sie auf jeder Seite, auch die eines früheren
 * Starts. Geht die App in den Hintergrund oder wird die Seite verborgen, gilt die Antwort sofort („Rückgängig“ entfällt):
 * Wer danach schließt, soll nicht erst beim nächsten Öffnen antworten. Solange nicht feststeht, dass die Sitzung noch
 * dieser Person gehört, bleiben die Zeilen liegen (`confirmed`).
 */
import { ANSWER_UNDO_MS, commitAnswers, type CommitmentStatus, type HeldAnswer, Q_PENDING_ANSWERS, sendHeld, undoAnswer } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync, useQuery } from '@powersync/react';
import { useEffect, useMemo, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import { useMe, useSession } from './session';

/** Termin → gehaltene Antwort. */
export function useHeldAnswers(): ReadonlyMap<string, CommitmentStatus> {
  const { data } = useQuery<HeldAnswer>(Q_PENDING_ANSWERS);
  return useMemo(() => new Map(data.map((h) => [h.id, h.status])), [data]);
}

const takenBack = new Set<(id: string) => void>();

/** „Rückgängig“: Wer die Antwort schon als gegeben zeigt, bevor die Abfragen nachkommen, erfährt es über `useTakenBack`. */
export function takeBack(db: AbstractPowerSyncDatabase, id: string): Promise<unknown> {
  takenBack.forEach((l) => l(id));
  return undoAnswer(db, id);
}

export function useTakenBack(release: (id: string) => void): void {
  const latest = useRef(release);
  latest.current = release;
  useEffect(() => {
    const l = (id: string) => latest.current(id);
    takenBack.add(l);
    return () => void takenBack.delete(l);
  }, []);
}

export function AnswerKeeper() {
  const db = usePowerSync();
  const me = useMe();
  const { auth, confirmed } = useSession();
  const { data } = useQuery<HeldAnswer>(Q_PENDING_ANSWERS);
  const held = useRef(data);
  held.current = data;
  const oldest = data[0]?.created_at;
  // Aus einem früheren Start: beim Schließen vielleicht schon gesendet, „Rückgängig“ wäre dann ein leeres Versprechen
  useEffect(() => {
    if (confirmed) void commitAnswers(db, me).catch(() => undefined);
  }, [db, me, confirmed]);
  useEffect(() => {
    if (!oldest || !confirmed) return;
    const due = Date.parse(oldest) + ANSWER_UNDO_MS - Date.now();
    const timer = setTimeout(() => void commitAnswers(db, me, new Date(Date.now() - ANSWER_UNDO_MS).toISOString()), Math.max(0, due) + 50);
    return () => clearTimeout(timer);
  }, [db, me, oldest, confirmed]);
  // Immer angemeldet, nicht erst mit der ersten Zeile: Sonst entginge ein Verbergen direkt nach dem Antippen
  useEffect(() => {
    if (!confirmed) return;
    const take = () => void commitAnswers(db, me).catch(() => undefined);
    // iOS meldet erst „inactive“ (App-Umschalter), im Web entspricht „background“ der verborgenen Seite
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background' || s === 'inactive') take();
    });
    const leave = () => {
      void sendHeld(auth, me, held.current).catch(() => undefined);
      take();
    };
    if (Platform.OS === 'web') window.addEventListener('pagehide', leave);
    return () => {
      sub.remove();
      if (Platform.OS === 'web') window.removeEventListener('pagehide', leave);
    };
  }, [auth, db, me, confirmed]);
  return null;
}
