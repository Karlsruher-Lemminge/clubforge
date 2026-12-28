/**
 * PowerSync-Connector (SPEC-v2 § 2.5): holt Access-Tokens und schickt Commands aus der Upload-Queue.
 * Plattformunabhängig; die Anmeldung (Cookie im Web, Refresh-Token in der App) steckt im AuthProvider.
 */
import type {
  AbstractPowerSyncDatabase,
  PowerSyncBackendConnector,
  PowerSyncCredentials,
} from '@powersync/common';

import { answerAbout } from './answer-notice';
import type { HeldAnswer } from './commands';
import { diag } from './diag-log';

export interface AccessToken {
  token: string;
  expires_at: number;
  member_id: string;
  endpoint: string;
  /** App-Konto gelöscht: Tag der endgültigen Löschung. Die Sitzung taugt dann nur zum Wiederherstellen (Migration 0050). */
  account_delete_at?: string | null;
  /** App-Sperre: Die Sitzung taugt nur dazu, das App-Konto zu löschen. */
  account_blocked?: boolean;
  /**
   * Zweiter Schritt beim Anmelden (Migration 0113): `verify` = noch bestätigen, `setup` = Pflicht und noch keiner da; bis
   * dahin taugt die Sitzung nur dafür. `ask` bittet nur darum, spätestens `second_factor_due` ist er Pflicht.
   */
  second_factor?: 'verify' | 'setup' | 'ask' | null;
  second_factor_due?: string | null;
}

/** Erst der zweite Schritt, dann die App */
export const secondStepPending = (t: Pick<AccessToken, 'second_factor'>): 'verify' | 'setup' | null =>
  t.second_factor === 'verify' || t.second_factor === 'setup' ? t.second_factor : null;

const ASK_WITHIN_MS = 7 * 86_400_000;
/** Bis wann die App darum bittet; liegt der Tag weit weg (Testverein), fragt sie noch nicht. */
export const secondStepAsk = (t: Pick<AccessToken, 'second_factor' | 'second_factor_due'>, now = Date.now()): string | null =>
  t.second_factor === 'ask' && t.second_factor_due && Date.parse(t.second_factor_due) - now <= ASK_WITHIN_MS + 60_000 ? t.second_factor_due : null;
/** Ganze Tage bis dahin, mindestens einer */
export const secondStepDaysLeft = (due: string, now = Date.now()): number => Math.max(1, Math.ceil((Date.parse(due) - now) / 86_400_000));

export interface AuthProvider {
  /** Access-Token oder null, wenn keine Sitzung besteht. Wirft bei Netzfehlern. */
  getToken(): Promise<AccessToken | null>;
  /**
   * Header für Commands (Bearer in der App, CSRF-Header im Web). `member` ist die Person, der die Daten auf dem Gerät
   * gehören: Das Web nennt sie dem Server, App und Desktop vergleichen selbst mit ihrem Token (`ownHeaders`).
   */
  headers(member?: string): Promise<Record<string, string>>;
  apiBase: string;
  /** Sitzung serverseitig beendet (z. B. Austritt): App löscht lokale Daten (SPEC-v2 § 3.5). */
  onSessionRevoked(): void;
}

/** Die Sitzung gehört inzwischen einer anderen Person als die Daten auf dem Gerät. */
export const WRONG_MEMBER = 'wrong_member';
export class WrongMemberError extends Error {
  constructor() {
    super(WRONG_MEMBER);
    this.name = 'WrongMemberError';
  }
}

/** Bearer-Header; wirft, wenn das Token einer anderen Person gehört als die Daten, aus denen gesendet wird. */
export function ownHeaders(t: AccessToken | null, member?: string): Record<string, string> {
  if (t && member && t.member_id !== member) throw new WrongMemberError();
  return t ? { Authorization: `Bearer ${t.token}` } : {};
}

/** 403 der Sitzung selbst: App-Konto gelöscht (Bedenkzeit) oder gesperrt. 409 mit demselben Code meint eine andere Person. */
const HELD = new Set(['app_deletion_pending', 'app_blocked', 'second_factor_required', 'second_factor_setup']);
/** Der Command gehört nicht in diese Sitzung: er bleibt liegen, und die App prüft, wem sie gehört und was sie noch darf. */
const recheck = (status: number, code: string | null | undefined) => code === WRONG_MEMBER || (status === 403 && !!code && HELD.has(code));

/** Server nicht da (Wartung, Neustart): zusätzlich wachsende Pause, damit die Geräte ihn nicht im Takt bestürmen */
const DOWN = new Set([502, 503, 504]);
/** Vorübergehende Fehler: Command bleibt in der Queue, PowerSync versucht es später erneut. */
const RETRY = new Set([401, 408, 425, 429]);
/** 429 mit diesen Codes ist eine fachliche Ablehnung, die Warten in der Queue nicht löst (Tageslimit). */
const FINAL_429 = new Set(['report_limit']);

