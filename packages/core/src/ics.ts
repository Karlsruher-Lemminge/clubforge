/** Ein einzelner Termin für den eigenen Kalender: im Web als .ics-Datei, in der App für den Dialog des Systems. UID und Tage wie im Kalender-Abo (`server/clubforge/ical.py`). */
import { localDate, TZ } from './format';
import { meetingAndPlace, meetingLines } from './meeting';

export interface IcsOccurrence {
  id: string;
  title: string;
  start_at: string;
  end_at: string;
  all_day: number | boolean | null;
  location: string | null;
  meeting?: string | null;
  description: string | null;
  cancelled_at: string | null;
}

/** UTC-Zeitstempel für iCalendar: 20261024T080000Z */
const icsTime = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Text nach RFC 5545 maskieren und lange Zeilen falten. */
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const fold = (line: string) => line.match(/.{1,73}/g)?.join('\r\n ') ?? line;

/** Beginn und ausgeschlossenes Ende als Tage (YYYY-MM-DD); ein Ende um 0 Uhr zählt nicht mit (wie `recurrence.day_range`). */
function icsDays(start: string, end: string): [string, string] {
  const next = new Date(`${localDate(new Date(Date.parse(end) - 1000).toISOString())}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1); // auf dem Kalendertag gerechnet, Zeitumstellungen zählen nicht
  return [localDate(start), next.toISOString().slice(0, 10)];
}

/** Beschreibung samt Einwahl; ohne Ort steht der Link zum Treffen dort, wo Kalender ihn für ihren Knopf zum Teilnehmen suchen */
function details(o: IcsOccurrence): { text: string; place: string | null } {
  const { meeting, place } = meetingAndPlace(o);
  return { text: [o.description, meeting ? meetingLines(meeting).join('\n') : null].filter(Boolean).join('\n\n'), place: place ?? meeting?.url ?? null };
}

export interface CalendarEntry {
  title: string;
  startDate: Date;
  endDate: Date;
  allDay: boolean;
  timeZone?: string;
  location?: string;
  notes: string;
}

/**
 * Angaben für den Dialog des Systems. Ganztägig rechnen die Systeme verschieden: Android erwartet Mitternacht UTC mit
 * ausgeschlossenem Ende, iOS Zeiten des Geräts am ersten und am letzten Tag.
 */
export function calendarEntry(o: IcsOccurrence, link: string, android: boolean): CalendarEntry {
  const { text, place } = details(o);
  const base = { title: o.title, notes: [text, link].filter(Boolean).join('\n\n'), ...(place ? { location: place } : {}) };
  if (!o.all_day) return { ...base, startDate: new Date(o.start_at), endDate: new Date(o.end_at), allDay: false, timeZone: TZ };
  const [first, until] = icsDays(o.start_at, o.end_at);
  if (android) return { ...base, startDate: new Date(`${first}T00:00:00Z`), endDate: new Date(`${until}T00:00:00Z`), allDay: true, timeZone: 'UTC' };
  const last = new Date(`${until}T12:00:00`);
  last.setDate(last.getDate() - 1);
  return { ...base, startDate: new Date(`${first}T00:00:00`), endDate: last, allDay: true };
}

export function occurrenceIcs(o: IcsOccurrence, link: string): string {
  const [first, until] = icsDays(o.start_at, o.end_at).map((d) => d.replace(/-/g, ''));
  const { text, place } = details(o);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//clubforge//Termin//DE',
    'BEGIN:VEVENT',
    `UID:${o.id}@clubforge`,
    `DTSTAMP:${icsTime(new Date().toISOString())}`,
    o.all_day ? `DTSTART;VALUE=DATE:${first}` : `DTSTART:${icsTime(o.start_at)}`,
    o.all_day ? `DTEND;VALUE=DATE:${until}` : `DTEND:${icsTime(o.end_at)}`,
    `SUMMARY:${icsText(o.title)}`,
    place ? `LOCATION:${icsText(place)}` : null,
    text ? `DESCRIPTION:${icsText(text)}` : null,
    `URL:${link}`,
    o.cancelled_at ? 'STATUS:CANCELLED' : null,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.filter((l): l is string => !!l).map(fold).join('\r\n') + '\r\n';
}
