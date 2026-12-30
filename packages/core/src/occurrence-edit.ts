/**
 * Einen einzelnen Termin bearbeiten (F-EVT-04, F-EVT-08 AK1): was davon an den Termin geht (`occurrence.update`,
 * `occurrence.set_responsibles`) und was an das Event (`event.update`).
 *
 * Eine Abweichung am Termin gewinnt immer gegen den Wert des Events. Deshalb bleibt bei einmaligen Terminen ein Feld, das
 * schon abweicht, am Termin: Am Event geändert, wäre davon nichts zu sehen.
 */
import type { Meeting } from './meeting';

/** Obergrenze des Servers für Gäste je Zusage (`max_guests`) */
export const MAX_GUESTS = 10;

/** Was je Termin abweichen darf */
export interface OccurrenceValues {
  title: string;
  location: string | null;
  description: string | null;
  /** fehlt bei Servern vor 0.8.7 */
  meeting?: Meeting | null;
  capacity: number | null;
  /** Gäste je Zusage, 0 = keine */
  guests: number;
  responsible_ids: string[];
  /** Wandzeit, `YYYY-MM-DDTHH:MM:SS` */
  local_start: string;
  duration_min: number;
}

/** Felder, die auch am Event stehen können */
export type SharedField = 'location' | 'description' | 'meeting' | 'capacity' | 'guests' | 'responsible_ids';
export const SHARED_FIELDS: SharedField[] = ['location', 'description', 'meeting', 'capacity', 'guests', 'responsible_ids'];

export interface OccurrenceChange {
  /** Nutzlast für `occurrence.update` ohne die ID; `null`: nichts zu tun */
  update: Record<string, unknown> | null;
  /** Nutzlast für `occurrence.set_responsibles`; leer: wieder die des Events, `null`: unverändert */
  responsibles: string[] | null;
}

const MEETING_PARTS = ['url', 'phone', 'id', 'pin'] as const;
const sameMeeting = (a: Meeting | null | undefined, b: Meeting | null | undefined) => (a && b ? MEETING_PARTS.every((k) => (a[k] ?? '') === (b[k] ?? '')) : !a === !b);
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Gilt für das Feld bei beiden dasselbe? Reihenfolge der Personen und leerer Text zählen nicht. */
export function sameField(k: SharedField, a: OccurrenceValues, b: OccurrenceValues): boolean {
  if (k === 'responsible_ids') return sameIds(a.responsible_ids, b.responsible_ids);
  if (k === 'meeting') return sameMeeting(a.meeting, b.meeting);
  return (a[k] || null) === (b[k] || null);
}

/** Ohne eigene Verantwortliche gelten am Termin die des Events (F-EVT-08 AK1); „niemand“ gibt es dort nicht. */
export const withResponsibles = (v: OccurrenceValues, base: OccurrenceValues): OccurrenceValues => (v.responsible_ids.length ? v : { ...v, responsible_ids: base.responsible_ids });

/** Abweichung setzen oder, wenn der Wert dem des Events gleicht, aufheben (`null`). */
function override(k: Exclude<SharedField, 'responsible_ids'>, v: OccurrenceValues, base: OccurrenceValues): Record<string, unknown> {
  const inherit = sameField(k, v, base);
  if (k === 'guests') return inherit ? { allow_guests: null, max_guests: null } : { allow_guests: v.guests > 0, max_guests: v.guests || null };
  if (inherit) return { [k]: null };
  // null heißt „wie das Event“; „dieses Mal keins“ sind false und der leere Text
  if (k === 'meeting') return { meeting: v.meeting ?? false };
  return { [k]: v[k] ?? (k === 'capacity' ? null : '') };
}

/**
 * Änderung am Termin gegenüber dem Stand beim Öffnen. `base` ist der Wert des Events; `fields` begrenzt sie auf die Felder,
 * die am Termin bleiben (einmalige Termine, siehe `overriddenFields`).
 */
export function occurrenceChange(before: OccurrenceValues, edited: OccurrenceValues, base: OccurrenceValues, fields: SharedField[] = SHARED_FIELDS): OccurrenceChange {
  const after = withResponsibles(edited, base);
  const update: Record<string, unknown> = {};
  if (after.title !== before.title) update.title = after.title === base.title ? null : after.title;
  // Zeit nur senden, wenn geändert: sonst gälte der Termin als einzeln verschoben (F-EVT-04 AK1)
  if (after.local_start !== before.local_start || after.duration_min !== before.duration_min) {
    update.local_start = after.local_start;
    update.duration_min = after.duration_min;
  }
  let responsibles: string[] | null = null;
  for (const k of fields) {
    if (sameField(k, before, after)) continue;
    if (k === 'responsible_ids') responsibles = sameIds(after.responsible_ids, base.responsible_ids) ? [] : after.responsible_ids;
    else Object.assign(update, override(k, after, base));
  }
  return { update: Object.keys(update).length ? update : null, responsibles };
}

/** Abweichungen, die der Termin schon hat (Spalten von `occurrence`). */
export function overriddenFields(o: {
  location_override?: string | null;
  description_override?: string | null;
  meeting_override?: string | null;
  capacity_override?: number | null;
  allow_guests_override?: number | null;
  max_guests_override?: number | null;
  occ_responsible_ids?: string | null;
}): SharedField[] {
  const own: Record<SharedField, boolean> = {
    location: o.location_override != null,
    description: o.description_override != null,
    meeting: o.meeting_override != null,
    capacity: o.capacity_override != null,
    guests: o.allow_guests_override != null || o.max_guests_override != null,
    responsible_ids: !!o.occ_responsible_ids && o.occ_responsible_ids !== '[]',
  };
  return SHARED_FIELDS.filter((k) => own[k]);
}
