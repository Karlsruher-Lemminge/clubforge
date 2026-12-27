/** Mitgliederquelle: Aufrufe der Verwaltung mit Rückmeldung. Läufe rechnet der Worker, die Seite fragt den Stand ab. */
import { type AddressOwner, msg, MsgError, type SourceConfig, type SourceKind, type SourceState, type SyncConflict, type SyncRun } from '@clubforge/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useIsClubAdmin } from '../data';
import { useErrorText } from '../i18n';
import { useSession } from '../session';
import { BASE } from './report';

export interface SourceActions {
  state: SourceState | null;
  conflicts: SyncConflict[];
  /** Festgelegt, wer eine geteilte Adresse benutzt */
  owners: AddressOwner[];
  busy: boolean;
  error: string | null;
  done: string | null;
  clear: () => void;
  load: () => Promise<SourceState>;
  /** Eine Aktion mit Sperre und Fehlertext; liefert, ob sie gelang. */
  act: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
  save: (kind: SourceKind, config: Partial<SourceConfig>, token?: string) => Promise<SourceState>;
  enable: (on: boolean) => Promise<void>;
  /** Lauf anlegen und warten, bis er fertig ist. */
  run: (body: Record<string, unknown>) => Promise<SyncRun>;
}

export function useMemberSource(): SourceActions {
  const { auth } = useSession();
  const admin = useIsClubAdmin();
  const errorText = useErrorText();
  const [state, setState] = useState<SourceState | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [owners, setOwners] = useState<AddressOwner[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const [s, c] = await Promise.all([auth.apiGet<SourceState>(BASE), auth.apiGet<{ conflicts: SyncConflict[]; owners?: AddressOwner[] }>(`${BASE}/conflicts`)]);
    setState(s);
    setConflicts(c.conflicts);
    setOwners(c.owners ?? []);
    return s;
  }, [auth]);

  useEffect(() => {
    if (admin) void load().catch((e) => setError(errorText(e)));
  }, [admin, load, errorText]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      if (ok) setDone(ok);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (kind: SourceKind, config: Partial<SourceConfig>, token?: string) => {
    const s = await auth.apiSend<SourceState>('PUT', BASE, { kind, config, ...(token?.trim() ? { token: token.trim() } : {}) });
    setState(s);
    return s;
  };

  const run = async (body: Record<string, unknown>) => {
    const { id } = await auth.apiSend<{ id: string }>('POST', `${BASE}/runs`, body);
    for (let i = 0; i < 600 && live.current; i++) {
      const r = await auth.apiGet<SyncRun>(`${BASE}/runs/${id}`);
      if (r.status !== 'queued' && r.status !== 'running') {
        await load();
        return r;
      }
      await new Promise((res) => setTimeout(res, 1000));
    }
    throw new MsgError(msg('admin.ms.tooLong'));
  };

  return {
    state, conflicts, owners, busy, error, done, load, act, save, run,
    clear: () => {
      setError(null);
      setDone(null);
    },
    enable: async (on) => setState(await auth.apiSend<SourceState>('POST', `${BASE}/enable`, { enabled: on })),
  };
}
