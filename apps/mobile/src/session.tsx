/**
 * Sitzung und lokale Datenbank eines Vereins. Pro Verein gibt es eine Sitzung (`SessionProvider` mit `key={host}`):
 * Beim Wechsel wird die Datenbank des bisherigen Vereins getrennt und geschlossen (nicht gelöscht), die des neuen
 * geöffnet. Beim Abmelden oder wenn der Server die Sitzung beendet (Austritt, Diebstahlverdacht), werden die lokalen
 * Daten dieses Vereins gelöscht (SPEC-v2 § 3.5).
 */
import { type AccessToken, ClubforgeConnector, clubApiBase, clubDbFilename, type ClubEntry, diag, errorType, logOwner, type Msg, msg, pruneCommandResults } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { PowerSyncContext } from '@powersync/react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';

import { createAuth } from './auth/auth';
import type { AuthClient } from './auth/types';
import { useClubs } from './clubs/context';
import { SAME_ORIGIN } from './config';
import { openDatabase } from './db/powersync';
import { watchSync } from './diagnostics';
import { leavePush } from './push';

type State =
  | { status: 'loading' }
  | { status: 'anonymous'; reason?: Msg }
  /** App-Konto gelöscht, Bedenkzeit läuft: angemeldet, aber nur „Konto wiederherstellen?“, keine Datenbank offen. */
  | { status: 'deleting'; me: string; deleteAt: string }
  /** App-Sperre: nur der Hinweis und „App-Konto löschen“. */
  | { status: 'blocked'; me: string }
  | { status: 'ready'; me: string; db: AbstractPowerSyncDatabase };

