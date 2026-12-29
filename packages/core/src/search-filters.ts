/**
 * Filterleiste der Suche (Entwurf „Suche verfeinern“): Zeitraum, Gruppe, Person und Sortierung (A, C) als URL-Parameter
 * und für den Server (`/api/v1/search?from=…&to=…&author=…&rudel=…&sort=date`). Was beim Tippen nach Datum, Person,
 * Gruppe oder Art klingt, schlägt `suggest` vor (B); übernommen wird nur, was die Person antippt. Hinter „von“, „in“,
 * „seit“, „ab“ und „bis“ darf ein Doppelpunkt stehen („von: Tom“), wie in anderen Suchen üblich. Tage sind
 * Kalendertage im Verein (`YYYY-MM-DD`, Europe/Berlin), beide Enden eingeschlossen.
 */
import { dateLocale, localDate } from './format';
import { type Locale, translate } from './i18n';
import { addDays, addMonths, mondayOf } from './month';

export const SEARCH_KINDS = ['event', 'message', 'news', 'ride', 'file'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface SearchFilters {
  from?: string;
  to?: string;
  author?: string;
  rudel?: string;
  sort?: 'best' | 'date';
}

export const RANGE_PRESETS = ['today', 'week', 'next7', 'month', 'last30', 'past'] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const lastOfMonth = (ym: string) => addDays(`${addMonths(ym, 1)}-01`, -1);

/** Schnellwahl im Zeitraum-Blatt; `today` ist der heutige Kalendertag. „Nur Vergangenes“ endet gestern. */
export function presetRange(p: RangePreset, today: string): { from?: string; to?: string } {
  switch (p) {
    case 'today':
      return { from: today, to: today };
    case 'week': {
      const mo = mondayOf(today);
      return { from: mo, to: addDays(mo, 6) };
    }
    case 'next7':
      return { from: today, to: addDays(today, 6) };
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: lastOfMonth(today.slice(0, 7)) };
    case 'last30':
      return { from: addDays(today, -29), to: today };
    default:
      return { to: addDays(today, -1) };
  }
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Filter aus URL-Parametern; was nicht passt, fällt weg. */
export function filtersFromParams(p: Record<string, string | string[] | undefined>): SearchFilters {
  const f: SearchFilters = {};
  const from = one(p.from);
  const to = one(p.to);
  const author = one(p.author);
  const rudel = one(p.rudel);
  if (from && DAY.test(from)) f.from = from;
  if (to && DAY.test(to)) f.to = to;
  if (author && ID.test(author)) f.author = author;
  if (rudel && ID.test(rudel)) f.rudel = rudel;
  if (one(p.sort) === 'date') f.sort = 'date';
  return f;
}

/** Gesetzte Filter als Parameter (für URL und Server). */
export function filterParams(f: SearchFilters): Record<string, string> {
  const out: Record<string, string> = {};
  if (f.from) out.from = f.from;
  if (f.to) out.to = f.to;
  if (f.author) out.author = f.author;
  if (f.rudel) out.rudel = f.rudel;
  if (f.sort === 'date') out.sort = 'date';
  return out;
}

export const hasFilters = (f: SearchFilters) => !!(f.from || f.to || f.author || f.rudel);

/** Beginn eines Kalendertags im Verein als ISO-Zeitpunkt (Mitternacht in Europe/Berlin), für Abfragen auf dem Gerät. */
export function dayStartIso(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d);
  for (const hours of [1, 2, 0]) {
    const t = utc - hours * 3_600_000;
    if (localDate(new Date(t).toISOString()) === day && localDate(new Date(t - 1).toISOString()) !== day) return new Date(t).toISOString();
  }
  return new Date(utc).toISOString();
}

/** Zeitraum als halboffenes Intervall in ISO-Zeitpunkten (Ende ausschließlich). */
export function rangeIso(f: SearchFilters): { since: string | null; until: string | null } {
  return { since: f.from ? dayStartIso(f.from) : null, until: f.to ? dayStartIso(addDays(f.to, 1)) : null };
}

