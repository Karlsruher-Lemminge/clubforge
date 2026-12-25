/**
 * Zusagebeginn (Migration 0073). Den Zeitpunkt je Einzeltermin rechnet der Server aus (`rsvp_opens_at`); die App vergleicht
 * ihn nur mit der Uhr. Hier außerdem die Regel im Formular und ihre Übersetzung für `event.create`/`event.update`.
 */
import { minutesBetween, shiftWall, type WallTime } from './wallclock';

/** Regel, wie sie der Server annimmt (`events.RsvpOpens`): Minuten vor Beginn oder Tag davor mit Uhrzeit in Ortszeit */
export type RsvpOpens = { minutes_before: number } | { days_before: number; time: string };

const WEEK = 7 * 1440;
export const MAX_OPEN_DAYS = 90;

/** Zusagen sind noch nicht möglich; absagen schon. */
export const notYetOpen = (o: { rsvp_opens_at?: string | null }, now: string | number): boolean =>
  !!o.rsvp_opens_at && Date.parse(o.rsvp_opens_at) > (typeof now === 'number' ? now : Date.parse(now));

/** Auswahl im Formular. `prev`: sobald der Termin der Vorwoche endet; folgt der Dauer, bis gespeichert wird. */
export interface OpensChoice {
  kind: 'now' | 'week' | 'prev' | 'day' | 'hours';
  /** nur `hours` */
  minutes: number;
  /** nur `day` */
  days: number;
  time: string;
}
export const OPENS_NOW: OpensChoice = { kind: 'now', minutes: 2880, days: 3, time: '20:00' };

export function toRsvpOpens(c: OpensChoice, duration_min: number): RsvpOpens | null {
  switch (c.kind) {
    case 'now':
      return null;
    case 'week':
      return { minutes_before: WEEK };
    case 'prev':
      return { minutes_before: WEEK - duration_min };
    case 'hours':
      return { minutes_before: c.minutes };
    case 'day':
      return { days_before: c.days, time: c.time };
  }
}

export function opensChoice(r: RsvpOpens | null | undefined, duration_min: number, weekly: boolean): OpensChoice {
  if (!r) return OPENS_NOW;
  if ('days_before' in r) return { ...OPENS_NOW, kind: 'day', days: r.days_before, time: r.time };
  const m = r.minutes_before;
  return { ...OPENS_NOW, kind: m === WEEK ? 'week' : weekly && m === WEEK - duration_min ? 'prev' : 'hours', minutes: m };
}

/** Regel aus den Spalten eines synchronisierten Events (Vorlagen im Formular) */
export const rsvpOpensOf = (e: { rsvp_open_min?: number | null; rsvp_open_days?: number | null; rsvp_open_time?: string | null }): RsvpOpens | null =>
  e.rsvp_open_min != null ? { minutes_before: e.rsvp_open_min } : e.rsvp_open_days != null && e.rsvp_open_time ? { days_before: e.rsvp_open_days, time: e.rsvp_open_time } : null;

/** Beginn als Wandzeit für einen Termin an diesem Tag, null ohne Regel */
export function opensWall(r: RsvpOpens | null, date: string, time: string): WallTime | null {
  if (!r) return null;
  if ('minutes_before' in r) return shiftWall(date, time, -r.minutes_before);
  return { date: shiftWall(date, '12:00', -r.days_before * 1440).date, time: r.time };
}

/** Der Beginn muss vor dem Anmeldeschluss liegen (wie `events._write_fields`). */
export function opensTooLate(r: RsvpOpens | null, date: string, time: string, deadline_min: number): boolean {
  const at = opensWall(r, date, time);
  return !!at && minutesBetween(at, { date, time }) <= deadline_min;
}
