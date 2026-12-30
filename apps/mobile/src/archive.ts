/**
 * Ältere Termine online: Auf dem Gerät liegen Termine ab −30 Tagen (Sync-Fenster, SPEC-v2 § 2.3), der Server hat alle.
 * Kalender und Termin-Detail holen, was davor liegt, über `/api/v1/calendar/…` nach und halten es nur im Speicher
 * dieser Sitzung (der Datenbestand auf dem Gerät bleibt klein). Nur lesen: zusagen und bearbeiten geht dort nicht.
 */
import { addDays, localDate } from '@clubforge/core';
import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { ApiError, type AuthClient } from './auth/types';
import { useConnected } from './connection';
import { type UpcomingRow, useUpcoming } from './data';
import { useMe, useSession } from './session';

/** Ab diesem Tag (heute − 29, Mitternacht in Gerätezeit) liegen die Termine sicher auf dem Gerät. */
export const ARCHIVE_BEFORE_DAYS = 29;
/** Höchstens so viele Tage auf einmal (Grenze des Servers: 62). */
const MAX_SPAN_DAYS = 62;

interface ApiRow {
  id: string;
  event_id: string;
  start_at: string;
  end_at: string;
  cancelled_at: string | null;
  all_day: boolean;
  title: string;
  location: string | null;
  color: string | null;
  my_status: string | null;
  /** nur in der Liste (`/past`) und erst ab Server 0.8.20 */
  responsible_ids?: string[];
  created_by?: string | null;
  groups: { id: string; name: string; color: string | null }[];
}

/**
 * Ein Termin aus dem Archiv, mit Beschreibung, Zahlen und Teilnehmenden (Zusagen nach 24 Monaten zusammengefasst:
 * dann leer und 0). Bei „Teilnehmerliste nur für Verantwortliche“ ohne Liste (`participants_hidden`).
 */
export interface ArchivedOccurrence extends ApiRow {
  description: string | null;
  cancel_reason: string | null;
  going: number;
  maybe: number;
  guests: number;
  /** Anwesenheit als Zahl (F-RSVP-06), nur für Verantwortliche und Vereins-Admins, wenn etwas eingetragen ist */
  attendance?: { present: number; absent: number } | null;
  participants_hidden?: boolean;
  participants?: {
    member_id: string;
    display_name: string | null;
    avatar_color: string | null;
    status: string;
    waitlist_pos: number | null;
    comment: string | null;
  }[];
  guest_list?: { id: string; name: string; note: string | null; host_name: string | null; host_status: string }[];
}

export type ArchiveState = 'none' | 'loading' | 'ready' | 'offline' | 'error';

const ranges = new Map<string, UpcomingRow[]>();
const pending = new Map<string, Promise<UpcomingRow[]>>();
const earliest = new Map<string, string | null>();
const details = new Map<string, ArchivedOccurrence | null>();

/**
 * Trägt jemand ältere Termine nach, merkt es die App sonst erst nach einem Neustart: Der Sync meldet Termine vor dem
 * Fenster nicht. Deshalb gilt alles Geladene nach einer Pause im Hintergrund als veraltet; es bleibt stehen, bis das Neue da ist.
 */
const STALE_MS = 5 * 60_000;
let round = 0;
let roundAt = Date.now();
const loadedIn = new Map<string, number>();
const fresh = (key: string) => loadedIn.get(key) === round;
const onRound = new Set<() => void>();
AppState.addEventListener('change', (s) => {
  if (s !== 'active' || Date.now() - roundAt < STALE_MS) return;
  round += 1;
  roundAt = Date.now();
  onRound.forEach((f) => f());
});
const useRound = () =>
  useSyncExternalStore(
    (f) => {
      onRound.add(f);
      return () => onRound.delete(f);
    },
    () => round,
    () => round,
  );

const dayStart = (key: string) => new Date(`${key}T00:00:00`).toISOString();

/** Zeile wie aus `Q_UPCOMING`, damit Liste, Woche und Monat sie ohne Sonderweg zeigen; `archived` blendet Zahlen aus. */
function toRow(r: ApiRow): UpcomingRow {
  return {
    ...r,
    groups: JSON.stringify(r.groups ?? []),
    responsible_ids: JSON.stringify(r.responsible_ids ?? []),
    capacity: null,
    visibility: 'club',
    rrule: null,
    my_waitlist_pos: null,
    going: null,
    maybe: null,
    waitlist: null,
    guests: null,
    pending: 0,
    rides: 0,
    ride_free: null,
    my_ride_passengers: null,
    my_ride: null,
    route_badge: null,
    archived: true,
  };
}

