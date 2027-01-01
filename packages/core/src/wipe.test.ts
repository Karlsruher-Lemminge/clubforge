import { describe, expect, it, vi } from 'vitest';

import { type WipeDb, Wipes } from './wipe';

const F = 'cf-m1.db';
const never = () => new Promise<never>(() => undefined);

/** Dateien mit Inhalt; `marks` und `files` überleben den „Neustart“ (`app`). */
function device() {
  const files = new Map<string, string[]>();
  const marks = new Set<string>();
  const broken = { clear: null as null | (() => Promise<never>) };
  const opened: string[] = [];
  const open = (f: string): WipeDb => {
    opened.push(f);
    return {
      init: async () => undefined,
      disconnectAndClear: async () => {
        if (broken.clear) await broken.clear();
        files.set(f, []);
      },
      close: async () => undefined,
    };
  };
  const app = () => new Wipes({ add: (f) => void marks.add(f), remove: (f) => void marks.delete(f), list: () => [...marks] }, open);
  return { files, marks, broken, opened, open, app };
}

describe('Wipes', () => {
  it('leert die offene Datei und vergisst sie', async () => {
    const d = device();
    d.files.set(F, ['alt']);
    d.marks.add(F);
    expect(await d.app().clear(F, d.open(F))).toBe(true);
    expect(d.files.get(F)).toEqual([]);
    expect(d.marks.size).toBe(0);
  });

  it('merkt vor dem Löschen vor: Antwortet die Datenbank nie, löscht der nächste Start', async () => {
    const d = device();
    d.files.set(F, ['alt']);
    d.broken.clear = never;
    const before = d.app();
    before.mark(F);
    void before.clear(F, d.open(F));
    expect([...d.marks]).toEqual([F]);

    d.broken.clear = null;
    await d.app().sweep();
    expect(d.files.get(F)).toEqual([]);
    expect(d.marks.size).toBe(0);
  });

  it('versucht es nach einem Fehler beim nächsten Mal wieder', async () => {
    const d = device();
    d.files.set(F, ['alt']);
    d.marks.add(F);
    d.broken.clear = () => Promise.reject(new Error('locked'));
    expect(await d.app().clear(F, d.open(F))).toBe(false);
    expect(await d.app().resume(F)).toBe(false);
    expect(d.marks.has(F)).toBe(true);

    d.broken.clear = null;
    expect(await d.app().resume(F)).toBe(true);
    expect(d.files.get(F)).toEqual([]);
  });

  it('rührt Daten einer neuen Anmeldung nicht an', async () => {
    const d = device();
    d.files.set(F, ['alt']);
    d.marks.add(F);
    expect(await d.app().resume(F)).toBe(true); // vor dem Öffnen
    d.files.set(F, ['neu, ungesendet']);
    await d.app().sweep();
    expect(await d.app().resume(F)).toBe(true);
    expect(d.files.get(F)).toEqual(['neu, ungesendet']);
    expect(d.opened).toEqual([F]);
  });

  it('ein verspätetes Löschen der alten Sitzung trifft die neue nicht', async () => {
    const d = device();
    d.marks.add(F);
    const old = d.open(F);
    await d.app().resume(F);
    d.files.set(F, ['neu']);
    expect(await d.app().clear(F, old)).toBe(true);
    expect(d.files.get(F)).toEqual(['neu']);
  });

  it('nimmt die Datei erst nach dem Schließen vom Gerät; scheitert das, bleibt sie vorgemerkt', async () => {
    const d = device();
    const log: string[] = [];
    let fail = true;
    const open = (f: string): WipeDb => ({ ...d.open(f), close: async () => void log.push('zu') });
    const w = new Wipes({ add: (f) => void d.marks.add(f), remove: (f) => void d.marks.delete(f), list: () => [...d.marks] }, open, undefined, (f) => {
      log.push(`weg ${f}`);
      if (fail) throw new Error('belegt');
    });
    w.mark(F);
    expect(await w.clear(F, open(F))).toBe(false);
    expect([...d.marks]).toEqual([F]);
    fail = false;
    expect(await w.resume(F)).toBe(true);
    expect(log).toEqual(['zu', `weg ${F}`, 'zu', `weg ${F}`]);
    expect(d.marks.size).toBe(0);
  });

  it('löscht nicht mehr, wenn ein anderer Tab es inzwischen getan hat', async () => {
    const d = device();
    d.marks.add(F);
    let release = () => undefined as void;
    const gate = new Promise<void>((r) => (release = r));
    const late = new Wipes({ add: (f) => void d.marks.add(f), remove: (f) => void d.marks.delete(f), list: () => [...d.marks] }, d.open, async (_f, fn) => {
      await gate;
      return fn();
    });
    const waiting = late.resume(F);
    await d.app().resume(F);
    d.files.set(F, ['neu']);
    release();
    expect(await waiting).toBe(true);
    expect(d.files.get(F)).toEqual(['neu']);
  });

  it('Start und Anmeldung warten auf dasselbe Löschen; eine hängende Datei hält andere nicht auf', async () => {
    const d = device();
    d.marks.add(F).add('cf-m2.db');
    const open = vi.fn((f: string) => ({ ...d.open(f), ...(f === F ? { init: never } : {}) }));
    const w = new Wipes({ add: (f) => void d.marks.add(f), remove: (f) => void d.marks.delete(f), list: () => [...d.marks] }, open);
    void w.sweep();
    void w.resume(F);
    expect(await w.resume('cf-m2.db')).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
    expect([...d.marks]).toEqual([F]);
  });
});
