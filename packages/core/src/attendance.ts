/**
 * Anwesenheit (F-RSVP-06): Zeitfenster zum Abhaken, nur für die Anzeige. Es entscheidet der Server
 * (server/clubforge/attendance.py, `OPENS_BEFORE` und `CLOSES_AFTER`); ändert sich eine Seite, muss die andere folgen.
 */
const OPENS_BEFORE_MS = 60 * 60_000;
const CLOSES_AFTER_MS = 14 * 86_400_000;

export type AttendancePhase = 'early' | 'open' | 'closed';

export function attendancePhase(startAt: string, endAt: string, now: string): AttendancePhase {
  const t = Date.parse(now);
  if (t < Date.parse(startAt) - OPENS_BEFORE_MS) return 'early';
  return t > Date.parse(endAt) + CLOSES_AFTER_MS ? 'closed' : 'open';
}

export const attendanceClosesAt = (endAt: string): string => new Date(Date.parse(endAt) + CLOSES_AFTER_MS).toISOString();

export function attendanceCounts(rows: { present: number | null }[]): { present: number; absent: number; open: number } {
  const present = rows.filter((r) => r.present === 1).length;
  const absent = rows.filter((r) => r.present === 0).length;
  return { present, absent, open: rows.length - present - absent };
}
