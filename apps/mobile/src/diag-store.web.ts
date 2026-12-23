/** Speicher des Protokolls im Browser und in der Desktop-App (packages/core/src/diag-log.ts). Fehler fängt das Protokoll. */
import type { DiagStore } from '@clubforge/core';

export const diagStore: DiagStore = {
  read: (key) => window.localStorage.getItem(`cf-diag-${key}`),
  write(key, value) {
    if (value === null) window.localStorage.removeItem(`cf-diag-${key}`);
    else window.localStorage.setItem(`cf-diag-${key}`, value);
  },
};