/**
 * Wie oft ein Command mit Serverfehler (500 und andere 5xx außer 502–504) versucht wird. Danach gilt er als abgelehnt
 * (`server_error`): Ein Command, an dem der Server reproduzierbar scheitert, hielte sonst alle späteren in der Queue fest.
 */
export const MAX_SERVER_ERRORS = 8;
/** Code im Ergebnis, wenn ein Command nach `MAX_SERVER_ERRORS` Serverfehlern aufgegeben wird. */
export const SERVER_ERROR = 'server_error';

/**
 * Command später wiederholen (true) oder als Ergebnis abschließen (false, auch bei Ablehnung). `failures` zählt die
 * bisherigen Serverfehler desselben Commands.
 */
export function shouldRetry(status: number, code: string | null | undefined, failures = 0): boolean {
  if (recheck(status, code)) return true; // geht mit der nächsten Sitzung der Person raus, deren Daten hier liegen
  if (status >= 500) return DOWN.has(status) || failures < MAX_SERVER_ERRORS;
  if (status === 429 && code && FINAL_429.has(code)) return false;
  return RETRY.has(status);
}
const MAX_PAUSE_MS = 60_000;

/** So lange wartet eine Anfrage auf ihre Antwort. Browser kennen keine Grenze, die Verbindung stirbt aber oft still (Netzwechsel, Schlaf). */
export const REQUEST_TIMEOUT_MS = 60_000;

/** Bricht `run` nach `REQUEST_TIMEOUT_MS` über das Signal ab und wirft dann, auch wenn `run` den Abbruch selbst abfängt. */
export async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const out = await run(ctl.signal);
    if (ctl.signal.aborted) throw new Error('timeout');
    return out;
  } finally {
    clearTimeout(timer);
  }
}

