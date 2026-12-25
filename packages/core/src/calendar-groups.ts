/**
 * Kalender und Gruppen: Der Kalender zeigt Vereinstermine und die Termine der eigenen Gruppen; Termine anderer Gruppen
 * sieht man erst nach dem Beitritt (die Rechte bleiben so). Hier entscheidet sich, welche Erklärung der Kalender zeigt.
 */

/** Weniger kommende Termine gelten als „dünner“ Kalender: dann bleibt die Erklärung stehen. */
export const FEW_UPCOMING = 3;

/** ID in `dismissed_banner` (lokal, je Gerät und Person) für den weggeklickten Hinweis. */
export const CALENDAR_GROUPS_HINT = 'hint:calendar-groups';

/** Ebenda: Terminvorschau anderer Gruppen im Kalender ausgeblendet (Standard: gezeigt). */
export const CALENDAR_PREVIEWS_OFF = 'pref:calendar-previews-off';

/** Ebenda: Der Hinweis am Handy, dass der Pfeil im Kopf den Monat öffnet, ist erledigt. */
export const CALENDAR_TITLE_HINT = 'hint:calendar-title';

export interface CalendarGroupsInput {
  /** eigene Gruppen (wie in der Liste „Meine“), ohne archivierte */
  myGroups: number;
  /** offene oder auf Anfrage beitretbare Gruppen, in denen ich nicht bin und noch nicht angefragt habe */
  joinable: number;
  /** kommende Termine im Kalender; null, wenn nicht bekannt (Wochenansicht) */
  upcoming: number | null;
  dismissed: boolean;
}

/** `hint`: dezent und wegklickbar; `explain`: ohne eigene Gruppen oder bei wenigen Terminen, bleibt stehen. */
export type CalendarGroupsHint = 'none' | 'hint' | 'explain';

export function calendarGroupsHint(i: CalendarGroupsInput): CalendarGroupsHint {
  if (i.joinable <= 0) return 'none'; // nichts zum Beitreten: kein Hinweis, auch nicht im leeren Kalender
  if (i.myGroups === 0 || (i.upcoming !== null && i.upcoming < FEW_UPCOMING)) return 'explain';
  return i.dismissed ? 'none' : 'hint';
}

/** Ebenda: Kalender zeigt nur „Meine Termine“ (Standard: alle). */
export const CALENDAR_MINE = 'pref:calendar-mine';

/**
 * „Meine Termine“: eigene Zusage (Dabei, Vielleicht, Warteliste) oder eine eigene Fahrt bzw. Mitfahrt. Das ist dieselbe
 * Menge, die der Server wie eine Zusage behandelt (`cf_visible_occurrence_ids`, Mitfahrten seit 0014); Absagen zählen nicht.
 */
export function isMyOccurrence(o: { my_status?: string | null; my_ride?: string | null; my_ride_passengers?: number | null }): boolean {
  const said = o.my_status === 'going' || o.my_status === 'maybe' || o.my_status === 'waitlist';
  // my_ride: eigene Mitfahrt; my_ride_passengers ist gesetzt, wenn ich selbst fahre (auch mit 0 Mitfahrenden)
  return said || !!o.my_ride || (o.my_ride_passengers !== null && o.my_ride_passengers !== undefined);
}
