/**
 * Hängenden Abgleich nach einem neu angelegten Sync-Speicher lösen (deploy/restore.sh).
 *
 * Nach dem Hochladen merkt sich das Gerät die Nummer, die der Sync-Dienst dafür vergeben hat (Ziel), und übernimmt neue
 * Stände erst, wenn der Strom sie bestätigt. Wurde der Sync-Speicher vorher neu angelegt, kennt der Dienst die Nummer
 * nicht mehr: Das Gerät bliebe auf dem alten Stand, bis die Person selbst wieder etwas schreibt. Deshalb das Ziel auf
 * „hochgeladen, Nummer noch unbekannt“ zurücksetzen; PowerSync holt sich dann beim Verbinden eine neue. Die Sperre fällt
 * dabei nie weg, und die Warteschlange bleibt unberührt.
 *
 * Geprüft mit PowerSync-Kern 0.5.3 (@powersync/web 2.4.2, react-native 2.3.1, common 2.3.1). Die Schlüssel in `ps_kv` sind
 * intern; heißen sie nach einem Update anders, geschieht hier nichts, und sync-confirm.test.ts wird rot.
 * Ersetzen durch `checkpointMode: 'requests'` in `db.connect`, sobald das SDK den Modus nicht mehr als Alpha führt: Damit
 * nennt das Gerät dem Dienst seine letzte Nummer bei jedem Verbinden selbst.
 */
import type { AbstractPowerSyncDatabase } from '@powersync/common';

/** Wert des Ziels, solange hochgeladen wird oder die Nummer noch fehlt (größte int64, `MAX_OP_ID` im SDK) */
export const UNKNOWN_TARGET = '9223372036854775807';

/** Unbestätigtes Ziel, sonst null. Als Text gelesen: Die Nummern sind int64 und passen nicht sicher in `number`. */
const PENDING = `SELECT CAST(t.value AS TEXT) AS target FROM ps_kv t
  LEFT JOIN ps_kv s ON s.key = 'last_seen_checkpoint_request_id'
  WHERE t.key = 'target_checkpoint_request_id' AND CAST(t.value AS INTEGER) > IFNULL(CAST(s.value AS INTEGER), 0)
    AND NOT EXISTS (SELECT 1 FROM ps_crud)`;

type Reader = Pick<AbstractPowerSyncDatabase, 'getOptional'>;

/** Ziel, auf dessen Bestätigung das Gerät wartet; null, wenn keine aussteht oder noch etwas hochzuladen ist. */
export async function pendingTarget(db: Reader): Promise<string | null> {
  return (await db.getOptional<{ target: string }>(PENDING))?.target ?? null;
}

/** Unmittelbar vor `db.connect` aufrufen. Wirft nie: Ohne Rücksetzen gleicht das Gerät ab wie bisher. */
export async function renewConfirmation(db: Pick<AbstractPowerSyncDatabase, 'writeTransaction'>): Promise<boolean> {
  try {
    return await db.writeTransaction(async (tx) => {
      const target = await pendingTarget(tx);
      if (!target || target === UNKNOWN_TARGET) return false;
      await tx.execute("SELECT powersync_control('target_checkpoint_request_id', ?)", [UNKNOWN_TARGET]);
      return true;
    });
  } catch {
    return false;
  }
}

/** So lange darf eine Bestätigung bei bestehender Verbindung ausstehen; üblich sind Bruchteile einer Sekunde. */
export const CONFIRM_WAIT_MS = 60_000;
const EVERY_MS = 15_000;

/**
 * Für Apps und Tabs, die während des Einspielens offen bleiben: Steht dieselbe Bestätigung bei bestehender Verbindung
 * länger als `CONFIRM_WAIT_MS` aus, einmal `reconnect` aufrufen (setzt zurück und verbindet neu). Danach ist Schluss, damit
 * ein langsamer Server nicht im Takt neue Verbindungen bekommt. Gibt eine Funktion zum Beenden zurück.
 */
export function watchConfirmation(db: Reader & { readonly connected: boolean }, reconnect: () => void): () => void {
  let since: { target: string; at: number } | null = null;
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  const timer = setInterval(() => {
    void (async () => {
      const target = db.connected ? await pendingTarget(db).catch(() => null) : null;
      if (stopped) return;
      if (!target) since = null;
      else if (since?.target !== target) since = { target, at: Date.now() };
      else if (Date.now() - since.at >= CONFIRM_WAIT_MS) {
        stop();
        reconnect();
      }
    })();
  }, EVERY_MS);
  return stop;
}

/**
 * Beantwortete Commands, deren vorläufige Änderung der Serverstand noch ersetzen muss (`pending_command.settled`): Sonst
 * stünde nach einer Ablehnung bis zum nächsten Abgleich „Dabei“ da wie eine gültige Zusage. PowerSync führt vorläufig
 * geänderte Zeilen in `ps_updated_rows` und leert die Tabelle, wenn es den Serverstand übernimmt. Gibt true zurück, wenn
 * nichts mehr aussteht. Fehlt die interne Tabelle nach einem Update, verschwindet die Marke sofort statt nie.
 */
export async function clearSettled(db: Pick<AbstractPowerSyncDatabase, 'getOptional' | 'execute'>): Promise<boolean> {
  if (!(await db.getOptional('SELECT id FROM pending_command WHERE settled = 1 LIMIT 1'))) return true;
  const known = await db.getOptional('SELECT 1 AS n FROM ps_updated_rows LIMIT 1').then((r) => (r ? 'open' : 'none'), () => 'unknown');
  if (known === 'open') return false;
  // In einer Anweisung: Zwischen Abfrage und Löschen kann die nächste Ablehnung eintreffen
  await db.execute(`DELETE FROM pending_command WHERE settled = 1${known === 'unknown' ? '' : ' AND NOT EXISTS (SELECT 1 FROM ps_updated_rows)'}`);
  return !(await db.getOptional('SELECT id FROM pending_command WHERE settled = 1 LIMIT 1'));
}

const SETTLE_EVERY_MS = 1000;

/** Marken abräumen, sobald der Serverstand da ist; auch die, die beim Beenden der App liegen blieben. */
export function watchSettled(db: Pick<AbstractPowerSyncDatabase, 'getOptional' | 'execute' | 'registerListener'>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const check = async () => {
    clearTimeout(timer);
    const done = await clearSettled(db).catch(() => true); // geschlossen: nichts mehr zu tun
    clearTimeout(timer);
    // Ein Abgleich ohne neue Daten ändert den Status womöglich nicht
    if (!done && !stopped) timer = setTimeout(() => void check(), SETTLE_EVERY_MS);
  };
  const off = db.registerListener({ statusChanged: () => void check() });
  void check();
  return () => {
    stopped = true;
    clearTimeout(timer);
    off?.();
  };
}
