/** Nur in der App (calendar-entry.native.ts); im Web gibt es die .ics-Datei. */
import type { IcsOccurrence } from '@clubforge/core';

export const addToCalendar = (_o: IcsOccurrence, _link: string): Promise<boolean> => Promise.reject(new Error('nur in der App'));
