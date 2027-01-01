/**
 * Sitzung und lokale Datenbank eines Vereins. Pro Verein gibt es eine Sitzung (`SessionProvider` mit `key={host}`):
 * Beim Wechsel wird die Datenbank des bisherigen Vereins getrennt und geschlossen (nicht gelöscht), die des neuen
 * geöffnet. Beim Abmelden oder wenn der Server die Sitzung beendet (Austritt, Diebstahlverdacht), werden die lokalen
 * Daten dieses Vereins gelöscht (SPEC-v2 § 3.5).
 */
import { type AccessToken, ClubforgeConnector, clubApiBase, clubDbFilename, type ClubEntry, commitAnswers, diag, errorType, logOwner, type Msg, msg, pruneCommandResults, queueSent, renewConfirmation, settleAnswers, unsentCount, watchConfirmation, watchSettled, within, secondStepAsk, secondStepPending } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { PowerSyncContext } from '@powersync/react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';

import { createAuth } from './auth/auth';
import { type AuthClient, listenWrongMember } from './auth/types';
import { useClubs } from './clubs/context';
import { reopenAs } from './clubs/store';
import { SAME_ORIGIN } from './config';
import { connectOptions, openDatabase, watchTransport } from './db/powersync';
import { wipes } from './db/wipes';
import { watchSync } from './diagnostics';
import { forgetLost, noteLost, noteReportDropped, wasLost } from './lost';
import { leavePush } from './push';
import { claimShares, clearShares, keepSharesFor } from './share-inbox';
import { clearTempFiles } from './temp-files';

type State =
  | { status: 'loading' }
  | { status: 'anonymous'; reason?: Msg; lost?: boolean }
  /** App-Konto gelöscht, Bedenkzeit läuft: angemeldet, aber nur „Konto wiederherstellen?“, keine Datenbank offen. */
  /** Angemeldet, aber der zweite Schritt fehlt noch: bestätigen oder (Pflicht) einrichten */
  | { status: 'second'; me: string; step: 'verify' | 'setup' }
  | { status: 'deleting'; me: string; deleteAt: string; lost: boolean }
  /** App-Sperre: nur der Hinweis und „App-Konto löschen“. */
  | { status: 'blocked'; me: string; lost: boolean }
  | { status: 'ready'; me: string; db: AbstractPowerSyncDatabase };

