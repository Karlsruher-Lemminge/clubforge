/** Ergebnis von `p`, nach `ms` ohne Antwort `fallback`; `p` läuft weiter. Für Wege, die nicht an der Datenbank hängen dürfen. */
export async function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((r) => (timer = setTimeout(() => r(fallback), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}
