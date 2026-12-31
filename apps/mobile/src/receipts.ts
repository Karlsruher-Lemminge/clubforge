/**
 * Lesebestätigung (SPEC.md F-CHAT-04): online auf Abruf, nie im Sync (server/clubforge/receipts.py). Ohne Netz und bei
 * älteren Servern erscheint nichts.
 */
import { readReceiptsOn } from '@clubforge/core';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useClubConfig } from './club-config';
import { useClubs } from './clubs/context';
import { useSession } from './session';

export interface Readers {
  /** im Verein und bei mir eingeschaltet */
  enabled: boolean;
  /** null: vor dem Einschalten geschrieben */
  names: { id: string; name: string }[] | null;
  /** nicht gelesen oder ohne Angabe; warum, sagt der Server nicht */
  others: number | null;
}

const EVERY_MS = 25_000;

export function useReceiptsAvailable(): boolean {
  const server = !!useClubs().active?.manifest?.read_receipts;
  return readReceiptsOn(useClubConfig()) && server;
}

/** Wer eine eigene Nachricht gelesen hat; fragt nach, solange die Seite offen und die App vorn ist. */
export function useReaders(messageId: string | null): { readers: Readers | null; failed: boolean } {
  const { auth } = useSession();
  const focused = useIsFocused();
  const [state, setState] = useState<{ id: string; readers: Readers | null; failed: boolean } | null>(null);
  useEffect(() => {
    if (!messageId || !focused) return;
    let live = true;
    const load = () => {
      if (AppState.currentState === 'background') return;
      auth
        .apiGet<Readers>(`/api/v1/messages/${messageId}/readers`)
        .then(
          (readers) =>
            live &&
            // Gleiche Antwort, gleiches Objekt: sonst zeichnet jede Nachfrage die Unterhaltung neu
            setState((s) => (s?.id === messageId && !s.failed && JSON.stringify(s.readers) === JSON.stringify(readers) ? s : { id: messageId, readers, failed: false })),
        )
        .catch(() => live && setState({ id: messageId, readers: null, failed: true }));
    };
    load();
    const timer = setInterval(load, EVERY_MS);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && load());
    return () => {
      live = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [auth, messageId, focused]);
  return state && state.id === messageId ? state : { readers: null, failed: false };
}

/** Eigener Schalter. Der Server hält ihn, deshalb nur online; `null`, solange er unbekannt ist. */
export function useMyReceipts(): { on: boolean | null; failed: boolean; set: (on: boolean) => Promise<void> } {
  const { auth } = useSession();
  const available = useReceiptsAvailable();
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    if (!available) return;
    let live = true;
    auth
      .apiGet<{ on: boolean }>('/api/v1/me/read-receipts')
      .then((r) => live && !busy.current && (setOn(r.on), setFailed(false)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [auth, available]);
  const set = useCallback(
    async (next: boolean) => {
      if (busy.current) return;
      busy.current = true;
      setOn(next);
      setFailed(false);
      try {
        setOn((await auth.apiSend<{ on: boolean }>('PUT', '/api/v1/me/read-receipts', { on: next })).on);
      } catch {
        setOn(!next);
        setFailed(true);
      } finally {
        busy.current = false;
      }
    },
    [auth],
  );
  return { on, failed, set };
}
