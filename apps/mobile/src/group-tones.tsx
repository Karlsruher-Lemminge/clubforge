/**
 * Angezeigte Farbe je Gruppe (`groupTones` in core): einmal für die ganze App berechnet. Wer eine Gruppe mit Farbe zeigt,
 * nimmt `useGroupTone()`; nur wo die Farbe selbst bearbeitet wird, steht die gespeicherte.
 */
import { groupTones, type ToneSource } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { createContext, type ReactNode, useCallback, useContext, useMemo } from 'react';

const GroupTones = createContext<ReadonlyMap<string, string>>(new Map());

export function GroupTonesProvider({ children }: { children: ReactNode }) {
  const { data } = useQuery<ToneSource>('SELECT id, color, department_id FROM rudel');
  const tones = useMemo(() => groupTones(data), [data]);
  return <GroupTones.Provider value={tones}>{children}</GroupTones.Provider>;
}

/** Farbe der Gruppe `id`; `color` (gespeichert) gilt, solange die Gruppe nicht auf dem Gerät ist. */
export function useGroupTone(): (id: string | null | undefined, color: string | null | undefined) => string | null {
  const tones = useContext(GroupTones);
  return useCallback((id, color) => (id && tones.get(id)) || color || null, [tones]);
}