/** Höchstens so viele Zeichen gehen mit `keepalive` (der Browser erlaubt 64 KB, ein Zeichen braucht bis zu 3 Byte). */
const KEEPALIVE_MAX = 20_000;
/** Web: Wird die Seite verborgen, folgt oft das Schließen; mit `keepalive` kommt der Command trotzdem an. */
const outlivesPage = (payload: string) =>
  (globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === 'hidden' && payload.length <= KEEPALIVE_MAX;

/**
 * Web, Seite wird geschlossen: gehaltene Antworten sofort senden. Der Browser beendet die Datenbank, bevor daraus ein
 * Command in der Warteschlange würde; nur eine Anfrage mit `keepalive` überlebt. Die Zeilen bleiben stehen und gehen beim
 * nächsten Start mit demselben Schlüssel noch einmal raus, der Server führt sie nur einmal aus.
 */
export async function sendHeld(auth: AuthProvider, me: string, held: readonly HeldAnswer[]): Promise<void> {
  const send = held.filter((h) => h.command_id);
  if (!send.length) return;
  const headers = await auth.headers(me);
  await Promise.allSettled(
    send.map((h) =>
      fetch(`${auth.apiBase}/api/v1/commands/commitment.set`, {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': h.command_id!, ...headers },
        body: JSON.stringify({ occurrence_id: h.id, status: h.status }),
      }),
    ),
  );
}

/** Vom Wortfilter abgelehnte Nachricht: Text und Unterhaltung, damit er offline nicht verloren geht; sonst null. */
export function rejectedDraft(name: string, code: string | null, payload: string): { conversation_id: string; body: string } | null {
  if (name !== 'message.send' || code !== 'blocked_word') return null;
  const p = JSON.parse(payload) as { conversation_id?: string; body?: string };
  return p.conversation_id && p.body ? { conversation_id: p.conversation_id, body: p.body } : null;
}

export class ClubforgeConnector implements PowerSyncBackendConnector {
  /** Fehlversuche in Folge, solange der Server nicht antwortet (502/503/504) */
  private down = 0;
  /** Serverfehler je Command (Idempotency-Key); nur im Speicher, ein Neustart der App versucht es erneut */
  private failures = new Map<string, number>();

  /**
   * `me`: Person, der die lokale Datenbank gehört; `onRecheck` prüft die Sitzung neu: Sie gehört jemand anderem, oder das
   * App-Konto ist gelöscht oder gesperrt.
   */
  constructor(
    private readonly auth: AuthProvider,
    private readonly me: string,
    private readonly onRecheck: () => void = () => undefined,
  ) {}

  /** Pause vor dem nächsten Versuch: 2, 4, 8 … s bis 60 s, mindestens `Retry-After` (Caddy während der Wartung). */
  private async pause(retryAfter: string | null): Promise<void> {
    this.down += 1;
    const ms = Math.max(Math.min(MAX_PAUSE_MS, 1000 * 2 ** Math.min(this.down, 6)), Math.min(MAX_PAUSE_MS, Number(retryAfter) * 1000 || 0));
    await new Promise((r) => setTimeout(r, ms));
  }

  async fetchCredentials(): Promise<PowerSyncCredentials | null> {
    const t = await this.auth.getToken();
    if (!t) return null;
    if (t.member_id !== this.me) {
      // Sonst kämen die Daten der anderen Person in diese Datenbank
      this.onRecheck();
      throw new WrongMemberError();
    }
    if (t.account_delete_at || t.account_blocked || secondStepPending(t)) {
      this.onRecheck(); // der Sync lieferte nichts mehr und leerte die Datenbank, die App soll nachfragen
      return null;
    }
    return { endpoint: t.endpoint, token: t.token, expiresAt: new Date(t.expires_at * 1000) };
  }

  async uploadData(db: AbstractPowerSyncDatabase): Promise<void> {
    // Transaktionsweise in Reihenfolge; optimistische Zeilenänderungen werden nicht gesendet
    for (;;) {
      const tx = await db.getNextCrudTransaction();
      if (!tx) return;
      for (const op of tx.crud) {
        if (op.table !== 'command_queue' || !op.opData) continue;
        const name = String(op.opData.name);
        const payload = String(op.opData.payload);
        const began = Date.now();
        const own = await this.auth.headers(this.me).catch((e: unknown) => {
          if (e instanceof WrongMemberError) this.onRecheck();
          throw e;
        });
        // Ohne Grenze hielte eine hängende Anfrage alles Spätere fest; doppelt ausgeführt wird dank Idempotency-Key nichts
        const { res, body } = await withTimeout(async (signal) => {
          const r = await fetch(`${this.auth.apiBase}/api/v1/commands/${name}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': op.id, ...own },
            body: payload,
            signal,
            ...(outlivesPage(payload) ? { keepalive: true } : {}),
          });
          return { res: r, body: await r.json().catch(() => ({})) };
        });
        if (res.status === 401 && body?.code === 'session_revoked') {
          this.auth.onSessionRevoked();
          throw new Error('session_revoked');
        }
        const failed = res.status >= 500 && !DOWN.has(res.status) ? (this.failures.get(op.id) ?? 0) + 1 : 0;
        if (DOWN.has(res.status) || failed) await this.pause(res.headers.get('Retry-After'));
        if (shouldRetry(res.status, body?.code, failed)) {
          // Zu viel auf einmal, etwa nach langer Zeit offline: so lange warten, wie der Server sagt, dann geht es weiter
          const wait = res.status === 429 ? Math.min(MAX_PAUSE_MS, Number(res.headers.get('Retry-After')) * 1000 || 0) : 0;
          if (wait) await new Promise((r) => setTimeout(r, wait));
          if (failed) this.failures.set(op.id, failed);
          diag.log('command.retry', { command: name, status: res.status });
          if (recheck(res.status, body?.code)) this.onRecheck();
          throw new Error(`Command ${name}: ${res.status}, wird wiederholt`);
        }
        this.down = 0;
        this.failures.delete(op.id);
        const ok = res.status === 202;
        const code = ok ? null : res.status >= 500 ? SERVER_ERROR : (body?.code ?? String(res.status));
        // Zurück ins Eingabefeld (Entwurf); eine offene Unterhaltung holt ihn sich aus dem Ergebnis (chat.tsx)
        const draft = ok ? null : rejectedDraft(name, code, String(op.opData.payload));
        if (ok) diag.log('command.sent', { command: name, ms: Date.now() - began });
        else diag.log('command.rejected', { command: name, status: res.status, code });
        await db.writeTransaction(async (w) => {
          // Zwischen hier und `tx.complete()` neu geladen: Das Ergebnis steht schon da. Ein zweites Einfügen scheiterte bei
          // jedem Versuch, und die Queue bliebe für immer stehen
          if (await w.getOptional('SELECT id FROM command_result WHERE id = ?', [op.id])) return;
          if (draft && !(await w.getOptional('SELECT id FROM draft WHERE id = ?', [draft.conversation_id])))
            await w.execute('INSERT INTO draft (id, body, updated_at) VALUES (?, ?, ?)', [draft.conversation_id, draft.body, new Date().toISOString()]);
          const pending = await w.getOptional<{ target_id: string }>('SELECT target_id FROM pending_command WHERE id = ?', [op.id]);
          // Anders entschieden als vorläufig eingetragen: bleibt „wird gesendet“, bis der Serverstand da ist (watchSettled)
          const revoked = !ok || (name === 'commitment.set' && body?.result?.status !== JSON.parse(payload).status);
          await w.execute(revoked ? 'UPDATE pending_command SET settled = 1 WHERE id = ?' : 'DELETE FROM pending_command WHERE id = ?', [op.id]);
          const about = name === 'commitment.set' ? await answerAbout(w, this.me, payload) : null;
          await w.execute(
            'INSERT INTO command_result (id, name, target_id, ok, code, detail, result, about, created_at, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
            [op.id, name, pending?.target_id ?? null, ok ? 1 : 0, code, ok ? null : body?.detail ?? null,
              JSON.stringify(ok ? body?.result ?? null : draft), about, new Date().toISOString()],
          );
        });
      }
      // Auch bei fachlicher Ablehnung abschließen: sonst blockiert die Queue. Der Serverstand setzt die
      // optimistische Änderung beim nächsten Checkpoint zurück.
      await tx.complete();
    }
  }
}
