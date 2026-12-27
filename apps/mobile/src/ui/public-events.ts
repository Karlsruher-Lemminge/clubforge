/**
 * Die nächsten Termine, die auch ohne Konto sichtbar sind, aus dem Gerät: für die Vorschau von Bildschirmen und Kalendern
 * der Website. Was dort wirklich steht, entscheidet der Server (`cf_public_occurrences`).
 */
import { addDays, berlinToIso, todayValue } from '@clubforge/core';
import { useQuery } from '@powersync/react';

import { useMyRudel, useNowIso } from '../data';

const Q_EVENTS = `
  SELECT o.id, coalesce(o.title_override, e.title) AS title, o.start_at, e.all_day, o.cancelled_at,
         coalesce(o.location_override, e.location) AS location, e.visibility, e.rudel_ids
  FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE o.end_at > ? AND o.start_at < ?
    AND ((? = 1 AND e.visibility = 'club') OR EXISTS (SELECT 1 FROM json_each(e.rudel_ids) r JOIN json_each(?) c ON c.value = r.value))
  ORDER BY o.start_at, title LIMIT 5`;

export interface PublicEvent {
  id: string;
  title: string;
  start_at: string;
  all_day: number;
  cancelled_at: string | null;
  location: string | null;
  visibility: string;
  rudel_ids: string | null;
}

export function usePublicEvents({ rudel_ids, days, groups_only }: { rudel_ids: string[]; days: number; groups_only?: boolean }): PublicEvent[] {
  const now = useNowIso(60_000);
  return useQuery<PublicEvent>(Q_EVENTS, [now, berlinToIso(addDays(todayValue(), days), '00:00'), groups_only ? 0 : 1, JSON.stringify(rudel_ids)]).data;
}

/** Gewählte Gruppen, in denen man selbst nicht ist: Deren Termine fehlen auf dem Gerät und damit nur in der Vorschau. */
export function useMissingInPreview(rudel_ids: string[]): boolean {
  const { data, isLoading } = useMyRudel();
  return !isLoading && rudel_ids.some((id) => !data.some((r) => r.id === id));
}
