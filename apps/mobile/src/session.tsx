/**
 * Sitzung und lokale Datenbank. Nach dem Login wird die Datenbank geöffnet und verbunden; beim Abmelden
 * oder wenn der Server die Sitzung beendet (Austritt, Diebstahlverdacht), werden lokale Daten gelöscht
 * (SPEC-v2 § 3.5).
 */
import { ClubforgeConnector } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { PowerSyncContext } from '@powersync/react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';

import { createAuth } from './auth/auth';
import type { AuthClient } from './auth/types';
import { openDatabase } from './db/powersync';
import { leavePush } from './push';

type State =
  | { status: 'loading' }
  | { status: 'anonymous'; reason?: string }
  | { status: 'ready'; me: string; db: AbstractPowerSyncDatabase };

interface Session {
  state: State;
  auth: AuthClient;
  login(): Promise<void>;
  logout(): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession außerhalb von SessionProvider');
  return s;
}

/** Eigene Mitglieds-ID; nur innerhalb einer angemeldeten Sitzung verwenden. */
export function useMe(): string {
  const { state } = useSession();
  if (state.status !== 'ready') throw new Error('nicht angemeldet');
  return state.me;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const dbRef = useRef<AbstractPowerSyncDatabase | null>(null);

  const wipe = useCallback(async (reason?: string) => {
    const db = dbRef.current;
    dbRef.current = null;
    if (db) await db.disconnectAndClear().catch(() => undefined);
    setState({ status: 'anonymous', reason });
  }, []);

  const authRef = useRef<AuthClient | null>(null);
  authRef.current ??= createAuth(() => void wipe('Deine Sitzung wurde beendet. Bitte melde dich neu an.'));
  const auth = authRef.current;

  const start = useCallback(
    async (me: string) => {
      // Eine Datei pro Mitglied: Wer sich auf einem geteilten Gerät anmeldet, sieht nie fremde Daten
      const db = (dbRef.current ??= openDatabase(me));
      await db.init();
      // Commands sofort senden (Standard bündelt 1 s): Zusagen sollen bei anderen in < 1 s erscheinen
      db.connect(new ClubforgeConnector(auth), { crudUploadThrottleMs: 0 });
      // Messhaken für die E2E-Latenzmessung (e2e/tests/13-latenz-kette.spec.ts); nur mit gesetztem Flag
      if (typeof window !== 'undefined' && (window as unknown as { __CF_DEBUG?: boolean }).__CF_DEBUG) (window as unknown as { __cfdb?: unknown }).__cfdb = db;
      setState({ status: 'ready', me, db });
    },
    [auth],
  );

  useEffect(() => {
    auth
      .restore()
      .then((t) => (t ? start(t.member_id) : setState({ status: 'anonymous' })))
      .catch(() => setState({ status: 'anonymous', reason: 'Server nicht erreichbar.' }));
  }, [auth, start]);

  const value: Session = {
    state,
    auth,
    async login() {
      const t = await auth.login();
      if (t) await start(t.member_id);
    },
    async logout() {
      await leavePush(auth).catch(() => undefined);
      await auth.logout().catch(() => undefined);
      await wipe();
    },
  };

  return (
    <SessionContext.Provider value={value}>
      {state.status === 'ready' ? (
        <PowerSyncContext.Provider value={state.db}>{children}</PowerSyncContext.Provider>
      ) : (
        children
      )}
    </SessionContext.Provider>
  );
}
