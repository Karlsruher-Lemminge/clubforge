/**
 * Vorlagen für „Termin anlegen“ (Entwurf „Startblock“: „Wie ein Termin, den du angelegt hast“): nur Events, die die
 * Person selbst angelegt hat. Ihre Daten liegen schon auf dem Gerät (Stream der Termine); ohne eigene Events gibt es
 * keine Vorlagen. Private Events fehlen bewusst: Die Eingeladenen kennt das Gerät nicht (nur über REST).
 */
import { eventTargets } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useMemo, useState } from 'react';

import { useMe } from './session';

export interface EventTemplate {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  meeting: string | null;
  place_id: string | null;
  local_start: string;
  duration_min: number;
  all_day: number | null;
  rrule: string | null;
  visibility: 'club' | 'rudel';
  participants_visibility: 'all' | 'responsible' | null;
  capacity: number | null;
  min_participants: number | null;
  waitlist: number | null;
  allow_maybe: number | null;
  rsvp_deadline_min: number | null;
  rsvp_open_min: number | null;
  rsvp_open_days: number | null;
  rsvp_open_time: string | null;
  color: string | null;
  /** JSON-Arrays wie im lokalen Schema */
  rudel_ids: string | null;
  responsible_ids: string | null;
  allow_guests: number | null;
  max_guests: number | null;
  /** letzter vergangener Einzeltermin, sonst der nächste */
  last_at: string | null;
  next_at: string | null;
  going: number | null;
  guests: number | null;
  last_capacity: number | null;
}

// ?1 = ich, ?2 = jetzt (ISO). Zusagen und Plätze des zuletzt vergangenen Einzeltermins.
const Q_MY_EVENT_TEMPLATES = `
  SELECT e.id, e.title, e.description, e.location, e.meeting, e.place_id, e.local_start, e.duration_min, e.all_day, e.rrule, e.visibility,
         e.participants_visibility, e.capacity, e.min_participants, e.waitlist, e.allow_maybe, e.rsvp_deadline_min,
         e.rsvp_open_min, e.rsvp_open_days, e.rsvp_open_time,
         e.color, (SELECT json_group_array(value) FROM ${eventTargets('e')}) AS rudel_ids, e.responsible_ids, e.allow_guests, e.max_guests,
         l.start_at AS last_at, s.going, s.guests, coalesce(l.capacity_override, e.capacity) AS last_capacity,
         (SELECT min(n.start_at) FROM occurrence n WHERE n.event_id = e.id AND n.start_at > ?2) AS next_at
  FROM event e
  LEFT JOIN occurrence l ON l.id = (SELECT o.id FROM occurrence o WHERE o.event_id = e.id AND o.start_at <= ?2
                                     AND o.cancelled_at IS NULL ORDER BY o.start_at DESC LIMIT 1)
  LEFT JOIN occurrence_stats s ON s.id = l.id
  WHERE e.created_by = ?1 AND e.visibility <> 'private' AND trim(coalesce(e.title, '')) <> ''
  ORDER BY coalesce(l.start_at, e.local_start) DESC
  LIMIT 40`;

/**
 * Höchstens `limit` Vorlagen, neueste zuerst. Gleicher Titel zählt einmal (wer jede Woche einen einzelnen „Lauftreff“
 * anlegt, sieht ihn nicht zehnmal); bei gleichem Stand gewinnt der häufigere Titel.
 */
export function useMyEventTemplates(limit = 3): EventTemplate[] {
  const me = useMe();
  // feste Uhr pro Bildschirm: sonst liefe die Abfrage bei jedem Rendern neu
  const [now] = useState(() => new Date().toISOString());
  const { data } = useQuery<EventTemplate>(Q_MY_EVENT_TEMPLATES, [me, now]);
  return useMemo(() => {
    const byTitle = new Map<string, { row: EventTemplate; n: number }>();
    for (const row of data) {
      const k = row.title.trim().toLocaleLowerCase();
      const hit = byTitle.get(k);
      if (hit) hit.n += 1;
      else byTitle.set(k, { row, n: 1 });
    }
    const when = (r: EventTemplate) => r.last_at ?? r.next_at ?? '';
    return [...byTitle.values()]
      .sort((a, b) => when(b.row).localeCompare(when(a.row)) || b.n - a.n)
      .slice(0, limit)
      .map((x) => x.row);
  }, [data, limit]);
}

export const jsonIds = (s: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(s ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