interface Session {
  state: State;
  auth: AuthClient;
  /** Verein dieser Sitzung. */
  club: ClubEntry;
  /** Nach einer Anmeldung über `auth` (Login-Bildschirm): Sitzung mit diesem Mitglied öffnen. */
  signedIn(token: AccessToken): Promise<void>;
  /** App-Konto löschen (nur online); meldet überall ab. `reason` sagt auf dem Login-Bildschirm, bis wann es zurückgeht. */
  deleteAccount(eraseMessages: boolean, reason: (deleteAt: string) => Msg): Promise<void>;
  /** Aus der Bedenkzeit zurück in die App. */
  restoreAccount(): Promise<void>;
  /** Meldet nur diesen Verein ab; der Eintrag bleibt in der Liste. */
  logout(): Promise<void>;
  /** Abmelden, lokale Daten löschen und den Verein aus der Liste nehmen. */
  removeClub(): Promise<void>;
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

/**
 * Dateien, die gerade geschlossen werden: Wer dieselbe Datei erneut öffnen will (schneller Wechsel A→B→A),
 * wartet vorher darauf.
 */
const closing = new Map<string, Promise<void>>();

export function SessionProvider({ club, children }: { club: ClubEntry; children: ReactNode }) {
  const clubs = useClubs();
  const [state, setState] = useState<State>({ status: 'loading' });
  const dbRef = useRef<AbstractPowerSyncDatabase | null>(null);
  const fileRef = useRef<string | null>(null);
  const alive = useRef(true);
  // Stabil halten: Manifest-Updates sollen die Sitzung nicht neu starten
  const clubRef = useRef(club);
  clubRef.current = club;
  const clubsRef = useRef(clubs);
  clubsRef.current = clubs;

  // Gerade selbst gelöscht: Der Sync bemerkt das Ende der Sitzung auch, der Hinweis soll trotzdem der richtige sein
  const deletedRef = useRef<Msg | null>(null);

  /** Trennt und schließt die Datenbank; `clear` löscht zusätzlich die lokalen Daten. */
  const release = useCallback((clear: boolean): Promise<void> => {
    const db = dbRef.current;
    const file = fileRef.current;
    dbRef.current = null;
    if (!db || !file) return Promise.resolve();
    // Synchron eintragen: ein sofort folgendes Öffnen derselben Datei sieht den Eintrag
    const done = (async () => {
      if (clear) await db.disconnectAndClear().catch(() => undefined);
      await db.close().catch(() => undefined);
    })().finally(() => {
      if (closing.get(file) === done) closing.delete(file);
    });
    closing.set(file, done);
    return done;
  }, []);

  const wipe = useCallback(
    async (reason?: Msg) => {
      // Das nächste Mitglied auf diesem Gerät soll weder Protokoll noch Absturz erben
      if (alive.current) {
        diag.setOwner(null);
        diag.log(reason ? 'auth.ended' : 'auth.logout');
      } // sonst ist schon ein anderer Verein offen, dem das Protokoll jetzt gehört
      await release(true);
      clubsRef.current.rememberMember(clubRef.current.host, null);
      setState({ status: 'anonymous', reason: deletedRef.current ?? reason });
    },
    [release],
  );

  /** App-Konto gelöscht oder gesperrt: lokale Daten weg, nur Rückfrage bzw. Hinweis zeigen. False: normale Sitzung. */
  const hold = useCallback(
    async (token: AccessToken): Promise<boolean> => {
      if (!token.account_delete_at && !token.account_blocked) return false;
      if (alive.current) diag.setOwner(null); // wie in `wipe`; beim Wiederherstellen setzt `start` die Person neu
      await release(true);
      clubsRef.current.rememberMember(clubRef.current.host, null);
      if (alive.current) {
        const me = token.member_id;
        setState(token.account_delete_at ? { status: 'deleting', me, deleteAt: token.account_delete_at } : { status: 'blocked', me });
      }
      return true;
    },
    [release],
  );

  const authRef = useRef<AuthClient | null>(null);
  // Sonst zeigt das Gerät weiter Inhalte, obwohl niemand angemeldet ist. Der Host gehört zu dieser Sitzung: Bis das
  // Ende ankommt, kann längst ein anderer Verein offen sein
  const endPush = useCallback(() => {
    if (authRef.current) void leavePush(authRef.current, clubRef.current.host).catch(() => undefined);
  }, []);
  authRef.current ??= createAuth(
    { host: club.host, apiBase: SAME_ORIGIN ? '' : clubApiBase(club), manifest: club.manifest },
    () => {
      endPush();
      void wipe(msg('auth.login.sessionEnded'));
    },
  );
  const auth = authRef.current;

  const start = useCallback(
    async (me: string) => {
      // Vor dem ersten Eintrag dieser Sitzung: Protokoll einer anderen Person oder eines anderen Vereins löschen
      diag.setOwner(logOwner(clubRef.current.host, me));
      // Eine Datei pro Verein und Mitglied: Wer sich auf einem geteilten Gerät anmeldet, sieht nie fremde Daten
      const file = clubDbFilename(clubRef.current, me);
      await closing.get(file); // eine eben geschlossene Sitzung derselben Datei zuerst fertig schließen
      if (!alive.current) return; // währenddessen gewechselt
      if (dbRef.current === null) {
        fileRef.current = file;
        dbRef.current = openDatabase(file);
      }
      const db = dbRef.current;
      const began = Date.now();
      await db.init();
      diag.log('db.opened', { ms: Date.now() - began });
      if (dbRef.current !== db) return; // währenddessen abgemeldet oder gewechselt
      await pruneCommandResults(db).catch(() => undefined);
      // Commands sofort senden (Standard bündelt 1 s): Zusagen sollen bei anderen in < 1 s erscheinen
      watchSync(db);
      db.connect(new ClubforgeConnector(auth), { crudUploadThrottleMs: 0 });
      // Messhaken für die E2E-Latenzmessung (e2e/tests/13-latenz-kette.spec.ts); nur mit gesetztem Flag
      if (typeof window !== 'undefined' && (window as unknown as { __CF_DEBUG?: boolean }).__CF_DEBUG) (window as unknown as { __cfdb?: unknown }).__cfdb = db;
      setState({ status: 'ready', me, db });
      clubsRef.current.rememberMember(clubRef.current.host, me);
    },
    [auth],
  );

  useEffect(() => {
    let cancelled = false;
    alive.current = true;
    const known = clubRef.current.member_id;
    void (async () => {
      // Mitglied bekannt: lokale Daten sofort zeigen, die Anmeldung prüft sich im Hintergrund (auch offline)
      if (known) await start(known);
      else diag.setOwner(null);
      const token = await auth.restore().catch((e: unknown) => (known ? undefined : Promise.reject(e)));
      if (cancelled || token === undefined) return; // Netzfehler mit lokalen Daten: weiter offline
      if (!token) {
        // Keine Sitzung (mehr): Waren lokale Daten einer Person offen, gehören sie niemandem mehr und werden gelöscht
        // (nativ hat `wipe` das bei beendeter Sitzung schon getan; im Web fehlt dann z. B. nur das Cookie)
        diag.setOwner(null);
        await release(!!known);
        if (known) {
          endPush();
          clubsRef.current.rememberMember(clubRef.current.host, null);
        }
        setState((s) => (s.status === 'anonymous' ? s : { status: 'anonymous' }));
      } else if (await hold(token)) {
        return;
      } else if (token.member_id !== known) {
        await release(false);
        await start(token.member_id);
      }
    })().catch((e: unknown) => {
      diag.log('db.failed', { error: errorType(e) });
      if (!cancelled) setState({ status: 'anonymous', reason: msg('auth.login.serverDown') });
    });
    return () => {
      cancelled = true;
      alive.current = false;
      void release(false); // Wechsel oder Ende: Daten bleiben auf dem Gerät
    };
  }, [auth, start, release, hold, endPush]);

  const value: Session = {
    state,
    auth,
    club,
    async signedIn(t) {
      if (state.status === 'ready' && state.me === t.member_id) return;
      deletedRef.current = null;
      if (await hold(t)) return;
      await release(false);
      await start(t.member_id);
    },
    async deleteAccount(eraseMessages, reason) {
      const r = await auth.apiSend<{ delete_at: string }>('POST', '/api/v1/me/app-deletion', { erase_messages: eraseMessages });
      deletedRef.current = reason(r.delete_at);
      // Die Sitzung ist auf dem Server schon beendet; hier noch Push-Abo und Token des Geräts
      await leavePush(auth, club.host).catch(() => undefined);
      await auth.logout().catch(() => undefined);
      await wipe();
    },
    async restoreAccount() {
      if (state.status !== 'deleting') return;
      const r = await auth.apiSend<{ blocked?: boolean }>('POST', '/api/v1/me/app-deletion/restore');
      if (r.blocked) setState({ status: 'blocked', me: state.me });
      else await start(state.me);
    },
    async logout() {
      await leavePush(auth, club.host).catch(() => undefined);
      await auth.logout().catch(() => undefined);
      await wipe();
    },
    async removeClub() {
      await leavePush(auth, club.host).catch(() => undefined);
      await auth.logout().catch(() => undefined);
      diag.setOwner(null);
      await release(true);
      await clubs.remove(club.host);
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
