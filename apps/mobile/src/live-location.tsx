/**
 * Live-Standort (SPEC.md F-CHAT-10): Senden und Abrufen über REST, nichts davon im Sync oder in der lokalen Datenbank.
 * Gesendet wird nur von dem Gerät, auf dem die Person das Teilen begonnen hat, und nur, solange die App vorn ist: Sonst gäbe
 * der Rechner zu Hause seinen Ort preis, sobald dort dieselbe Person angemeldet ist.
 */
import { LIVE_SEND_MS, type LivePerson, sendIn, type SentPoint } from '@clubforge/core';
import { useIsFocused } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { ApiError } from './auth/types';
import { useModule } from './club-config';
import { readShares, writeShares } from './live-store';
import { type Fix, type PositionError, watchPosition } from './position';
import { useMe, useSession } from './session';

/** Chats, in denen dieses Gerät teilt; `share` kennt nur, wer begonnen hat (der Server nimmt sonst keinen Punkt) */
type Shares = Record<string, { end: string; share: string }>;

interface LiveSender {
  shares: Shares;
  error: PositionError | null;
  begin(conversationId: string, end: string, share: string): void;
  forget(conversationId: string): void;
}

const Context = createContext<LiveSender>({ shares: {}, error: null, begin: () => undefined, forget: () => undefined });

// Übersteht den Neustart: Wer einen Tag lang teilt, schließt die App zwischendurch. „Heute“ erinnert daran (LiveHint)
function restore(me: string): Shares {
  try {
    return (JSON.parse(readShares(me) ?? 'null') as Shares | null) ?? {};
  } catch {
    return {};
  }
}

const running = (s: Shares): Shares => Object.fromEntries(Object.entries(s).filter(([, s]) => Date.parse(s.end) > Date.now()));

function useForeground(): boolean {
  const [on, setOn] = useState(AppState.currentState !== 'background');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setOn(s !== 'background'));
    return () => sub.remove();
  }, []);
  return on;
}

