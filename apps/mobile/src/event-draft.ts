/** Entwurf eines neuen Termins im Formular: laden, laufend sichern, nach Anlegen oder Verwerfen löschen (core: event-draft). */
import { clearEventDraft, draftChanged, type EventDraft, loadEventDraft, saveEventDraft, todayValue, uuid7 } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { EventValues } from './ui/event-form';

const SAVE_MS = 400;

export interface DraftKeeper {
  keep(v: EventValues): void;
  drop(): void;
}

/** `ready` erst nach dem Laden: Das Formular liest seine Startwerte nur einmal. Ohne `enabled` (Terminfindung) kein Entwurf. */
export function useEventDraft(initial: EventValues, enabled: boolean) {
  const db = usePowerSync();
  const [start] = useState(initial);
  const [ready, setReady] = useState(!enabled);
  const [found, setFound] = useState<EventDraft<EventValues> | null>(null);
  const [fresh, setFresh] = useState(uuid7);
  const eventId = found?.id ?? fresh;

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadEventDraft(db, start, todayValue())
      .catch(() => null)
      .then((d) => {
        if (!live) return;
        setFound(d);
        setReady(true);
      });
    return () => {
      live = false;
    };
  }, [db, enabled, start]);

  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; write: () => void } | null>(null);
  const keeper = useMemo<DraftKeeper>(() => {
    const stop = () => {
      if (waiting.current) clearTimeout(waiting.current.timer);
      waiting.current = null;
    };
    let closed = !enabled;
    return {
      keep(v) {
        if (closed) return;
        stop();
        const write = () => {
          waiting.current = null;
          void (draftChanged(start, v) ? saveEventDraft(db, eventId, v) : clearEventDraft(db)).catch(() => undefined);
        };
        waiting.current = { timer: setTimeout(write, SAVE_MS), write };
      },
      drop() {
        if (closed) return;
        closed = true;
        stop();
        void clearEventDraft(db).catch(() => undefined);
      },
    };
  }, [db, enabled, eventId, start]);

  // Ohne Rückfrage verlassen (Link, Mitteilung): die letzten Zeichen noch sichern
  useEffect(
    () => () => {
      if (!waiting.current) return;
      clearTimeout(waiting.current.timer);
      waiting.current.write();
    },
    [],
  );

  const restart = useCallback(() => {
    keeper.drop();
    setFound(null);
    setFresh(uuid7());
  }, [keeper]);

  return { ready, found, eventId, keeper, restart };
}
