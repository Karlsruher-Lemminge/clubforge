// Datum, Uhrzeit und Feiertage. Reine Funktionen, ohne Uhr: „heute“ kommt immer von außen.
// Rechnungen nennen Ortszeit, clubforge liefert Zeitpunkte in UTC. Umgerechnet wird fest nach Berlin, nicht nach der Uhr des Geräts;
// Sommer- und Winterzeit erledigt der Browser dabei selbst.

const berlin = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Zeitpunkt → { datum: '2026-10-05', min: 1080 } (Minuten seit Mitternacht) */
export function ortszeit(zeitpunkt) {
  const t = Object.fromEntries(berlin.formatToParts(new Date(zeitpunkt)).map((p) => [p.type, p.value]));
  return { datum: `${t.year}-${t.month}-${t.day}`, min: Number(t.hour) * 60 + Number(t.minute) };
}

const alsTag = (datum) => new Date(`${datum}T00:00:00Z`);
export const plusTage = (datum, n) => new Date(alsTag(datum).getTime() + n * 86_400_000).toISOString().slice(0, 10);
/** 1 = Montag … 7 = Sonntag */
export const wochentag = (datum) => alsTag(datum).getUTCDay() || 7;
export const TAGE = ['', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const zeigeTag = (datum) => `${TAGE[wochentag(datum)].slice(0, 2)} ${datum.slice(8)}.${datum.slice(5, 7)}.${datum.slice(0, 4)}`;
export const zeigeZeit = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const alsMinuten = (zeit) => Number(zeit.slice(0, 2)) * 60 + Number(zeit.slice(3, 5));
export const gibtEs = (datum) => /^\d{4}-\d\d-\d\d$/.test(datum) && !Number.isNaN(alsTag(datum).getTime()) && alsTag(datum).toISOString().startsWith(datum);
export const monatsende = (datum) => plusTage(plusTage(`${datum.slice(0, 7)}-01`, 31).slice(0, 8) + '01', -1);

/** Zeitraum in Stücke von höchstens 390 Tagen, denn `events.list` nimmt 400. Ein Tag Rand auf beiden Seiten wegen der Zeitzone. */
export function stuecke(von, bis) {
  const teile = [];
  for (let start = plusTage(von, -1); start <= bis; start = plusTage(start, 390)) teile.push([start, [plusTage(start, 390), plusTage(bis, 2)].sort()[0]]);
  return teile;
}

/** „1 Zeile“, „3 Zeilen“ */
export const anzahl = (n, eins, viele) => `${n} ${n === 1 ? eins : viele}`;

/** Ostersonntag nach der Gaußschen Osterformel */
export function ostern(jahr) {
  const a = jahr % 19, b = Math.floor(jahr / 100), c = jahr % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return `${jahr}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

const ORTSWEISE = ' (nicht in jedem Ort)';
/** Name des Feiertags oder null. Heiligabend und Silvester sind keine, Bäder haben dann aber oft zu. */
export function feiertag(datum, land) {
  const jahr = Number(datum.slice(0, 4));
  const o = ostern(jahr);
  const in_ = (...laender) => laender.includes(land);
  const tage = {
    [`${jahr}-01-01`]: 'Neujahr', [plusTage(o, -2)]: 'Karfreitag', [o]: 'Ostersonntag', [plusTage(o, 1)]: 'Ostermontag', [`${jahr}-05-01`]: 'Tag der Arbeit',
    [plusTage(o, 39)]: 'Christi Himmelfahrt', [plusTage(o, 49)]: 'Pfingstsonntag', [plusTage(o, 50)]: 'Pfingstmontag', [`${jahr}-10-03`]: 'Tag der Deutschen Einheit',
    [`${jahr}-12-24`]: 'Heiligabend (kein Feiertag)', [`${jahr}-12-25`]: '1. Weihnachtstag', [`${jahr}-12-26`]: '2. Weihnachtstag', [`${jahr}-12-31`]: 'Silvester (kein Feiertag)',
  };
  const dazu = (tag, name) => { tage[tag] ??= name; };
  if (in_('BW', 'BY', 'ST')) dazu(`${jahr}-01-06`, 'Heilige Drei Könige');
  if (in_('BE', 'MV')) dazu(`${jahr}-03-08`, 'Frauentag');
  if (in_('BW', 'BY', 'HE', 'NW', 'RP', 'SL')) dazu(plusTage(o, 60), 'Fronleichnam');
  if (in_('SN', 'TH')) dazu(plusTage(o, 60), `Fronleichnam${ORTSWEISE}`);
  if (in_('SL')) dazu(`${jahr}-08-15`, 'Mariä Himmelfahrt');
  if (in_('BY')) dazu(`${jahr}-08-15`, `Mariä Himmelfahrt${ORTSWEISE}`);
  if (in_('TH')) dazu(`${jahr}-09-20`, 'Weltkindertag');
  if (in_('BB', 'HB', 'HH', 'MV', 'NI', 'SN', 'ST', 'SH', 'TH')) dazu(`${jahr}-10-31`, 'Reformationstag');
  if (in_('BW', 'BY', 'NW', 'RP', 'SL')) dazu(`${jahr}-11-01`, 'Allerheiligen');
  if (in_('SN')) dazu(plusTage(`${jahr}-11-22`, -((wochentag(`${jahr}-11-22`) + 4) % 7)), 'Buß- und Bettag');
  return tage[datum] ?? null;
}
