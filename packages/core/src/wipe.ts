/**
 * Lokale Daten nach dem Abmelden löschen, auch wenn die Datenbank gerade nicht antwortet oder die App dabei endet: Der
 * Name der Datei wird vorher vorgemerkt und erst nach dem Löschen gestrichen. Vorgemerkte Dateien leert der nächste
 * Start, die eigene vor dem Öffnen. So trifft ein Löschen nie Daten, die nach einer neuen Anmeldung entstanden sind.
 */
export interface WipeDb {
  init(): Promise<unknown>;
  disconnectAndClear(): Promise<unknown>;
  close(): Promise<unknown>;
}

/** Vorgemerkte Dateinamen, über das Ende der App hinweg. */
export interface WipeMarks {
  add(file: string): void;
  remove(file: string): void;
  list(): string[];
}

/** Führt `fn` aus, während kein anderer Tab dieselbe Datei löscht. */
export type FileLock = <T>(file: string, fn: () => Promise<T>) => Promise<T>;

export class Wipes<D extends WipeDb> {
  private readonly running = new Map<string, Promise<boolean>>();

  constructor(
    private readonly marks: WipeMarks,
    private readonly open: (file: string) => D,
    private readonly lock: FileLock = (_file, fn) => fn(),
    /** Datei samt `-wal` und `-shm` vom Gerät nehmen: Geleert stünde Gelöschtes noch in freien Seiten. Erst nach dem Schließen. */
    private readonly unlink?: (file: string) => void,
  ) {}

  /** Beim Abmelden sofort, vor allem, was hängen kann. */
  mark(file: string): void {
    this.marks.add(file);
  }

  pending(file: string): boolean {
    return this.marks.list().includes(file);
  }

  /**
   * Leert die offene Datenbank, sofern noch vorgemerkt: Kommt das erst spät dran, gehört die Datei vielleicht schon einer
   * neuen Anmeldung. False: ging nicht, die Datei bleibt vorgemerkt.
   */
  clear(file: string, db: D): Promise<boolean> {
    return this.erase(file, async () => {
      await db.disconnectAndClear();
      if (!this.unlink) return;
      await db.close();
      this.unlink(file);
    });
  }

  /** Leert eine vorgemerkte, nicht geöffnete Datei; `first` sieht sie vorher. True: Sie darf geöffnet werden. */
  resume(file: string, first?: (db: D) => Promise<void>): Promise<boolean> {
    const busy = this.running.get(file);
    if (busy) return busy;
    if (!this.pending(file)) return Promise.resolve(true);
    const run = this.erase(file, async () => {
      const db = this.open(file);
      try {
        await db.init();
        await first?.(db);
        await db.disconnectAndClear();
      } finally {
        await db.close().catch(() => undefined);
      }
      this.unlink?.(file);
    }).finally(() => this.running.delete(file));
    this.running.set(file, run);
    return run;
  }

  /** Alles Vorgemerkte, nebeneinander: Eine Datei, die nicht antwortet, hält die anderen nicht auf. */
  async sweep(): Promise<void> {
    await Promise.all(this.marks.list().map((f) => this.resume(f)));
  }

  private async erase(file: string, run: () => Promise<void>): Promise<boolean> {
    try {
      return await this.lock(file, async () => {
        // Ein anderer Tab war schneller; vielleicht ist die Datei seitdem wieder in Gebrauch
        if (!this.pending(file)) return true;
        await run();
        this.marks.remove(file);
        return true;
      });
    } catch {
      return false;
    }
  }
}
