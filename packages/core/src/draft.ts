/** Hat jemand an einem Formular wirklich etwas geändert? Entscheidet, ob beim Verlassen nachgefragt wird. */

/** Leerzeichen am Rand, fehlende und leere Angaben zählen nicht als Änderung. */
function plain(v: unknown): unknown {
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .map(([k, x]) => [k, plain(x)] as const)
        .filter(([, x]) => x !== undefined && x !== null && x !== '')
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  return v;
}

export const draftChanged = (before: unknown, now: unknown): boolean => JSON.stringify(plain(before)) !== JSON.stringify(plain(now));