const fmt = (day: string, locale: Locale, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(dateLocale(locale), { ...o, timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

/** Zeitraum kurz: „Sa., 31.10.“, „Mai 2026“, „2.11. – 15.11.“, „ab 1.10.“, „bis 15.11.“. */
export function rangeLabel(f: SearchFilters, locale: Locale = 'de'): string {
  const short = (d: string) => fmt(d, locale, { day: 'numeric', month: 'numeric' });
  if (f.from && f.to) {
    if (f.from === f.to) return fmt(f.from, locale, { weekday: 'short', day: 'numeric', month: 'numeric' });
    if (f.from.endsWith('-01') && f.to === lastOfMonth(f.from.slice(0, 7))) return fmt(f.from, locale, { month: 'long', year: 'numeric' });
    return translate(locale, 'search.range.between', { from: short(f.from), to: short(f.to) });
  }
  if (f.from) return translate(locale, 'search.range.since', { day: short(f.from) });
  if (f.to) return translate(locale, 'search.range.until', { day: short(f.to) });
  return '';
}

// ------------------------------------------------------------------------------------------------- Vorschläge (B)

export interface Suggestion {
  key: string;
  kind: 'date' | 'person' | 'group' | 'type';
  /** Übernommene Filter bzw. Art */
  filters?: SearchFilters;
  type?: SearchKind;
  /** Anzeigename (Person, Gruppe) */
  name?: string;
  /** Die Eingabe ohne das erkannte Stück */
  rest: string;
}

export interface SuggestContext {
  today: string;
  locale: Locale;
  people: { id: string; name: string }[];
  groups: { id: string; name: string }[];
  /** Namen der Arten in Kleinbuchstaben, z. B. mit den Begriffen des Vereins („trainings“ statt „termine“) */
  typeWords?: Partial<Record<SearchKind, string[]>>;
}

interface Words {
  today: string;
  tomorrow: string;
  yesterday: string;
  thisWeek: string[];
  nextWeek: string[];
  lastWeek: string[];
  since: string[];
  until: string[];
  by: string;
  in: string;
  monthLead: string[];
  weekdays: string[];
  months: string[];
  types: Record<SearchKind, string[]>;
}

// Wörter der Erkennung je Sprache: Daten zum Erkennen, keine Anzeigetexte (die stehen im Katalog)
const WORDS: Record<Locale, Words> = {
  de: {
    today: 'heute',
    tomorrow: 'morgen',
    yesterday: 'gestern',
    thisWeek: ['diese woche'],
    nextWeek: ['nächste woche', 'naechste woche'],
    lastWeek: ['letzte woche', 'vorige woche'],
    since: ['seit', 'ab'],
    until: ['bis'],
    by: 'von',
    in: 'in',
    monthLead: ['im', 'in'],
    weekdays: ['montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag'],
    months: ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'],
    types: {
      event: ['termine', 'termin'],
      message: ['nachrichten', 'nachricht'],
      news: ['neuigkeiten', 'neuigkeit'],
      ride: ['mitfahrten', 'mitfahrt'],
      file: ['dateien', 'datei'],
    },
  },
  en: {
    today: 'today',
    tomorrow: 'tomorrow',
    yesterday: 'yesterday',
    thisWeek: ['this week'],
    nextWeek: ['next week'],
    lastWeek: ['last week'],
    since: ['since', 'after'],
    until: ['until', 'before'],
    by: 'from',
    in: 'in',
    monthLead: ['in'],
    weekdays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
    months: ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'],
    types: { event: ['events', 'event'], message: ['messages', 'message'], news: ['news'], ride: ['rides', 'ride'], file: ['files', 'file'] },
  },
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';
/** Zwischen Schlüsselwort und Wert: Abstand oder Doppelpunkt („von Tom“, „von: Tom“, „von:Tom“). */
const GAP = '(?:\\s*:\\s*|\\s+)';
const without = (text: string, start: number, end: number) => `${text.slice(0, start)} ${text.slice(end)}`.replace(/\s+/g, ' ').trim();
const dayOfWeek = (day: string) => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;

/** Monat ohne Jahr: der nächstgelegene (bei Gleichstand der vergangene), wie man „im Mai“ meint. */
function nearestMonth(month: number, today: string): string {
  const ym = today.slice(0, 7);
  const y = Number(today.slice(0, 4));
  const candidates = [y - 1, y, y + 1].map((yy) => `${yy}-${String(month).padStart(2, '0')}`);
  const dist = (c: string) => {
    const n = (Number(c.slice(0, 4)) - y) * 12 + (Number(c.slice(5, 7)) - Number(ym.slice(5, 7)));
    return Math.abs(n) + (n > 0 ? 0.5 : 0);
  };
  return candidates.sort((a, b) => dist(a) - dist(b))[0];
}

/** Tag ohne Jahr: der nächstgelegene (bei Gleichstand der vergangene). */
function nearestDay(day: number, month: number, today: string): string | null {
  const y = Number(today.slice(0, 4));
  const t = Date.parse(`${today}T12:00:00Z`);
  const cands = [y - 1, y, y + 1]
    .map((yy) => `${yy}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
    .filter((c) => !Number.isNaN(Date.parse(`${c}T12:00:00Z`)) && new Date(`${c}T12:00:00Z`).getUTCDate() === day);
  if (!cands.length) return null;
  const dist = (c: string) => {
    const n = Date.parse(`${c}T12:00:00Z`) - t;
    return Math.abs(n) + (n > 0 ? 1 : 0);
  };
  return cands.sort((a, b) => dist(a) - dist(b))[0];
}

/** Wonach das Verzeichnis für „von …“ gefragt wird: das erste Wort des Namens, den Rest vergleicht `suggest`. */
export const personTerm = (text: string, locale: Locale): string =>
  new RegExp(`${B}${esc((WORDS[locale] ?? WORDS.de).by)}${GAP}([\\p{L}\\p{N}][\\p{L}\\p{N}\\-]*)[^:]*$`, 'iu').exec(text)?.[1] ?? '';

/** Datum, Person, Gruppe und Art in der Eingabe als Vorschläge; nichts wird von selbst übernommen. */
export function suggest(text: string, ctx: SuggestContext): Suggestion[] {
  const w = WORDS[ctx.locale] ?? WORDS.de;
  const low = text.toLowerCase();
  const out: Suggestion[] = [];
  const add = (s: Omit<Suggestion, 'key'>) => {
    const key = `${s.kind}:${JSON.stringify(s.filters ?? s.type ?? '')}`;
    if (s.rest !== text && !out.some((o) => o.key === key)) out.push({ ...s, key });
  };
  const find = (words: string[]) => {
    const re = new RegExp(`${B}(?:${words.map(esc).join('|')})${E}`, 'u');
    const m = re.exec(low);
    return m ? { start: m.index, end: m.index + m[0].length } : null;
  };
  const date = (from: string | undefined, to: string | undefined, start: number, end: number) =>
    add({ kind: 'date', filters: { ...(from ? { from } : {}), ...(to ? { to } : {}) }, rest: without(text, start, end) });

  // Einzelne Tage und Wochen
  const rel: [string[], () => [string, string]][] = [
    [[w.today], () => [ctx.today, ctx.today]],
    [[w.tomorrow], () => [addDays(ctx.today, 1), addDays(ctx.today, 1)]],
    [[w.yesterday], () => [addDays(ctx.today, -1), addDays(ctx.today, -1)]],
    [w.thisWeek, () => [mondayOf(ctx.today), addDays(mondayOf(ctx.today), 6)]],
    [w.nextWeek, () => [addDays(mondayOf(ctx.today), 7), addDays(mondayOf(ctx.today), 13)]],
    [w.lastWeek, () => [addDays(mondayOf(ctx.today), -7), addDays(mondayOf(ctx.today), -1)]],
  ];
  for (const [words, range] of rel) {
    const m = find(words);
    if (m) date(...range(), m.start, m.end);
  }
  // Wochentag: der nächste nach heute (Entwurf: „samstag“ am Samstag ist der kommende)
  w.weekdays.forEach((name, i) => {
    const m = find([name]);
    if (!m) return;
    const ahead = ((i - dayOfWeek(ctx.today) + 7) % 7) || 7;
    const day = addDays(ctx.today, ahead);
    date(day, day, m.start, m.end);
  });
  // Monat, mit „im“ davor wird das Wort mitgenommen
  w.months.forEach((name, i) => {
    const re = new RegExp(`${B}(?:(?:${w.monthLead.map(esc).join('|')})\\s+)?${esc(name)}${E}`, 'u');
    const m = re.exec(low);
    if (!m) return;
    const ym = nearestMonth(i + 1, ctx.today);
    date(`${ym}-01`, lastOfMonth(ym), m.index, m.index + m[0].length);
  });
  // Tag als Zahl, mit „seit“/„bis“ offen nach einer Seite
  const dm = new RegExp(`${B}(?:(${[...w.since, ...w.until].map(esc).join('|')})${GAP})?(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})?`, 'gu');
  for (const m of low.matchAll(dm)) {
    const [day, month, year] = [Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : null];
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;
    const exact = year ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : nearestDay(day, month, ctx.today);
    if (!exact || (year && new Date(`${exact}T12:00:00Z`).getUTCDate() !== day)) continue;
    const lead = m[1];
    const start = m.index ?? 0;
    if (lead && w.since.includes(lead)) date(exact, undefined, start, start + m[0].length);
    else if (lead) date(undefined, exact, start, start + m[0].length);
    else date(exact, exact, start, start + m[0].length);
  }
  // Art
  for (const kind of SEARCH_KINDS) {
    const m = find([...(ctx.typeWords?.[kind] ?? []), ...w.types[kind]]);
    if (m) add({ kind: 'type', type: kind, rest: without(text, m.start, m.end) });
  }
  // Person und Gruppe: „von to“ schlägt alle vor, deren Name so beginnt (höchstens drei). Steht dahinter noch ein Suchwort
  // („von: Tom Training“), zählt der längste Anfang, der ein ganzer Teil des Namens ist.
  const named = (lead: string, list: { id: string; name: string }[], kind: 'person' | 'group') => {
    const m = new RegExp(`${B}${esc(lead)}${GAP}([\\p{L}\\p{N}][\\p{L}\\p{N}\\- ]*)$`, 'u').exec(low);
    if (!m) return;
    const parts = m[1].trim().split(/\s+/);
    const from = m.index + m[0].length - m[1].length;
    for (let n = parts.length; n > 0; n--) {
      const typed = parts.slice(0, n).join(' ');
      if (typed.length < 2) return;
      const whole = n === parts.length;
      const hits = list.filter((x) => {
        const name = x.name.toLowerCase();
        return whole ? name.startsWith(typed) || name.split(/\s+/).some((part) => part.startsWith(typed)) : ` ${name} `.includes(` ${typed} `);
      });
      if (!hits.length) continue;
      // Ende des erkannten Namens in der Eingabe, auch bei mehreren Leerzeichen dazwischen
      const end = whole ? low.length : from + new RegExp(`^${parts.slice(0, n).map(esc).join('\\s+')}`, 'u').exec(low.slice(from))![0].length;
      hits.slice(0, 3).forEach((x) => add({ kind, name: x.name, filters: kind === 'person' ? { author: x.id } : { rudel: x.id }, rest: without(text, m.index, end) }));
      return;
    }
  };
  named(w.by, ctx.people, 'person');
  named(w.in, ctx.groups, 'group');
  return out.slice(0, 5);
}
