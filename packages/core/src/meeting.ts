/**
 * Videotreffen am Termin (F-EVT-19): Dienst am Link erkennen, Einladungstext lesen. Gegenstück auf dem Server:
 * `server/clubforge/meeting.py` (gleiche Hosts, gleiche Grenzen).
 */
import { compareVersions } from './clubs';

export interface Meeting {
  url: string;
  phone?: string;
  id?: string;
  pin?: string;
}
export interface HasMeeting {
  /** JSON aus der Datenbank; `{}` am Einzeltermin heißt: dieses Mal keins */
  meeting?: string | null;
  location: string | null;
}

const SERVICES: [string, string[]][] = [
  ['Google Meet', ['meet.google.com']],
  ['Microsoft Teams', ['teams.microsoft.com', 'teams.live.com']],
  ['Zoom', ['zoom.us', 'zoom.com']],
  ['Jitsi', ['meet.jit.si']],
  ['Webex', ['webex.com']],
];
const BARE = /^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S+$/i;
/** So lange vor Beginn steht „Teilnehmen“ im Vordergrund */
const EARLY_MS = 15 * 60_000;

const parsed = (url: string) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

export function validMeetingUrl(v: string): boolean {
  const u = /[\s<>"\\]/.test(v) || v.length > 1000 ? null : parsed(v);
  return !!u && u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password;
}

/** Name des Dienstes; `null` bei eigenen Servern */
export function meetingService(url: string): string | null {
  const host = parsed(url)?.hostname.toLowerCase() ?? '';
  return SERVICES.find(([, hosts]) => hosts.some((h) => host === h || host.endsWith(`.${h}`)))?.[0] ?? null;
}

function stored(json: string | null | undefined): Meeting | null {
  try {
    const m = JSON.parse(json || 'null') as Meeting | null;
    return m && typeof m.url === 'string' && validMeetingUrl(m.url) ? m : null;
  } catch {
    return null;
  }
}

/** Treffen und Ort eines Termins. Vor 0.8.7 stand der Link im Feld „Ort“; bekannte Dienste zählen dort als Treffen. */
export function meetingAndPlace(o: HasMeeting): { meeting: Meeting | null; place: string | null } {
  const loc = o.location?.trim() || null;
  const url = !loc ? null : /^https:\/\//i.test(loc) ? loc : BARE.test(loc) ? `https://${loc}` : null;
  const linked = url && validMeetingUrl(url) && meetingService(url) ? { url } : null;
  return { meeting: o.meeting ? stored(o.meeting) : linked, place: linked ? null : loc };
}

/** Ort in Listen: nie der Link, statt seiner der Dienst; `video` ist das Wort für eigene Server */
export function placeLabel(o: HasMeeting, video: string): string | null {
  const { meeting, place } = meetingAndPlace(o);
  return place ?? (meeting ? (meetingService(meeting.url) ?? video) : null);
}

/** Server ab 0.8.7 kennen das eigene Feld */
export const hasMeetingField = (serverVersion: string | undefined): boolean => !!serverVersion && compareVersions(serverVersion, '0.8.7') >= 0;

/** Kurz vor Beginn bis zum Ende, nicht bei Absage */
export function meetingIsOn(o: { start_at: string; end_at: string; cancelled_at: string | null }, now: string | number): boolean {
  const at = typeof now === 'number' ? now : Date.parse(now);
  return !o.cancelled_at && at >= Date.parse(o.start_at) - EARLY_MS && at < Date.parse(o.end_at);
}

/**
 * Link oder ganzer Einladungstext → Treffen. Stehen mehrere Links darin (Hilfe, weitere Einwahlnummern), gewinnt der
 * erste eines bekannten Dienstes, der auf ein Treffen zeigt.
 */
export function readInvitation(text: string): Meeting | null {
  const urls = [...text.matchAll(/https:\/\/[^\s<>"\\]+|(?<![\w./@-])(?:meet\.google\.com|meet\.jit\.si|(?:[a-z0-9-]+\.)?zoom\.us)\/[^\s<>"\\]+/gi)]
    .map((m) => m[0].replace(/[.,;:!?)\]]+$/, ''))
    .map((u) => (/^https:/i.test(u) ? u : `https://${u}`))
    .filter(validMeetingUrl);
  const known = urls.filter((u) => meetingService(u));
  const url = known.find((u) => !/dialin|\/u\/|meetingoptions|zoomconference|support|\/tel\//i.test(u)) ?? known[0] ?? urls[0];
  if (!url) return null;
  const rest = text.replace(/https:\/\/\S+/gi, ' ');
  const phone = /\+[1-9][0-9 ()/-]{4,26}[0-9]/.exec(rest)?.[0].replace(/ {2,}/g, ' ');
  const id = /(?:meeting|besprechungs|konferenz|conference|webinar)[- ]?id\s*:\s*([0-9][0-9 ]*[0-9]#?)/i.exec(rest)?.[1];
  const pin = (/\bPIN\s*:\s*([0-9][0-9 ]*[0-9]#?)/i.exec(rest) ?? /(?:kenncode|passcode|passwort|password)\s*:\s*(\S{1,60})/i.exec(rest))?.[1];
  return { url, ...(phone ? { phone } : {}), ...(id ? { id } : {}), ...(pin ? { pin } : {}) };
}

/** Text fürs Eingabefeld; `readInvitation` liest ihn unverändert zurück */
export function meetingText(m: Meeting | null): string {
  if (!m) return '';
  const code = m.pin && /^[0-9][0-9 ]*[0-9]#?$/.test(m.pin) ? `PIN: ${m.pin}` : m.pin ? `Passcode: ${m.pin}` : null;
  return [m.url, m.phone, m.id ? `Meeting-ID: ${m.id}` : null, code].filter(Boolean).join('\n');
}
/** Aus `event.meeting` (REST liefert ein Objekt, die lokale Datenbank Text) */
export const meetingOf = (v: unknown): Meeting | null => stored(typeof v === 'string' ? v : JSON.stringify(v ?? null));

/** Zeilen für die Beschreibung im Kalender, wie `meeting.lines` */
export function meetingLines(m: Meeting): string[] {
  const dial = [m.phone, m.id ? `ID ${m.id}` : null, m.pin ? `PIN ${m.pin}` : null].filter(Boolean).join(', ');
  return [`${meetingService(m.url) ?? 'Video'}: ${m.url}`, ...(dial ? [dial] : [])];
}
