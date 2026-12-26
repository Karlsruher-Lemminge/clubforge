/**
 * Angezeigte Farbe je Gruppe (`groupTones` in core): einmal für die ganze App berechnet. Wer eine Gruppe mit Farbe zeigt,
 * nimmt `useGroupTone()`; nur wo die Farbe selbst bearbeitet wird, steht die gespeicherte.
 */
import { ensureContrast, groupTones, type ToneSource } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { createContext, type ReactNode, useCallback, useContext, useMemo } from 'react';
import { useTheme } from './ui/theme';

const GroupTones = createContext<ReadonlyMap<string, string>>(new Map());

export function GroupTonesProvider({ children }: { children: ReactNode }) {
  const { data } = useQuery<ToneSource>('SELECT id, color, department_id FROM rudel');
  const tones = useMemo(() => groupTones(data), [data]);
  return <GroupTones.Provider value={tones}>{children}</GroupTones.Provider>;
}

const HEX = /^#[0-9a-f]{6}$/i;
/** Abstand zum dunklen Hintergrund: Ein fast schwarzes Farbquadrat wäre dort nicht zu sehen. */
const MIN_ON_DARK = 2;

/** Farbe der Gruppe `id`, im Dunkeln nötigenfalls aufgehellt; `color` (gespeichert) gilt, solange die Gruppe nicht auf dem Gerät ist. */
export function useGroupTone(): (id: string | null | undefined, color: string | null | undefined) => string | null {
  const tones = useContext(GroupTones);
  const t = useTheme();
  return useCallback(
    (id, color) => {
      const tone = (id && tones.get(id)) || color || null;
      return tone && t.dark && HEX.test(tone) ? ensureContrast(tone, [t.bg, t.surface], MIN_ON_DARK) : tone;
    },
    [tones, t.dark, t.bg, t.surface],
  );
}