export function LiveLocationProvider({ children }: { children: ReactNode }) {
  const { auth } = useSession();
  const me = useMe();
  const module = useModule('live_location');
  const front = useForeground();
  const [shares, setShares] = useState<Shares>(() => running(restore(me)));
  const [error, setError] = useState<PositionError | null>(null);
  const last = useRef<SentPoint | null>(null);

  useEffect(() => {
    writeShares(me, Object.keys(shares).length ? JSON.stringify(shares) : null);
  }, [me, shares]);

  const active = Object.keys(shares).length > 0;
  const sending = module && front && active;
  // Kommt ein Chat dazu, braucht er gleich einen Punkt, auch wenn die Person steht
  const ids = Object.values(shares).map((s) => s.share).sort().join();
  useEffect(() => {
    last.current = null;
  }, [ids]);

  useEffect(() => {
    if (!sending) return;
    let live = true;
    let latest: Fix | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    const later = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void push(), ms);
    };
    const push = async () => {
      timer = null;
      if (!live || busy || !latest) return;
      const next = latest;
      const wait = sendIn(last.current, next.at, Date.now());
      if (wait === null) return;
      if (wait > 0) return later(wait);
      busy = true;
      try {
        const r = await auth.apiSend<{ sharing: string[] }>('PUT', '/api/v1/live/point', { shares: ids.split(','), lat: next.at[1], lon: next.at[0], accuracy: next.accuracy });
        last.current = { at: next.at, time: Date.now() };
        if (live) setShares((s) => (Object.keys(s).every((k) => r.sharing.includes(k)) ? s : Object.fromEntries(Object.entries(s).filter(([k]) => r.sharing.includes(k)))));
      } catch (e) {
        // Beendet (anderes Gerät, Ablauf, Chat verlassen, Modul aus): hier auch aufhören. Kein Netz oder zu schnell: später
        if (live && e instanceof ApiError && e.status !== 429 && e.status >= 400 && e.status < 500) setShares({});
        else if (live) later(LIVE_SEND_MS);
      } finally {
        busy = false;
      }
    };
    const stop = watchPosition(
      (f) => {
        latest = f;
        setError(null);
        if (!timer) void push();
      },
      setError,
    );
    const clock = setInterval(() => setShares((s) => (Object.keys(running(s)).length === Object.keys(s).length ? s : running(s))), 5_000);
    return () => {
      live = false;
      stop();
      clearInterval(clock);
      if (timer) clearTimeout(timer);
    };
  }, [auth, sending, ids]);

  const begin = useCallback((id: string, end: string, share: string) => setShares((s) => ({ ...s, [id]: { end, share } })), []);
  const forget = useCallback((id: string) => setShares(({ [id]: _gone, ...rest }) => rest), []);
  const value = useMemo(() => ({ shares, error: active ? error : null, begin, forget }), [shares, error, active, begin, forget]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Wo dieses Gerät gerade teilt: der Chat, der am längsten läuft, und wie viele es sind. */
export function useSharing(): { chat: string; end: string; count: number } | null {
  const { shares } = useContext(Context);
  const list = Object.entries(shares).sort(([, a], [, b]) => Date.parse(b.end) - Date.parse(a.end));
  return useModule('live_location') && list[0] ? { chat: list[0][0], end: list[0][1].end, count: list.length } : null;
}

export interface Live {
  people: LivePerson[];
  /** Uhr des Servers (ms): Restzeit und Alter stimmen auch bei falsch gestelltem Gerät */
  now: number;
  /** Ende des Termins, solange es bevorsteht */
  eventEnd: string | null;
  mine: LivePerson | null;
  /** Dieses Gerät sendet */
  here: boolean;
  error: PositionError | null;
  start(choice: { minutes: 15 | 60 | 480 | 1440 } | { until_end: true }): Promise<void>;
  stop(): Promise<void>;
}

const BUSY_MS = 10_000;
const IDLE_MS = 30_000;

/** Wer in diesem Chat teilt; null, wenn es das hier nicht gibt (Modul aus, Kanal, älterer Server). */
export function useLive(conversationId: string, on: boolean, occurrenceId?: string, rideId?: string): Live | null {
  const { auth } = useSession();
  const me = useMe();
  const enabled = useModule('live_location') && on;
  const focused = useIsFocused();
  const front = useForeground();
  const { shares, error, begin, forget } = useContext(Context);
  const [state, setState] = useState<{ id: string; people: LivePerson[]; end: string | null; skew: number } | null>(null);
  const [, tick] = useState(0);
  const cur = state?.id === conversationId ? state : null;
  const busy = !!cur?.people.length;
  const path = `/api/v1/conversations/${conversationId}/live`;

  const load = useCallback(async () => {
    try {
      const r = await auth.apiGet<{ now: string; event_end: string | null; people: LivePerson[] }>(occurrenceId ? `${path}?occurrence_id=${occurrenceId}` : path);
      setState({ id: conversationId, people: r.people, end: r.event_end, skew: Date.parse(r.now) - Date.now() });
    } catch (e) {
      // Kein Netz: Die Punkte bleiben bis zu ihrem Ende stehen, ihr Alter steht daneben
      setState((s) => (e instanceof ApiError && e.status >= 400 && e.status < 500 ? null : s && { ...s, people: s.people.filter((p) => Date.parse(p.expires_at) > Date.now() + s.skew) }));
    }
  }, [auth, conversationId, occurrenceId, path]);

  useEffect(() => {
    if (!enabled || !focused || !front) return;
    void load();
    const timer = setInterval(() => (tick((n) => n + 1), void load()), busy ? BUSY_MS : IDLE_MS);
    return () => clearInterval(timer);
  }, [enabled, focused, front, busy, load]);

  if (!enabled || !cur) return null;
  const now = Date.now() + cur.skew;
  const people = cur.people.filter((p) => Date.parse(p.expires_at) > now);
  const mine = people.find((p) => p.id === me) ?? null;
  return {
    people,
    now,
    eventEnd: cur.end,
    mine,
    here: !!mine && conversationId in shares,
    error,
    async start(choice) {
      const r = await auth.apiSend<{ expires_at: string; share: string }>('POST', path, { ...choice, occurrence_id: occurrenceId, ride_id: rideId });
      begin(conversationId, r.expires_at, r.share);
      await load();
    },
    async stop() {
      // Erst hier aufhören: Ohne Netz sendete das Gerät sonst weiter, sobald es wieder verbunden ist
      forget(conversationId);
      await auth.apiSend('DELETE', path);
      await load();
    },
  };
}
