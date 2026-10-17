/** Gäste zur Zusage (F-RSVP-04): Abfragen und Texte für Termin-Detail und Teilnehmerliste. */
import { type Locale, translate } from './i18n';

/** Gäste eines Termins mit Gastgeber:in, in der Reihenfolge der Zusagen; ?1 = Termin. */
export const Q_GUESTS = `
  SELECT g.id, g.host_member_id, g.pos, g.name, g.note, m.display_name AS host_name, c.status AS host_status
  FROM commitment_guest g
  LEFT JOIN member m ON m.id = g.host_member_id
  LEFT JOIN commitment c ON c.id = g.commitment_id
  WHERE g.occurrence_id = ?1
  ORDER BY m.display_name, g.host_member_id, g.pos`;

export interface GuestRow {
  id: string;
  host_member_id: string;
  pos: number;
  name: string;
  note: string | null;
  host_name: string | null;
  host_status: string | null;
}

/** „Gast von Jana“ (F-RSVP-04 AK2) */
export const guestOf = (host: string | null | undefined, locale: Locale = 'de'): string =>
  translate(locale, 'guests.of', { host: host ?? translate(locale, 'guests.formerMember') });

/** Belegung für die Anzeige: Dabei + Gäste (F-RSVP-03 AK1); „davon n Gäste“ nur, wenn es welche gibt. */
export function occupancy(going: number | null | undefined, guests: number | null | undefined, locale: Locale = 'de'): { taken: number; guestsText: string } {
  const g = guests ?? 0;
  return { taken: (going ?? 0) + g, guestsText: g === 0 ? '' : translate(locale, 'guests.ofThem', { count: g }) };
}