function load(auth: AuthClient, key: string, fromIso: string, toIso: string): Promise<UpcomingRow[]> {
  const running = pending.get(key);
  if (running) return running;
  const q = new URLSearchParams({ from: fromIso, to: toIso });
  const asked = round;
  const p = auth
    .apiGet<{ occurrences: ApiRow[] }>(`/api/v1/calendar/past?${q}`)
    .then((res) => {
      const rows = res.occurrences.map(toRow);
      ranges.set(key, rows);
      loadedIn.set(key, asked);
      return rows;
    })
    .finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

/** Grenze zwischen Archiv und Gerät; ändert sich nur mit dem Kalendertag. */
export function useArchiveCut(): string {
  const today = localDate(new Date().toISOString());
  return useMemo(() => dayStart(addDays(today, -ARCHIVE_BEFORE_DAYS)), [today]);
}

/** Termine mit Beginn in [from, to) vor der Grenze, sonst nichts (`none`). */
export function useArchive(fromIso: string, toIso: string): { rows: UpcomingRow[]; state: ArchiveState } {
  const { auth } = useSession();
  const me = useMe();
  const online = useConnected();
  const cut = useArchiveCut();
  const end = toIso < cut ? toIso : cut;
  // Ein Bereich ganz im Fenster (auch der Platzhalter '9'…'0' der Liste) fragt nichts an
  const floor = fromIso < end ? new Date(Date.parse(end) - MAX_SPAN_DAYS * 86_400_000).toISOString() : end;
  const start = fromIso > floor ? fromIso : floor;
  const need = start < end;
  const key = `${me}|${start}|${end}`;
  const now = useRound();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  // Netzfehler (ApiError 0) zählt als offline: im Web merkt PowerSync den Ausfall erst später
  const [failed, setFailed] = useState<{ key: string; offline: boolean } | null>(null);
  useEffect(() => {
    if (!need || fresh(key) || !online) return;
    let alive = true;
    load(auth, key, start, end).then(
      () => alive && bump(),
      (e: unknown) => alive && setFailed({ key, offline: e instanceof ApiError && e.status === 0 }),
    );
    return () => {
      alive = false;
    };
  }, [auth, need, key, start, end, online, now]);
  if (!need) return { rows: [], state: 'none' };
  const cached = ranges.get(key);
  if (cached) return { rows: cached, state: 'ready' };
  if (!online || (failed?.key === key && failed.offline)) return { rows: [], state: 'offline' };
  return { rows: [], state: failed?.key === key ? 'error' : 'loading' };
}

/** Wie `useUpcoming`, vor dem Sync-Fenster ergänzt um das Archiv (online). */
export function useCalendarRange(fromIso: string, toIso: string) {
  const local = useUpcoming(fromIso, toIso);
  const old = useArchive(fromIso, toIso);
  const data = useMemo(() => {
    if (!old.rows.length) return local.data;
    const seen = new Set(local.data.map((o) => o.id));
    return [...old.rows.filter((o) => !seen.has(o.id)), ...local.data].sort((a, b) => (a.start_at < b.start_at ? -1 : a.start_at > b.start_at ? 1 : 0));
  }, [local.data, old.rows]);
  return { data, isLoading: local.isLoading || old.state === 'loading', archive: old.state };
}

/**
 * Tageskennung (JJJJ-MM-TT) des frühesten sichtbaren Termins, solange er vor dem Sync-Fenster liegt: so weit blättert der
 * Kalender zurück. null = unbekannt (offline) oder nichts Älteres.
 */
export function useEarliestDay(): string | null {
  const { auth } = useSession();
  const me = useMe();
  const online = useConnected();
  const now = useRound();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const key = `earliest|${me}`;
    if (!online || fresh(key)) return;
    let alive = true;
    auth
      .apiGet<{ earliest: string | null }>('/api/v1/calendar/earliest')
      .then((r) => {
        earliest.set(me, r.earliest);
        loadedIn.set(key, now);
      })
      .then(
        () => alive && bump(),
        () => undefined,
      );
    return () => {
      alive = false;
    };
  }, [auth, me, online, now]);
  const iso = earliest.get(me);
  return iso ? localDate(iso) : null;
}

/** Ein Termin, der nicht auf dem Gerät liegt (älter als das Fenster, Suchtreffer). `missing`: gibt es nicht oder nicht für mich. */
export function useArchivedOccurrence(id: string, enabled: boolean): { occurrence: ArchivedOccurrence | null; state: ArchiveState | 'missing' } {
  const { auth } = useSession();
  const me = useMe();
  const online = useConnected();
  const key = `${me}|${id}`;
  const now = useRound();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [failed, setFailed] = useState<{ key: string; offline: boolean } | null>(null);
  useEffect(() => {
    if (!enabled || !online || fresh(key)) return;
    let alive = true;
    auth.apiGet<ArchivedOccurrence>(`/api/v1/calendar/occurrences/${encodeURIComponent(id)}`).then(
      (o) => {
        details.set(key, o);
        loadedIn.set(key, now);
        if (alive) bump();
      },
      (e: unknown) => {
        if (e instanceof ApiError && e.status === 404) {
          details.set(key, null);
          loadedIn.set(key, now);
          if (alive) bump();
        } else if (alive) setFailed({ key, offline: e instanceof ApiError && e.status === 0 });
      },
    );
    return () => {
      alive = false;
    };
  }, [auth, enabled, online, key, id, now]);
  if (!enabled) return { occurrence: null, state: 'none' };
  if (details.has(key)) {
    const o = details.get(key) ?? null;
    return { occurrence: o, state: o ? 'ready' : 'missing' };
  }
  if (!online || (failed?.key === key && failed.offline)) return { occurrence: null, state: 'offline' };
  return { occurrence: null, state: failed?.key === key ? 'error' : 'loading' };
}
