/** Ein einzelner Termin als .ics-Datei. UID und Tage wie im Kalender-Abo (`server/clubforge/ical.py`). */
import { localDate } from './format';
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

/** Beginn und ausgeschlossenes Ende als Tage; ein Ende um 0 Uhr zählt nicht mit (wie `recurrence.day_range`). */
function icsDays(start: string, end: string): [string, string] {
  const next = new Date(`${localDate(new Date(Date.parse(end) - 1000).toISOString())}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1); // auf dem Kalendertag gerechnet, Zeitumstellungen zählen nicht
  return [localDate(start), next.toISOString().slice(0, 10)].map((d) => d.replace(/-/g, '')) as [string, string];
}

export function occurrenceIcs(o: IcsOccurrence, link: string): string {
  const [first, until] = icsDays(o.start_at, o.end_at);
  const { meeting, place } = meetingAndPlace(o);
  const text = [o.description, meeting ? meetingLines(meeting).join('\n') : null].filter(Boolean).join('\n\n');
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
    // Ohne Ort steht der Link dort, wo Kalender ihn für ihren Knopf zum Teilnehmen suchen
    place || meeting ? `LOCATION:${icsText(place ?? meeting!.url)}` : null,
    text ? `DESCRIPTION:${icsText(text)}` : null,
    `URL:${link}`,
    o.cancelled_at ? 'STATUS:CANCELLED' : null,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.filter((l): l is string => !!l).map(fold).join('\r\n') + '\r\n';
}
