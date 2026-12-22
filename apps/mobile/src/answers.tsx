/**
 * Antworten auf „Heute“ mit „Rückgängig“: Sie stehen erst als Zeile auf dem Gerät (`holdAnswer` in core) und werden nach
 * kurzer Zeit zur Zusage. `AnswerKeeper` sitzt im Rahmen und übernimmt sie auf jeder Seite, auch die eines früheren
 * Starts; im Hintergrund sofort, weil dort keine Uhr mehr läuft.
 */
import { ANSWER_UNDO_MS, commitAnswers, type CommitmentStatus, Q_PENDING_ANSWERS } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { useEffect, useMemo } from 'react';
import { AppState } from 'react-native';

import { useMe } from './session';

interface HeldRow {
  id: string;
  status: CommitmentStatus;
  created_at: string;
}

/** Termin → gehaltene Antwort. */
export function useHeldAnswers(): ReadonlyMap<string, CommitmentStatus> {
  const { data } = useQuery<HeldRow>(Q_PENDING_ANSWERS);
  return useMemo(() => new Map(data.map((h) => [h.id, h.status])), [data]);
}

export function AnswerKeeper() {
  const db = usePowerSync();
  const me = useMe();
  const { data } = useQuery<HeldRow>(Q_PENDING_ANSWERS);
  const oldest = data[0]?.created_at;
  useEffect(() => {
    if (!oldest) return;
    const due = Date.parse(oldest) + ANSWER_UNDO_MS - Date.now();
    const timer = setTimeout(() => void commitAnswers(db, me, new Date(Date.now() - ANSWER_UNDO_MS).toISOString()), Math.max(0, due) + 50);
    return () => clearTimeout(timer);
  }, [db, me, oldest]);
  useEffect(() => {
    if (!oldest) return;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') void commitAnswers(db, me);
    });
    return () => sub.remove();
  }, [db, me, oldest]);
  return null;
}
