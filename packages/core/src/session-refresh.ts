/**
 * Refresh-Token erneuern, höchstens einmal gleichzeitig je Schlüsselbund-Eintrag. Die Sperre gilt über alle
 * Auth-Instanzen hinweg (jeder Vereinswechsel legt eine neue an) und endet erst, wenn das neue Token gespeichert ist:
 * Ein zweites Mal benutzt, gilt ein Token als gestohlen, und der Server beendet die Sitzung.
 */
export interface RefreshSteps<T> {
  read(): Promise<string | null>;
  send(refreshToken: string): Promise<{ status: number; body: T }>;
  save(session: T): Promise<void>;
  drop(): Promise<void>;
}

/** `null`: kein Token gespeichert. Sonst die Antwort; bei 200 ist das neue Token gespeichert, bei 401 das alte gelöscht. */
export type Refreshed<T> = { status: number; body: T } | null;

const running = new Map<string, Promise<unknown>>();

export function refreshOnce<T>(key: string, steps: RefreshSteps<T>): Promise<Refreshed<T>> {
  const before = running.get(key) as Promise<Refreshed<T>> | undefined;
  if (before) return before;
  const run = (async (): Promise<Refreshed<T>> => {
    try {
      const token = await steps.read();
      if (!token) return null;
      const res = await steps.send(token);
      if (res.status === 200) await steps.save(res.body);
      else if (res.status === 401) await steps.drop();
      return res;
    } finally {
      running.delete(key);
    }
  })();
  running.set(key, run);
  return run;
}