interface Session {
  state: State;
  auth: AuthClient;
  /**
   * Die Sitzung gehört der Person, deren Daten offen sind (oder es gibt kein Netz, das etwas senden könnte). Vorher
   * wird nichts gesendet: Im selben Browser kann sich inzwischen jemand anderes angemeldet haben.
   */
  confirmed: boolean;
  /** Verein dieser Sitzung. */
  club: ClubEntry;
  /** Nach einer Anmeldung über `auth` (Login-Bildschirm): Sitzung mit diesem Mitglied öffnen. */
  signedIn(token: AccessToken): Promise<void>;
  /**
   * App-Konto löschen (nur online); meldet überall ab. `reason` sagt auf dem Login-Bildschirm, bis wann es zurückgeht.
   * Liegt noch Ungesendetes auf dem Gerät, geschieht nichts und die Zahl kommt zurück; `discard` löscht trotzdem.
   */
  deleteAccount(eraseMessages: boolean, reason: (deleteAt: string) => Msg, discard?: boolean): Promise<number>;
  /** Aus der Bedenkzeit zurück in die App. */
  restoreAccount(): Promise<void>;
  /**
   * Meldet nur diesen Verein ab; der Eintrag bleibt in der Liste. Abmelden löscht die lokalen Daten: Was noch nicht
   * gesendet ist, geht vorher raus. Klappt das nicht, bleibt die Sitzung und `unsent` fragt nach (`LogoutGuard`).
   */
  logout(discard?: boolean): Promise<void>;
  /** Abmelden wartet auf eine Entscheidung, weil Änderungen noch auf dem Gerät liegen. */
  unsent: boolean;
  /** Doch angemeldet bleiben. */
  stay(): void;
  /** Bis dahin soll die Person einen zweiten Schritt einrichten; sonst null */
  secondStepDue: string | null;
  /** Zweiter Schritt bestätigt oder eingerichtet: Stand neu holen und weiter */
  secondStepDone(): Promise<void>;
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

/** So lange warten Abmelden und Vereinswechsel höchstens auf das Senden. */
const SEND_WAIT_MS = 3000;
/** So lange warten Senden, Schließen (samt Löschen) und erneutes Öffnen höchstens auf eine Datenbank, die nicht antwortet. */
const DB_WAIT_MS = { send: SEND_WAIT_MS + 2000, close: 8000, open: 15_000 };

export function SessionProvider({ club, children }: { club: ClubEntry; children: ReactNode }) {
  const clubs = useClubs();
  const [state, setState] = useState<State>({ status: 'loading' });
  const dbRef = useRef<AbstractPowerSyncDatabase | null>(null);
  const fileRef = useRef<string | null>(null);
  const meRef = useRef<string | null>(null);
  /** Person, die dieser Tab zeigt, auch ohne offene Datenbank (Bedenkzeit, Sperre); null auf dem Login-Bildschirm. */
  const shownRef = useRef<string | null>(null);
  /** Person, bei der der zweite Schritt fehlt; ihre Daten liegen geschlossen auf dem Gerät. */
  const heldRef = useRef<string | null>(null);
  const adopting = useRef<{ me: string; run: Promise<void> } | null>(null);
  /** Die Seite lädt gleich neu: bis dahin nichts mehr öffnen, sonst stünde die neue Person kurz in der alten Ansicht. */
  const reloading = useRef(false);
  const [unsent, setUnsent] = useState(false);
  const [secondStepDue, setSecondStepDue] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const confirmedRef = useRef(false);
  const unwatchRef = useRef<() => void>(() => undefined);
  const checking = useRef(false);
  const leaving = useRef(false);
  const alive = useRef(true);
  // Stabil halten: Manifest-Updates sollen die Sitzung nicht neu starten
  const clubRef = useRef(club);
  clubRef.current = club;
  const clubsRef = useRef(clubs);
  clubsRef.current = clubs;

  // Gerade selbst gelöscht: Der Sync bemerkt das Ende der Sitzung auch, der Hinweis soll trotzdem der richtige sein
  const deletedRef = useRef<Msg | null>(null);

  /**
   * Trennt und schließt die Datenbank. `clear` löscht die lokalen Daten, `drop` ebenso und merkt sich, ob Ungesendetes
   * dabei war (nicht die Person, der Server hat die Sitzung beendet), `send` schickt vorher noch offene Antworten,
   * `keep` lässt alles liegen: Die Sitzung gehört jemand anderem, Ungesendetes wartet auf die nächste dieser Person.
   * Antwortet die Datenbank nicht, läuft das nach der Frist im Hintergrund weiter; was zu löschen ist, bleibt vorgemerkt.
   */
  const release = useCallback((how: 'clear' | 'drop' | 'send' | 'keep'): Promise<void> => {
    const db = dbRef.current;
    const file = fileRef.current;
    const me = meRef.current;
    const mine = confirmedRef.current;
    dbRef.current = null;
    confirmedRef.current = false;
    unwatchRef.current();
    if (!db || !file) return Promise.resolve();
    if (how === 'clear' || how === 'drop') {
      wipes.mark(file); // gleich, auch falls die App jetzt endet
      clearTempFiles();
    }
    // Synchron eintragen: ein sofort folgendes Öffnen derselben Datei sieht den Eintrag
    const done = (async () => {
      if (how === 'drop' && me && (await unsentCount(db).catch(() => 0))) noteLost(me);
      if (how === 'clear' || how === 'drop') await wipes.clear(file, db);
      // Eine Antwort mit offenem „Rückgängig“ noch übernehmen und senden; ohne Netz geht sie beim nächsten Öffnen raus
      else if (how === 'send' && me && mine) await settleAnswers(db, me, SEND_WAIT_MS);
      await db.close().catch(() => undefined);
    })().finally(() => {
      if (closing.get(file) === done) closing.delete(file);
    });
    closing.set(file, done);
    return within(done.then(() => true), DB_WAIT_MS.close, false).then((closed) => {
      if (!closed && alive.current) diag.log('db.failed', { error: 'TimeoutError' });
    });
  }, []);

  const wipe = useCallback(
    async (reason?: Msg, how: 'clear' | 'keep' | 'drop' = 'clear') => {
      // Das nächste Mitglied auf diesem Gerät soll weder Protokoll noch Absturz erben
      if (alive.current) {
        diag.setOwner(null);
        diag.log(reason ? 'auth.ended' : 'auth.logout');
      } // sonst ist schon ein anderer Verein offen, dem das Protokoll jetzt gehört
      if (how === 'clear') void clearShares(); // selbst abgemeldet; endet die Sitzung von allein, geht es nach der Anmeldung weiter
      const held = heldRef.current;
      const who = held ?? meRef.current;
      if (how !== 'clear' && who) keepSharesFor(who);
      await release(how);
      heldRef.current = null;
      if (held && how !== 'keep') await clearFor(held); // ihre Daten lagen geschlossen da, bis der zweite Schritt bestätigt ist
      setUnsent(false); // sonst bekäme die nächste Person die Rückfrage und löschte mit ihr das eigene Ungesendete
      clubsRef.current.rememberMember(clubRef.current.host, null);
      shownRef.current = null;
      setState({ status: 'anonymous', reason: deletedRef.current ?? reason, lost: how === 'drop' && !!who && wasLost(who) });
    },
    [release],
  );

  /** App-Konto gelöscht oder gesperrt: lokale Daten weg, nur Rückfrage bzw. Hinweis zeigen. False: normale Sitzung. */
  const hold = useCallback(
    async (token: AccessToken): Promise<boolean> => {
      const step = secondStepPending(token);
      if (alive.current) setSecondStepDue(secondStepAsk(token));
      // Bestätigt wird auch vor „Konto wiederherstellen“ und dem Hinweis auf die Sperre
      if (step && (step === 'verify' || !(token.account_delete_at || token.account_blocked))) {
        const me = token.member_id;
        if (alive.current) diag.setOwner(null);
        setConfirmed(false);
        setUnsent(false);
        if (meRef.current) keepSharesFor(meRef.current);
        await release('keep'); // danach geht es mit denselben Daten weiter
        // Gemerkt bleibt die Person nur, wenn hier Daten von ihr liegen: Der nächste Start räumt sie dann auf, falls die Sitzung endet
        if (meRef.current !== me) clubsRef.current.rememberMember(clubRef.current.host, null);
        heldRef.current = me;
        if (alive.current) {
          shownRef.current = me;
          setState({ status: 'second', me, step });
        }
        return true;
      }
      if (!token.account_delete_at && !token.account_blocked) return false;
      if (alive.current) diag.setOwner(null); // wie in `wipe`; beim Wiederherstellen setzt `start` die Person neu
      setConfirmed(false);
      setUnsent(false);
      // Offen sind vielleicht die Daten einer anderen Person (im selben Browser angemeldet): deren Ungesendetes bleibt
      if (meRef.current) keepSharesFor(meRef.current);
      await release(token.member_id === meRef.current ? 'drop' : 'keep');
      if (heldRef.current === token.member_id) await clearFor(token.member_id);
      heldRef.current = null;
      clubsRef.current.rememberMember(clubRef.current.host, null);
      if (alive.current) {
        const me = token.member_id;
        shownRef.current = me;
        const [status, deleteAt] = [token.account_delete_at ? ('deleting' as const) : ('blocked' as const), token.account_delete_at];
        const lost = wasLost(me);
        forgetLost(me); // einmal anzeigen; eine erneute Prüfung derselben Sitzung nimmt den Satz nicht weg
        setState((s) => {
          const keep = lost || (s.status === status && s.me === me && s.lost);
          return deleteAt ? { status: 'deleting', me, deleteAt, lost: keep } : { status: 'blocked', me, lost: keep };
        });
      }
      return true;
    },
    [release],
  );

  /** Was in der geschlossenen Datei einer Person noch auf das Senden wartet. */
  const unsentIn = async (member: string): Promise<number> => {
    const file = clubDbFilename(clubRef.current, member);
    await closing.get(file);
    const db = openDatabase(file);
    try {
      await db.init();
      return await unsentCount(db);
    } finally {
      await db.close();
    }
  };

  /** Lokale Daten einer Person löschen, die hier nicht offen ist. */
  const clearFor = async (member: string) => {
    const file = clubDbFilename(clubRef.current, member);
    await closing.get(file);
    if (fileRef.current === file && dbRef.current) return; // inzwischen wieder angemeldet
    wipes.mark(file);
    await wipes.resume(file, async (db) => {
      if (await unsentCount(db)) noteLost(member);
    });
  };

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
      // Der Server hat die Sitzung des Cookies beendet. Zeigt dieser Tab noch jemand anderen, bleibt dessen Ungesendetes
      const [me, ended] = [dbRef.current && meRef.current, authRef.current?.lastMember()];
      const other = me && ended && ended !== me ? ended : null;
      void wipe(msg('auth.login.sessionEnded'), other ? 'keep' : 'drop').then(() => (other ? clearFor(other) : undefined));
    },
    () => shownRef.current,
  );
  const auth = authRef.current;

  const switchRef = useRef<() => void>(() => undefined);
  /** Verbinden, sobald die Sitzung zur offenen Datenbank gehört. */
  const confirm = useCallback(() => {
    const [db, me] = [dbRef.current, meRef.current];
    if (!db || !me || confirmedRef.current) return;
    confirmedRef.current = true;
    // Commands sofort senden (Standard bündelt 1 s): Zusagen sollen bei anderen in < 1 s erscheinen
    const connector = new ClubforgeConnector(auth, me, () => switchRef.current());
    // `connect` ersetzt eine bestehende Verbindung, auch die gemeinsame mehrerer Tabs; `disconnect` träfe auch die anderen
    const connect = async () => {
      await renewConfirmation(db);
      if (dbRef.current === db) await db.connect(connector, { crudUploadThrottleMs: 0, ...connectOptions() });
    };
    void connect();
    const unwatch = [
      watchConfirmation(db, () => {
        diag.log('sync.renewed');
        void connect();
      }),
      watchTransport(
        db,
        async () => (await auth.getToken())?.endpoint,
        () => {
          diag.log('sync.fallback_http');
          void connect();
        },
      ),
    ];
    unwatchRef.current = () => unwatch.forEach((stop) => stop());
    setConfirmed(true);
  }, [auth]);

  const start = useCallback(
    async (me: string) => {
      // Vor dem ersten Eintrag dieser Sitzung: Protokoll einer anderen Person oder eines anderen Vereins löschen
      diag.setOwner(logOwner(clubRef.current.host, me));
      await claimShares(me, meRef.current);
      // Eine Datei pro Verein und Mitglied: Wer sich auf einem geteilten Gerät anmeldet, sieht nie fremde Daten
      const file = clubDbFilename(clubRef.current, me);
      // Eine eben geschlossene Sitzung derselben Datei zuerst fertig schließen, dann löschen, was vom Abmelden übrig ist
      const free = await within(Promise.resolve(closing.get(file)).then(() => wipes.resume(file)), DB_WAIT_MS.open, false);
      if (!alive.current) return; // währenddessen gewechselt
      if (!free) {
        // Nicht trotzdem öffnen: Das alte Löschen könnte noch kommen und träfe dann die neuen Daten
        diag.log('db.failed', { error: 'TimeoutError' });
        setState({ status: 'anonymous', reason: msg('auth.login.dataBusy') });
        return;
      }
      if (dbRef.current === null) {
        fileRef.current = file;
        meRef.current = me;
        dbRef.current = openDatabase(file);
      }
      shownRef.current = me;
      heldRef.current = null;
      forgetLost(me);
      const db = dbRef.current;
      const began = Date.now();
      await db.init();
      diag.log('db.opened', { ms: Date.now() - began });
      if (dbRef.current !== db) return; // währenddessen abgemeldet oder gewechselt
      await pruneCommandResults(db).catch(() => undefined);
      watchSync(db);
      watchSettled(db);
      // Messhaken für die E2E-Latenzmessung (e2e/tests/13-latenz-kette.spec.ts); nur mit gesetztem Flag
      if (typeof window !== 'undefined' && (window as unknown as { __CF_DEBUG?: boolean }).__CF_DEBUG) (window as unknown as { __cfdb?: unknown }).__cfdb = db;
      setState({ status: 'ready', me, db });
      clubsRef.current.rememberMember(clubRef.current.host, me);
    },
    [],
  );

  /**
   * Die Sitzung gehört `me`: Daten einer anderen Person schließen, ohne etwas davon zu senden, und die eigenen öffnen.
   * War schon jemand offen, beginnt die Seite neu (`reopenAs`): Sonst blieben Suchtreffer und getippter Text stehen.
   */
  const adopt = useCallback(
    (me: string, how: 'clear' | 'keep' = 'keep'): Promise<void> => {
      if (reloading.current) return new Promise(() => undefined);
      // Start, Connector und REST-Aufrufe bemerken denselben Wechsel; zweimal öffnete B noch in der alten Ansicht
      if (adopting.current?.me === me) return adopting.current.run;
      const run = (async () => {
        const open = !!dbRef.current;
        if (open) noteReportDropped(me);
        await claimShares(me, meRef.current);
        setConfirmed(false);
        setUnsent(false);
        await release(how);
        if (open) {
          if (reopenAs(me)) {
            reloading.current = true;
            return;
          }
          setState({ status: 'loading' }); // baut die Ansicht neu auf, verliert aber die Adresse
        }
        await start(me);
        confirm();
      })().finally(() => {
        if (adopting.current?.run === run) adopting.current = null;
      });
      adopting.current = { me, run };
      return run;
    },
    [release, start, confirm],
  );

  // Der Connector meldet eine fremde Sitzung (Anmeldung in einem anderen Tab) oder ein gelöschtes App-Konto: neu fragen
  switchRef.current = () => {
    if (checking.current || reloading.current || !alive.current) return;
    checking.current = true;
    void auth
      .restore()
      .then(async (t) => {
        // Gezeigt wird vielleicht nur die Rückfrage einer anderen Person als der zuletzt geöffneten
        if (t && alive.current && !(await hold(t)) && t.member_id !== (shownRef.current ?? meRef.current)) await adopt(t.member_id);
      })
      .catch(() => undefined)
      .finally(() => {
        checking.current = false;
      });
  };

  useEffect(() => listenWrongMember(() => switchRef.current()), []);

  useEffect(() => {
    let cancelled = false;
    alive.current = true;
    const known = clubRef.current.member_id;
    void (async () => {
      // Mitglied bekannt: lokale Daten sofort zeigen, die Anmeldung prüft sich im Hintergrund (auch offline)
      if (known) await start(known);
      else diag.setOwner(null);
      const token = await auth.restore().catch((e: unknown) => (known ? undefined : Promise.reject(e)));
      if (cancelled) return;
      if (token === undefined) return confirm(); // Netzfehler mit lokalen Daten: weiter offline
      if (!token) {
        // Keine Sitzung (mehr): Waren lokale Daten einer Person offen, gehören sie niemandem mehr und werden gelöscht
        // (nativ hat `wipe` das bei beendeter Sitzung schon getan; im Web fehlt dann z. B. nur das Cookie)
        diag.setOwner(null);
        if (known) keepSharesFor(known);
        await release(known && (auth.lastMember() ?? known) === known ? 'drop' : 'keep');
        const lost = !!known && wasLost(known);
        shownRef.current = null;
        if (known) {
          endPush();
          clubsRef.current.rememberMember(clubRef.current.host, null);
        }
        setState((s) => (s.status === 'anonymous' ? s : { status: 'anonymous', lost }));
      } else if (await hold(token)) return;
      else if (token.member_id !== known) await adopt(token.member_id);
      else confirm();
    })().catch((e: unknown) => {
      diag.log('db.failed', { error: errorType(e) });
      if (!cancelled) setState({ status: 'anonymous', reason: msg('auth.login.serverDown') });
    });
    return () => {
      cancelled = true;
      alive.current = false;
      void release('send'); // Wechsel oder Ende: Daten bleiben auf dem Gerät
    };
  }, [auth, start, release, hold, endPush, adopt, confirm]);

  /** Offene Antworten übernehmen und alles senden, solange die Sitzung noch gilt. */
  const sendAll = async () => {
    const db = dbRef.current;
    if (!db || !meRef.current) return true;
    const me = meRef.current;
    return within(commitAnswers(db, me).then(() => queueSent(db, SEND_WAIT_MS)), DB_WAIT_MS.send, false);
  };

  const value: Session = {
    state,
    auth,
    confirmed,
    club,
    async signedIn(t) {
      if (state.status === 'ready' && state.me === t.member_id && !secondStepPending(t)) return;
      deletedRef.current = null;
      if (!(await hold(t))) await adopt(t.member_id);
    },
    async deleteAccount(eraseMessages, reason, discard = false) {
      const db = dbRef.current;
      if (db && !discard && !(await sendAll().catch(() => false))) {
        if (dbRef.current !== db) return 0; // inzwischen gehört der Tab jemand anderem
        return Math.max(1, await within(unsentCount(db), DB_WAIT_MS.send, 1).catch(() => 1));
      }
      if (dbRef.current !== db) return 0;
      const r = await auth.apiSend<{ delete_at: string }>('POST', '/api/v1/me/app-deletion', { erase_messages: eraseMessages });
      deletedRef.current = reason(r.delete_at);
      if ('me' in state) forgetLost(state.me);
      // Die Sitzung ist auf dem Server schon beendet; hier noch Push-Abo und Token des Geräts
      await leavePush(auth, club.host).catch(() => undefined);
      await auth.logout('me' in state ? state.me : undefined).catch(() => undefined);
      await wipe();
      return 0;
    },
    async restoreAccount() {
      if (state.status !== 'deleting') return;
      await auth.apiSend('POST', '/api/v1/me/app-deletion/restore');
      // Neues Token: Das alte trägt noch das Löschdatum und führte gleich wieder hierher
      const t = await auth.restore();
      if (!t) return wipe(msg('auth.login.sessionEnded'));
      if (!(await hold(t))) await adopt(t.member_id);
    },
    secondStepDue,
    async secondStepDone() {
      const t = await auth.restore();
      if (!t) return wipe(msg('auth.login.sessionEnded'));
      if (!(await hold(t)) && !(dbRef.current && meRef.current === t.member_id)) await adopt(t.member_id);
    },
    unsent,
    stay: () => setUnsent(false),
    async logout(discard = false) {
      if (leaving.current) return;
      leaving.current = true;
      try {
        // Es gilt nur für die Person, die getippt hat: Im selben Browser kann sich inzwischen jemand anderes angemeldet haben
        const db = dbRef.current;
        const who = 'me' in state ? state.me : undefined;
        // Vor dem zweiten Schritt lässt sich nichts senden: gleich fragen
        const waiting = state.status === 'second' && !discard && (await unsentIn(state.me).catch(() => 1)) > 0;
        const done = discard || (!waiting && (await sendAll().catch(() => false)));
        if (dbRef.current !== db) return;
        const t = await auth.getToken().catch(() => null);
        if (dbRef.current !== db) return;
        if (t && who && t.member_id !== who) {
          if (await hold(t)) return;
          return await adopt(t.member_id, done ? 'clear' : 'keep');
        }
        if (!done) return setUnsent(true);
        setUnsent(false);
        await leavePush(auth, club.host).catch(() => undefined);
        await auth.logout(who).catch(() => undefined);
        if (dbRef.current === db) await wipe();
      } finally {
        leaving.current = false;
      }
    },
    async removeClub() {
      await sendAll().catch(() => false); // dass Ungesendetes verloren geht, sagt die Rückfrage vorher
      await leavePush(auth, club.host).catch(() => undefined);
      await auth.logout('me' in state ? state.me : undefined).catch(() => undefined);
      diag.setOwner(null);
      void clearShares();
      await release('clear');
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
